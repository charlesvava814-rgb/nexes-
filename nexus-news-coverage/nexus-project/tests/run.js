/*
 * NEXUS characterization tests
 * ----------------------------------------------------------------
 * Records exactly how the app behaves TODAY, then verifies that behaviour
 * is unchanged after every migration step.
 *
 *   node tests/run.js --record           save today's behaviour as the baseline
 *   node tests/run.js                    verify the project against the baseline
 *   node tests/run.js --skip-visual      behaviour only (no screenshot comparison)
 *   node tests/run.js --root=../other    test a different project folder
 *
 * It only needs Node + Playwright. No test framework, no build step.
 * The news APIs are mocked, the clock is fixed, and the app is served over
 * http:// exactly like Netlify serves it.
 */
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { startServer } = require("./server");

const args = process.argv.slice(2);
const MODE = args.includes("--record") ? "record" : "verify";
const SKIP_VISUAL = args.includes("--skip-visual");
const ONLY = (args.find(a => a.startsWith("--only=")) || "").slice(7);
const rootArg = args.find(a => a.startsWith("--root="));
const ROOT = path.resolve(rootArg ? rootArg.slice(7) : path.join(__dirname, "..", "site"));
const BASE_DIR = path.join(__dirname, "baseline");
const RESULTS_FILE = path.join(BASE_DIR, "results.json");
const SCREENS_DIR = path.join(BASE_DIR, "screens");
const ACTUAL_DIR = path.join(BASE_DIR, "screens-actual");
const FIXTURES = path.join(__dirname, "fixtures");

const T0 = Date.parse("2026-11-28T10:00:00Z");
const T0S = Math.floor(T0 / 1000);

fs.mkdirSync(SCREENS_DIR, { recursive: true });
fs.mkdirSync(FIXTURES, { recursive: true });
fs.rmSync(ACTUAL_DIR, { recursive: true, force: true });

/* ------------------------------------------------------------------ mock data */

const gdeltDate = secondsAgo => {
    const d = new Date((T0S - secondsAgo) * 1000).toISOString(); // 2026-11-28T09:45:00.000Z
    return d.replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");       // 20261128T094500Z
};

function hnItem(id) {
    const base = {
        id, type: "story", by: `author${id % 5}`, time: T0S - id * 600,
        score: (id * 37) % 101, descendants: id % 7,
        title: `Mock story ${id}`, url: `https://news.example.com/s/${id}`
    };
    if (id === 7) delete base.url;                                   // "Ask HN" style: no link
    if (id === 59) { base.title = "Mock story 5!"; }                 // duplicate TITLE of story 5
    if (id === 60) { base.title = "Mock story sixty"; base.url = "https://news.example.com/s/4"; } // duplicate URL of story 4
    return base;
}

const GDELT_JSON = {
    articles: [
        { url: "https://news.example.org/g/1", title: "GDELT headline one", seendate: gdeltDate(100), domain: "news.example.org", source: "Example" },
        { url: "https://news.example.org/g/2", title: "GDELT headline two", seendate: gdeltDate(1300), domain: "news.example.org" },
        { url: "https://news.example.org/g/3", title: "GDELT headline three", seendate: gdeltDate(2500), domain: "world.example.org" },
        { url: "https://news.example.org/g/4", title: "GDELT headline four", seendate: gdeltDate(3700), domain: "world.example.org" },
        { url: "https://news.example.org/g/5", title: "सुप्रीम कोर्ट का फैसला", seendate: gdeltDate(4900), domain: "hindi.example.org" },
        { url: "https://news.example.org/g/6", title: "भारत ने जीता मैच", seendate: gdeltDate(6100), domain: "hindi.example.org" }
    ]
};

const BBC_XML = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>BBC</title>
<item><title>BBC mock item 1</title><link>https://bbc.example.com/1</link><pubDate>Sat, 28 Nov 2026 09:30:00 GMT</pubDate></item>
<item><title>Mock story 3</title><link>https://bbc.example.com/dup</link><pubDate>Sat, 28 Nov 2026 09:20:00 GMT</pubDate></item>
<item><title>BBC mock item 3</title><link>https://bbc.example.com/3</link><pubDate>Sat, 28 Nov 2026 08:00:00 GMT</pubDate></item>
</channel></rss>`;

/* ------------------------------------------------------------------ app harness */

async function newApp(browser, base, o = {}) {
    const scenario = o.scenario || "full";
    const ctx = await browser.newContext({
        viewport: o.viewport || { width: 1400, height: 900 },
        hasTouch: !!o.touch, isMobile: !!o.touch,
        deviceScaleFactor: 1, locale: "en-US", timezoneId: "UTC", serviceWorkers: "block"
    });
    const stats = { hnTop: 0, hnItems: 0, gdelt: 0, rss: 0 };
    const errors = [];

    // The fixed clock must be installed BEFORE our own init script, otherwise it replaces our timer hook.
    const page = await ctx.newPage();
    page.on("pageerror", e => errors.push(e.message));
    await page.clock.setFixedTime(T0);

    await ctx.addInitScript(({ seed }) => {
        // Deterministic Math.random (test-only): the game picks missions / daily challenges randomly.
        let seedState = 123456789;
        Math.random = () => {
            seedState = (seedState + 0x6D2B79F5) | 0;
            let t = Math.imul(seedState ^ (seedState >>> 15), 1 | seedState);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
        // record window.open / timers / audio so behaviour can be observed
        window.__opens = [];
        window.open = (...a) => { window.__opens.push(a); return null; };
        window.__intervals = [];
        const si = window.setInterval.bind(window);
        window.setInterval = (fn, delay, ...r) => { window.__intervals.push({ delay, fn }); return si(fn, delay, ...r); };
        window.__audio = { starts: 0, stops: 0, plays: 0, pauses: 0 };
        if (window.AudioBufferSourceNode) {
            const s = AudioBufferSourceNode.prototype.start, t = AudioBufferSourceNode.prototype.stop;
            AudioBufferSourceNode.prototype.start = function (...a) { window.__audio.starts++; return s.apply(this, a); };
            AudioBufferSourceNode.prototype.stop = function (...a) { window.__audio.stops++; return t.apply(this, a); };
        }
        const pl = HTMLMediaElement.prototype.play, pa = HTMLMediaElement.prototype.pause;
        HTMLMediaElement.prototype.play = function (...a) { window.__audio.plays++; return pl.apply(this, a); };
        HTMLMediaElement.prototype.pause = function (...a) { window.__audio.pauses++; return pa.apply(this, a); };
        try {
            if (seed && !sessionStorage.getItem("__seeded")) {
                for (const k of Object.keys(seed)) localStorage.setItem(k, seed[k]);
                sessionStorage.setItem("__seeded", "1");
            }
        } catch (e) {}
    }, { seed: o.seed || null });

    await ctx.route("**/*", route => {
        const url = route.request().url();
        if (url.startsWith(base)) return route.continue();

        const u = new URL(url);
        if (u.hostname === "fonts.googleapis.com") return route.fulfill({ contentType: "text/css", body: "" });

        if (u.hostname === "hacker-news.firebaseio.com") {
            if (scenario === "allfail") return route.abort();
            if (u.pathname.endsWith("topstories.json")) {
                stats.hnTop++;
                return route.fulfill({ json: Array.from({ length: 60 }, (_, i) => i + 1) });
            }
            const id = Number(u.pathname.match(/item\/(\d+)\.json/)?.[1]);
            stats.hnItems++;
            return route.fulfill({ json: hnItem(id) });
        }
        if (u.hostname === "api.gdeltproject.org") {
            stats.gdelt++;
            return scenario === "full" ? route.fulfill({ json: GDELT_JSON }) : route.abort();
        }
        if (u.hostname === "api.allorigins.win") {
            stats.rss++;
            const target = decodeURIComponent(u.searchParams.get("url") || "");
            if (scenario === "full" && target.includes("feeds.bbci.co.uk")) {
                return route.fulfill({ contentType: "application/xml", body: BBC_XML });
            }
            return route.abort();
        }
        return route.abort();
    });

    const app = { ctx, page, stats, errors, base, close: () => ctx.close() };
    if (!o.noGoto) {
        await page.goto(base + "/index.html");
        if (!o.noWait) await waitFeed(page, scenario);
    }
    return app;
}

const waitFeed = (p, scenario) => scenario === "allfail"
    ? p.waitForFunction(() => /No news sources responded/.test(document.getElementById("news-feed").textContent))
    : p.waitForSelector("#news-feed .news-card");

const nav = (p, label) => p.click(`nav .nav-link:has-text("${label}")`);
const cardCount = p => p.$$eval("#news-feed .news-card", c => c.length);
const text = (p, sel) => p.$eval(sel, e => e.textContent.replace(/\s+/g, " ").trim());
const vis = (p, sel) => p.isVisible(sel);
const lsRaw = (p, key) => p.evaluate(k => localStorage.getItem(k), key);
const lsKeys = p => p.evaluate(() => Object.keys(localStorage).sort());
const activeNav = p => p.$$eval("nav .active", a => a.map(x => x.textContent.trim()));

const cardInfo = (p, n = Infinity) => p.$$eval("#news-feed .news-card", (cs, n) => cs.slice(0, n).map(c => {
    const m = c.querySelectorAll(".news-meta span");
    return {
        source: m[0].textContent, time: m[1].textContent,
        title: c.querySelector("h2").textContent.replace(/\s+/g, " ").replace(/\s*↗$/, "").trim(),
        byline: c.querySelector(".news-description").textContent.replace(/\s+/g, " ").trim(),
        links: [...c.querySelectorAll(".news-actions a")].map(a => a.textContent.trim() + " > " + a.getAttribute("href")),
        like: c.querySelector(".like-btn").textContent.trim(),
        comments: c.querySelector(".comment-toggle").textContent.trim(),
        save: c.querySelector(".bookmark-btn").textContent.trim()
    };
}), n);

async function playGame(p) {
    await nav(p, "Games");
    await p.click("[data-game-play]");
    await p.waitForSelector("#dogRunner #bigPlay", { state: "visible" });
    await p.waitForFunction(() => !!document.querySelector('script[src*="music"]'));
    await p.waitForTimeout(900);
}
const gdr = (p, sel) => p.$eval("#dogRunner " + sel, e => e.textContent.replace(/\s+/g, " ").trim());
const dr = (p, sel) => p.locator("#dogRunner " + sel);

/* ------------------------------------------------------------------ check registry */

const checks = [];
const check = (name, fn, opt = {}) => checks.push({ name, fn, ...opt });

const NEXUS_FIXTURE = {
    nexusLikes: JSON.stringify({ "hn-3": true, "hn-10": true }),
    nexusBookmarks: JSON.stringify(["hn-3", "hn-20"]),
    nexusComments: JSON.stringify({ "hn-3": ["Fixture comment one", "<b>not bold</b>"] })
};

/* ============================ NEWS: loading, merging, rendering ============================ */

check("news/initial-render", async ({ browser, base }) => {
    const a = await newApp(browser, base);
    const o = {
        count: await cardCount(a.page),
        first5: await cardInfo(a.page, 5),
        loadMoreButtonExists: (await a.page.$("#load-more-news")) !== null,   // Load More was removed: must stay false
        loadingTextGone: !(await text(a.page, "#news-feed")).includes("Connecting"),
        jsErrors: a.errors.length
    };
    await a.close();
    return o;
});

check("news/sources-merge-dedupe-sort", async ({ browser, base }) => {
    const a = await newApp(browser, base);
    const p = a.page;
    // Home now shows the 50 newest stories. The merge / de-duplication checks look at the whole pool of recent stories.
    const shown = await cardInfo(p);
    const all = await p.evaluate(() => window.Nexus.state.allStories.map(s => ({
        source: s.source, title: s.title, time: s.time, ids: String(s.id)
    })));
    const links = t => shown.find(c => c.title === t)?.links;
    const bySource = {};
    all.forEach(c => bySource[c.source] = (bySource[c.source] || 0) + 1);
    const o = {
        poolTotal: all.length,
        bySource,
        dupTitleRemoved: !all.some(c => c.title.startsWith("Mock story 5!")),
        dupUrlRemoved: !all.some(c => c.title === "Mock story sixty"),
        crossSourceDupKept: all.filter(c => c.title === "Mock story 3").map(c => c.source),
        devanagariTitlesSurviving: all.filter(c => /[\u0900-\u097F]/.test(c.title)).length, // characterizes current behaviour (2 sent, how many survive?)
        poolNewestFirst: all.every((c, i) => i === 0 || all[i - 1].time >= c.time),
        shownCount: shown.length,
        shownTitlesNewestFirst: shown.slice(0, 12).map(c => c.title + " | " + c.time),
        poolIdsUnique: new Set(all.map(c => c.ids)).size === all.length,
        noUrlStory: links("Mock story 7"),
        gdeltFields: shown.find(c => c.title === "GDELT headline one"),
        rssFields: shown.find(c => c.title === "BBC mock item 1"),
        loadMoreButtonExists: (await p.$("#load-more-news")) !== null,
        requests: a.stats,
        jsErrors: a.errors.length
    };
    await a.close();
    return o;
});

check("news/latest-50-no-load-more-no-infinite-scroll", async ({ browser, base }) => {
    const a = await newApp(browser, base);
    const p = a.page;
    const o = { initial: await cardCount(p), loadMoreButtonExists: (await p.$("#load-more-news")) !== null, poolSize: await p.evaluate(() => window.Nexus.state.allStories.length) };
    await p.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await p.waitForTimeout(700);
    o.afterScrollToBottom = await cardCount(p);
    o.pageStillShowsOnly = (await cardInfo(p)).length;
    o.jsErrors = a.errors.length;
    await a.close();
    return o;
});

check("news/source-failures", async ({ browser, base }) => {
    const o = {};
    let a = await newApp(browser, base, { scenario: "hn-only" });
    o.hnOnlyCount = await cardCount(a.page);
    o.hnOnlyJsErrors = a.errors.length;
    await a.close();

    a = await newApp(browser, base, { scenario: "allfail" });
    o.allFailMessage = await text(a.page, "#news-feed");
    o.allFailJsErrors = a.errors.length;
    await a.close();
    return o;
});

check("news/headline-click-opens-original", async ({ browser, base }) => {
    const a = await newApp(browser, base);
    const p = a.page;
    await p.click("#news-feed .clickable-headline");
    const o = {
        opens: await p.evaluate(() => window.__opens),
        noUrlHeadlineHasDataUrl: await p.$$eval("#news-feed .clickable-headline", h => h.filter(x => x.textContent.includes("Mock story 7")).map(x => x.hasAttribute("data-url"))),
        jsErrors: a.errors.length
    };
    await a.close();
    return o;
});

check("news/auto-refresh-timer", async ({ browser, base }) => {
    const a = await newApp(browser, base);
    const p = a.page;
    const o = { intervalDelays: await p.evaluate(() => window.__intervals.map(i => i.delay)) };
    const fire = () => p.evaluate(() => window.__intervals.find(i => i.delay === 300000).fn());

    const before = a.stats.hnTop;
    await fire(); await p.waitForTimeout(700);
    o.refreshedOnHome = a.stats.hnTop - before;

    await nav(p, "Trending");
    const b2 = a.stats.hnTop;
    await fire(); await p.waitForTimeout(500);
    o.refreshedOnTrending = a.stats.hnTop - b2;

    await nav(p, "Games");
    const b3 = a.stats.hnTop;
    await fire(); await p.waitForTimeout(500);
    o.refreshedInGames = a.stats.hnTop - b3;
    o.jsErrors = a.errors.length;
    await a.close();
    return o;
});

/* ============================ SOCIAL: like / save / comment ============================ */

check("social/like", async ({ browser, base }) => {
    const a = await newApp(browser, base);
    const p = a.page;
    await p.click("#news-feed article.news-card:nth-of-type(2) .like-btn");
    const o = { afterLike: (await cardInfo(p, 3)).map(c => c.like), stored: await lsRaw(p, "nexusLikes") };
    await p.reload(); await waitFeed(p);
    o.afterReload = (await cardInfo(p, 3)).map(c => c.like);
    await p.click("#news-feed article.news-card:nth-of-type(2) .like-btn");
    o.afterUnlike = (await cardInfo(p, 3)).map(c => c.like);
    o.storedAfterUnlike = await lsRaw(p, "nexusLikes");
    o.jsErrors = a.errors.length;
    await a.close();
    return o;
});

check("social/bookmark", async ({ browser, base }) => {
    const a = await newApp(browser, base);
    const p = a.page;
    await p.click("#news-feed article.news-card:nth-of-type(1) .bookmark-btn");
    await p.click("#news-feed article.news-card:nth-of-type(3) .bookmark-btn");
    const o = { stored: await lsRaw(p, "nexusBookmarks"), buttons: (await cardInfo(p, 3)).map(c => c.save) };
    await nav(p, "Bookmarks");
    o.bookmarksView = (await cardInfo(p)).map(c => c.title);
    o.bookmarksActive = await activeNav(p);
    await p.reload(); await waitFeed(p);
    await nav(p, "Bookmarks");
    o.bookmarksAfterReload = (await cardInfo(p)).map(c => c.title);
    await p.click("#news-feed article.news-card:nth-of-type(1) .bookmark-btn");
    o.afterUnsaveInView = (await cardInfo(p)).map(c => c.title);
    o.storedAfterUnsave = await lsRaw(p, "nexusBookmarks");
    o.jsErrors = a.errors.length;
    await a.close();
    return o;
});

check("social/comments-and-escaping", async ({ browser, base }) => {
    const a = await newApp(browser, base);
    const p = a.page;
    const card = "#news-feed article.news-card:nth-of-type(1)";
    const o = { panelHiddenInitially: await p.$eval(card + " .comment-section", e => e.hidden) };
    await p.click(card + " .comment-toggle");
    o.panelOpenAfterToggle = await p.$eval(card + " .comment-section", e => !e.hidden);
    await p.fill(card + " .comment-form input", "First comment");
    await p.press(card + " .comment-form input", "Enter");
    o.panelOpenAfterSubmit = await p.$eval(card + " .comment-section", e => !e.hidden);
    await p.fill(card + " .comment-form input", '<img src=x onerror="window.__xss=1"><b>bold</b>');
    await p.press(card + " .comment-form input", "Enter");
    await p.waitForTimeout(150);
    o.commentTexts = await p.$$eval(card + " .user-comment", e => e.map(x => x.textContent));
    o.noInjectedElements = await p.$eval(card + " .comment-list", e => e.querySelectorAll("img,b").length);
    o.xssExecuted = await p.evaluate(() => window.__xss === 1);
    o.counter = (await cardInfo(p, 1))[0].comments;
    o.stored = await lsRaw(p, "nexusComments");
    await p.fill(card + " .comment-form input", "   ");
    o.emptyInputBlockedByRequired = await p.$eval(card + " .comment-form input", e => e.required);
    await p.reload(); await waitFeed(p);
    o.counterAfterReload = (await cardInfo(p, 1))[0].comments;
    o.jsErrors = a.errors.length;
    await a.close();
    return o;
});

check("social/current-quirk-like-redraws-feed-and-closes-comments", async ({ browser, base }) => {
    const a = await newApp(browser, base);
    const p = a.page;
    const card = "#news-feed article.news-card:nth-of-type(1)";
    await p.click(card + " .comment-toggle");
    await p.fill(card + " .comment-form input", "unsent draft");
    await p.click(card + " .like-btn");
    const o = {
        panelStillOpen: await p.$eval(card + " .comment-section", e => !e.hidden),
        draftKept: await p.$eval(card + " .comment-form input", e => e.value)
    };
    await a.close();
    return o;
});

check("social/saved-data-fixture-renders", async ({ browser, base }) => {
    const a = await newApp(browser, base, { seed: NEXUS_FIXTURE });
    const p = a.page;
    const homeTop = await cardInfo(p, 25);
    const pick = t => homeTop.find(c => c.title === t);
    const o = {
        story3: pick("Mock story 3"), story10: pick("Mock story 10"), story20: pick("Mock story 20"),
        commentTexts: await p.$$eval("#news-feed article.news-card:nth-of-type(3) .user-comment", e => e.map(x => x.textContent)),
        keysAfter: await lsKeys(p),
        jsErrors: a.errors.length
    };
    await nav(p, "Bookmarks");
    o.bookmarksView = (await cardInfo(p)).map(c => c.title);
    await a.close();
    return o;
});

/* ============================ NAVIGATION + SEARCH ============================ */

check("nav/modes-and-active-state", async ({ browser, base }) => {
    const a = await newApp(browser, base, { seed: NEXUS_FIXTURE });
    const p = a.page;
    const o = { start: { active: await activeNav(p), count: await cardCount(p), title: await text(p, ".topbar h2") } };
    for (const label of ["Explore", "Trending", "Bookmarks", "Home"]) {
        await nav(p, label);
        o[label] = {
            active: await activeNav(p), count: await cardCount(p), title: await text(p, ".topbar h2"),
            first4: (await cardInfo(p, 4)).map(c => c.title)
        };
    }
    // the sidebar CATEGORIES section was removed on purpose (Personal mode replaces it); Home / Explore / Trending / Bookmarks / Games stay
    o.categoriesSection = await p.$$eval(".categories, #topic-filter, .topic-chip", e => e.length);
    o.navLinks = await p.$$eval("nav .nav-link", a => a.map(x => x.textContent.trim()));
    o.jsErrors = a.errors.length;
    await a.close();
    return o;
});

check("search/filters-and-clear-behaviour", async ({ browser, base }) => {
    const a = await newApp(browser, base);
    const p = a.page;
    const q = async s => { await p.fill(".search-box input", s); return { count: await cardCount(p), first: (await cardInfo(p, 1))[0]?.title ?? (await text(p, "#news-feed")) }; };
    const o = {
        byTitle: await q("mock story 1"),
        byAuthor: await q("author2"),
        bySource: await q("bbc"),
        caseInsensitive: await q("MOCK STORY 10"),
        padded: await q("  story 2  "),
        none: await q("zzzz-nothing"),
        cleared: await q(""),
        activeAfterSearch: await activeNav(p),
        titleAfterSearch: await text(p, ".topbar h2")
    };
    await nav(p, "Trending");
    await nav(p, "Home");
    o.homeAfterSearchCount = await cardCount(p);
    o.searchBoxKeptValue = await p.inputValue(".search-box input");
    o.jsErrors = a.errors.length;
    await a.close();
    return o;
});

check("search/typing-in-box-is-not-hijacked", async ({ browser, base }) => {
    const a = await newApp(browser, base);
    const p = a.page;
    await p.focus(".search-box input");
    await p.keyboard.type("a b c");
    const o = { typed: await p.inputValue(".search-box input") };
    await a.close();
    return o;
});

/* ============================ GAMES SECTION ============================ */

check("games/hub-and-section-switching", async ({ browser, base }) => {
    const a = await newApp(browser, base);
    const p = a.page;
    const state = async () => ({
        topbar: await text(p, ".topbar h2") + " / " + await text(p, ".topbar p"),
        welcome: await vis(p, ".welcome"), heading: await vis(p, ".feed-heading"),
        feed: await vis(p, "#news-feed"),
        gamesView: await vis(p, "#games-view"), feedClass: await p.$eval(".feed", e => e.className), active: await activeNav(p)
    });
    const o = { news: await state() };
    await nav(p, "Games");
    o.hub = await state();
    o.hubContent = {
        heading: await text(p, ".games-heading"), tiles: await p.$$eval(".game-tile", t => t.map(x => x.innerText.replace(/\s+/g, " ").trim())),
        stageHidden: await p.$eval("#game-stage-dog-runner", e => e.hidden)
    };
    await nav(p, "Trending");
    o.leaveToTrending = await state();
    await nav(p, "Games"); await nav(p, "Home");
    o.leaveToHome = await state();
    o.homeCardCount = await cardCount(p);
    o.jsErrors = a.errors.length;
    await a.close();
    return o;
});

check("games/search-from-games-returns-to-news", async ({ browser, base }) => {
    const a = await newApp(browser, base);
    const p = a.page;
    await nav(p, "Games");
    await p.fill(".search-box input", "story 2");
    const o = {
        gamesViewVisible: await vis(p, "#games-view"), active: await activeNav(p), count: await cardCount(p),
        topbar: await text(p, ".topbar h2"), feedClass: await p.$eval(".feed", e => e.className)
    };
    await a.close();
    return o;
});

check("games/lifecycle-open-pause-resume-music", async ({ browser, base }) => {
    const a = await newApp(browser, base);
    const p = a.page;
    const o = { musicScriptBeforePlay: await p.evaluate(() => document.querySelectorAll('script[src*="music"]').length) };
    await playGame(p);
    o.afterPlay = {
        stageVisible: await vis(p, "#game-stage-dog-runner"), hubVisible: await vis(p, "#games-hub"),
        rootVisible: await vis(p, "#dogRunner"), toolbar: await text(p, ".game-toolbar"),
        musicScripts: await p.evaluate(() => document.querySelectorAll('script[src*="music"]').length),
        musicGlobalCleaned: await p.evaluate(() => typeof window.DOG_RUNNER_MUSIC)
    };
    await dr(p, "#bigPlay").click({ force: true });
    await p.waitForTimeout(1500);
    o.running = { pauseBtn: await gdr(p, "#pauseBtn"), gamePage: await vis(p, "#dogRunner #gamePage") };
    const audioBeforeLeave = await p.evaluate(() => ({ ...window.__audio }));
    o.audioStartedWhilePlaying = audioBeforeLeave.starts + audioBeforeLeave.plays > 0;

    await nav(p, "Home"); // leave while running
    await p.waitForTimeout(300);
    const audioAfterLeave = await p.evaluate(() => ({ ...window.__audio }));
    o.afterLeave = {
        rootVisible: await vis(p, "#dogRunner"), bodyLock: await p.evaluate(() => document.body.classList.contains("dr-lock")),
        audioStopped: (audioAfterLeave.stops + audioAfterLeave.pauses) > (audioBeforeLeave.stops + audioBeforeLeave.pauses)
    };
    await nav(p, "Games");
    o.hubAfterReturn = { hub: await vis(p, "#games-hub"), stageHidden: await p.$eval("#game-stage-dog-runner", e => e.hidden) };
    await p.click("[data-game-play]");
    await p.waitForTimeout(500);
    o.resumed = {
        musicScripts: await p.evaluate(() => document.querySelectorAll('script[src*="music"]').length),
        gamePageVisible: await vis(p, "#dogRunner #gamePage"), pauseBtn: await gdr(p, "#pauseBtn")
    };
    await p.click("[data-game-back]");
    o.backButton = { hub: await vis(p, "#games-hub"), stageHidden: await p.$eval("#game-stage-dog-runner", e => e.hidden), topbar: await text(p, ".topbar h2") };
    o.jsErrors = a.errors.length;
    await a.close();

    // Leaving from the game's MENU (no run in progress): the menu music must still stop.
    const b = await newApp(browser, base);
    await playGame(b.page);
    await b.page.click('#dogRunner #home .card:has(h3:text-is("SETTINGS"))');   // a click inside the game = the audio "gesture"
    await b.page.click("#dogRunner #settings .back");
    await b.page.waitForTimeout(700);
    const m1 = await b.page.evaluate(() => ({ ...window.__audio }));
    o.menuMusicStarted = m1.starts + m1.plays > 0;
    await nav(b.page, "Home");
    await b.page.waitForTimeout(300);
    const m2 = await b.page.evaluate(() => ({ ...window.__audio }));
    o.menuMusicStoppedOnLeave = (m2.stops + m2.pauses) > (m1.stops + m1.pauses);
    o.menuJsErrors = b.errors.length;
    await b.close();
    return o;
});

check("games/keyboard-is-not-hijacked", async ({ browser, base }) => {
    const a = await newApp(browser, base);
    const p = a.page;
    const prevented = (sel, code) => p.evaluate(({ sel, code }) => {
        const e = new KeyboardEvent("keydown", { code, key: code === "Space" ? " " : code, cancelable: true, bubbles: true });
        (document.querySelector(sel) || document.body).dispatchEvent(e);
        return e.defaultPrevented;
    }, { sel, code });
    const o = { newsSpace: await prevented("body", "Space"), newsArrowUp: await prevented("body", "ArrowUp") };
    await playGame(p);
    o.gameHomeSpace = await prevented("body", "Space");
    await dr(p, "#bigPlay").click({ force: true });
    await p.waitForTimeout(500);
    o.runningSpace = await prevented("body", "Space");
    o.runningArrowDown = await prevented("body", "ArrowDown");
    o.searchInputWhileGameOpen = await prevented(".search-box input", "Space");
    await nav(p, "Home");
    o.newsAfterLeaving = await prevented("body", "Space");
    await a.close();
    return o;
});

/* ============================ DOG RUNNER ============================ */

check("game/home-screen", async ({ browser, base }) => {
    const a = await newApp(browser, base);
    const p = a.page;
    await playGame(p);
    const o = {
        title: await gdr(p, "#home h1"), tagline: await gdr(p, "#home .home-header p"),
        coins: await gdr(p, "#homeCoins"), rank: await gdr(p, "#homeLevel"), best: await gdr(p, "#homeBest"),
        heroName: await gdr(p, "#heroName"), heroBest: await gdr(p, "#heroBest"),
        bigPlay: await gdr(p, "#bigPlay"), bigLevel: await gdr(p, "#bigLevel"), gift: await gdr(p, "#giftBtn"),
        easyChecked: await dr(p, "#easyHome").isChecked(),
        cards: await p.$$eval("#dogRunner #home .card", c => c.map(x => x.querySelector("h3").textContent + " | " + x.querySelector("p").textContent)),
        previewCanvases: await p.$$eval("#dogRunner #heroDog canvas", c => c.length),
        rootClasses: await p.$eval("#dogRunner", e => e.className),
        jsErrors: a.errors.length
    };
    await a.close();
    return o;
});

const PAGES = [
    ["levels", "LEVELS", "#levelGrid .item,#levelGrid button,#levelGrid > *"],
    ["scores", "HIGH SCORES", "#scoreList li"],
    ["dogs", "DOG COLLECTION", "#dogGrid > *"],
    ["style", "OUTFITS", "#styleGrid > *"],
    ["worlds", "WORLDS", "#worldGrid > *"],
    ["shop", "SHOP & UPGRADES", "#upgradeGrid > *"],
    ["missions", "MISSIONS", "#questList > *"],
    ["stats", "STATISTICS", "#statsPanel > *"],
    ["settings", "SETTINGS", "#settings input,#settings select"]
];

check("game/every-page-opens-and-returns-home", async ({ browser, base }) => {
    const a = await newApp(browser, base);
    const p = a.page;
    await playGame(p);
    const o = {};
    for (const [id, card] of PAGES) {
        await p.click(`#dogRunner #home .card:has(h3:text-is("${card}"))`);
        await p.waitForTimeout(150);
        o[id] = {
            visible: await vis(p, `#dogRunner #${id}`), heading: await gdr(p, `#${id} h1`),
            homeHidden: !(await vis(p, "#dogRunner #home")), items: await p.$$eval("#dogRunner " + PAGES.find(x => x[0] === id)[2], e => e.length),
            text: (await gdr(p, `#${id}`)).slice(0, 700)
        };
        await p.click(`#dogRunner #${id} .back`);
        o[id].backToHome = await vis(p, "#dogRunner #home");
    }
    o.jsErrors = a.errors.length;
    await a.close();
    return o;
});

check("game/every-mode-starts", async ({ browser, base }) => {
    const a = await newApp(browser, base);
    const p = a.page;
    await playGame(p);
    const o = {};
    const back = async () => { await dr(p, "#gamePage > .back").click(); await p.waitForTimeout(150); };
    for (const [key, card] of [["classic", "PLAY"], ["time", "TIME TRIAL"], ["coin", "COIN RUSH"], ["survival", "SURVIVAL"], ["boss", "BOSS RUSH"]]) {
        await p.click(`#dogRunner #home .card:has(h3:text-is("${card}"))`);
        await p.waitForTimeout(500);
        o[key] = { gamePage: await vis(p, "#dogRunner #gamePage"), mode: await gdr(p, "#modeLabel"), distanceShown: /\d+ m/.test(await gdr(p, "#hearts")) };
        await back();
    }
    await dr(p, "#bigLevel").click({ force: true });
    await p.waitForTimeout(500);
    o.level1 = { gamePage: await vis(p, "#dogRunner #gamePage"), mode: await gdr(p, "#modeLabel") };
    await back();
    await dr(p, "#bigPlay").click({ force: true });
    await p.waitForTimeout(500);
    o.bigPlay = { mode: await gdr(p, "#modeLabel") };
    o.controls = await p.$$eval("#dogRunner .controls button", b => b.map(x => x.textContent.trim() + (getComputedStyle(x).display === "none" ? " [hidden]" : "")));
    o.jsErrors = a.errors.length;
    await a.close();
    return o;
});

check("game/gameplay-run-jump-pause-reset", async ({ browser, base }) => {
    const a = await newApp(browser, base);
    const p = a.page;
    await playGame(p);
    await dr(p, "#bigPlay").click({ force: true });
    await p.waitForTimeout(500);
    const score = async () => Number(await gdr(p, "#score"));
    const s1 = await score();
    await p.keyboard.press("Space");
    await p.waitForTimeout(2200);
    const s2 = await score();
    const o = {
        scoreIncreases: s2 > s1,
        webglCanvasVisible: await vis(p, "#dogRunner #gl3d"),
        gameCanvasSize: await p.$eval("#dogRunner #game", c => c.width + "x" + c.height),
        rootClassesWhileRunning: await p.$eval("#dogRunner", e => e.className)
    };
    for (const key of ["ArrowDown", "KeyW", "KeyE", "ShiftLeft", "ArrowLeft", "ArrowRight"]) await p.keyboard.press(key);
    await dr(p, "#pauseBtn").click();
    const a1 = await score(); await p.waitForTimeout(900); const a2 = await score();
    o.pauseFreezesScore = a1 === a2;
    await dr(p, "#pauseBtn").click();
    await p.waitForTimeout(900);
    o.resumeAdvances = (await score()) > a2;
    o.scoreAfterReset = await p.evaluate(() => {
        document.querySelector('#dogRunner [data-dr-click="resetRun"]').click();
        return document.querySelector("#dogRunner #score").textContent;
    });
    await p.keyboard.press("KeyP");
    await p.waitForTimeout(200);
    o.jsErrors = a.errors.length;
    await a.close();
    return o;
});

const SETTINGS_FLOW = async p => {
    await p.click('#dogRunner #home .card:has(h3:text-is("SETTINGS"))');
    await dr(p, "#setMusic").uncheck();
    await dr(p, "#reducedMotion").check();
    await dr(p, "#set3d").uncheck();
    await dr(p, "#setView").selectOption("side");
    await dr(p, '#settings [data-dr-click="saveSettings"]').click();
};
const readSettings = async p => ({
    music: await dr(p, "#setMusic").isChecked(), sfx: await dr(p, "#setSfx").isChecked(),
    reduced: await dr(p, "#reducedMotion").isChecked(), threeD: await dr(p, "#set3d").isChecked(), view: await dr(p, "#setView").inputValue()
});

check("game/save-roundtrip-and-keys", async ({ browser, base }) => {
    const a = await newApp(browser, base);
    const p = a.page;
    await playGame(p);
    await dr(p, "#giftBtn").click();
    await p.waitForTimeout(200);
    const o = { coinsAfterGift: await gdr(p, "#homeCoins"), giftAfter: await gdr(p, "#giftBtn") };
    await SETTINGS_FLOW(p);
    await p.waitForTimeout(200);
    const raw = await lsRaw(p, "dogRunnerUltimate_v1");
    const save = JSON.parse(raw);
    o.saveTopLevelKeys = Object.keys(save).sort();
    o.saveCoins = save.coins;
    o.saveSettings = save.settings;
    o.localStorageKeys = await lsKeys(p);
    if (MODE === "record") fs.writeFileSync(path.join(FIXTURES, "dog-runner-save.json"), raw);

    await p.reload(); await waitFeed(p); await playGame(p);
    o.coinsAfterReload = await gdr(p, "#homeCoins");
    await p.click('#dogRunner #home .card:has(h3:text-is("SETTINGS"))');
    o.settingsAfterReload = await readSettings(p);
    o.jsErrors = a.errors.length;
    await a.close();
    return o;
});

check("game/existing-save-fixture-loads", async ({ browser, base }) => {
    const raw = fs.readFileSync(path.join(FIXTURES, "dog-runner-save.json"), "utf8");
    const a = await newApp(browser, base, { seed: { dogRunnerUltimate_v1: raw } });
    const p = a.page;
    await playGame(p);
    const o = {
        coins: await gdr(p, "#homeCoins"), rank: await gdr(p, "#homeLevel"), gift: await gdr(p, "#giftBtn"),
        stored: JSON.parse(await lsRaw(p, "dogRunnerUltimate_v1")).coins
    };
    await p.click('#dogRunner #home .card:has(h3:text-is("SETTINGS"))');
    o.settings = await readSettings(p);
    await p.click("#dogRunner #settings .back");
    await dr(p, "#bigPlay").click({ force: true });
    await p.waitForTimeout(1200);
    o.runsWithSavedSettings = {
        sideViewNoBack3d: !(await p.$eval("#dogRunner", e => e.classList.contains("back3d"))),
        webglVisible: await vis(p, "#dogRunner #gl3d"), gamePage: await vis(p, "#dogRunner #gamePage")
    };
    o.jsErrors = a.errors.length;
    await a.close();
    return o;
});

check("game/3d-view-defaults", async ({ browser, base }) => {
    const a = await newApp(browser, base);
    const p = a.page;
    await playGame(p);
    await dr(p, "#bigPlay").click({ force: true });
    await p.waitForTimeout(1200);
    const o = {
        rootClasses: await p.$eval("#dogRunner", e => e.className),
        webglVisible: await vis(p, "#dogRunner #gl3d"),
        gameClass: await p.$eval("#dogRunner #game", e => e.className),
        laneButtonsVisible: await p.$$eval("#dogRunner .lanebtn", b => b.map(x => getComputedStyle(x).display)),
        jsErrors: a.errors.length
    };
    await a.close();
    return o;
});

/* ============================ MOBILE / TOUCH ============================ */

check("mobile/layout-and-touch-game", async ({ browser, base }) => {
    const a = await newApp(browser, base, { touch: true, viewport: { width: 390, height: 844 } });
    const p = a.page;
    const noHScroll = () => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    const o = { feedNoHScroll: await noHScroll(), navLinks: await p.$$eval("nav .nav-link", l => l.length), categoriesHidden: !(await vis(p, ".categories")) };
    await nav(p, "Games");
    o.hubNoHScroll = await noHScroll();
    await p.click("[data-game-play]");
    await p.waitForSelector("#dogRunner #bigPlay", { state: "visible" });
    await p.waitForTimeout(900);
    o.homeNoHScroll = await noHScroll();
    o.touchClass = await p.$eval("#dogRunner", e => e.classList.contains("touch"));
    await dr(p, "#bigPlay").tap({ force: true });
    await p.waitForTimeout(1500);
    o.playing = await p.evaluate(() => {
        const g = document.querySelector("#dogRunner #gamePage"), r = g.getBoundingClientRect();
        return {
            position: getComputedStyle(g).position, rect: [Math.round(r.width), Math.round(r.height)],
            bodyLocked: document.body.classList.contains("dr-lock"), zIndex: getComputedStyle(g).zIndex,
            shootVisible: !!document.querySelector("#dogRunner #shootBtn").offsetParent || getComputedStyle(document.querySelector("#dogRunner #shootBtn")).position === "absolute",
            rootClasses: document.querySelector("#dogRunner").className
        };
    });
    await p.setViewportSize({ width: 844, height: 390 });
    await p.waitForTimeout(800);
    o.landscape = await p.evaluate(() => {
        const r = document.querySelector("#dogRunner #gamePage").getBoundingClientRect();
        return [Math.round(r.width), Math.round(r.height)];
    });
    o.jsErrors = a.errors.length;
    await a.close();
    return o;
});

/* ============================ GLOBAL HYGIENE ============================ */

check("hygiene/localStorage-keys-inventory", async ({ browser, base }) => {
    const a = await newApp(browser, base);
    const p = a.page;
    await p.click("#news-feed article.news-card:nth-of-type(1) .like-btn");
    await p.click("#news-feed article.news-card:nth-of-type(2) .bookmark-btn");
    await p.click("#news-feed article.news-card:nth-of-type(3) .comment-toggle");
    await p.fill("#news-feed article.news-card:nth-of-type(3) .comment-form input", "x");
    await p.press("#news-feed article.news-card:nth-of-type(3) .comment-form input", "Enter");
    await playGame(p);
    await dr(p, "#giftBtn").click();
    const o = { keys: await lsKeys(p), sessionKeys: await p.evaluate(() => Object.keys(sessionStorage).filter(k => k !== "__seeded")), jsErrors: a.errors.length };
    await a.close();
    return o;
});

check("hygiene/window-globals (soft: expected to change as code is modularised)", async ({ browser, base }) => {
    const bctx = await browser.newContext();
    await bctx.route(base + "/__blank.html", r => r.fulfill({ contentType: "text/html", body: "<!doctype html><title>blank</title>" }));
    const blank = await bctx.newPage();
    await blank.goto(base + "/__blank.html");
    const baseline = new Set(await blank.evaluate(() => Object.getOwnPropertyNames(window)));
    await bctx.close();
    const a = await newApp(browser, base);
    await playGame(a.page);
    const names = await a.page.evaluate(() => Object.getOwnPropertyNames(window));
    const o = { addedGlobals: names.filter(n => !baseline.has(n) && !n.startsWith("__")).sort() };
    await a.close();
    return o;
}, { soft: true });

/* ============================ VISUAL (screenshot hashes) ============================ */

const visual = (name, fn) => check("visual/" + name, async ctx => {
    const hashes = await fn(ctx);
    return hashes;
}, { visual: true });

/* --- tiny dependency-free PNG decoder, used to compare screenshots pixel by pixel --- */
const zlib = require("zlib");

function decodePng(buf) {
    let pos = 8, width, height, bitDepth, colorType;
    const idat = [];
    while (pos < buf.length) {
        const len = buf.readUInt32BE(pos), type = buf.toString("ascii", pos + 4, pos + 8), data = buf.subarray(pos + 8, pos + 8 + len);
        if (type === "IHDR") { width = data.readUInt32BE(0); height = data.readUInt32BE(4); bitDepth = data[8]; colorType = data[9]; if (data[12] !== 0) throw new Error("interlaced PNG"); }
        else if (type === "IDAT") idat.push(data);
        else if (type === "IEND") break;
        pos += 12 + len;
    }
    if (bitDepth !== 8 || ![2, 6].includes(colorType)) throw new Error("unsupported PNG format");
    const bpp = colorType === 6 ? 4 : 3, stride = width * bpp;
    const raw = zlib.inflateSync(Buffer.concat(idat)), out = Buffer.alloc(height * stride);
    for (let y = 0; y < height; y++) {
        const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
        for (let x = 0; x < stride; x++) {
            const a = x >= bpp ? out[y * stride + x - bpp] : 0, b = y > 0 ? out[(y - 1) * stride + x] : 0, c = x >= bpp && y > 0 ? out[(y - 1) * stride + x - bpp] : 0;
            let v = line[x];
            if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
            else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
            out[y * stride + x] = v & 255;
        }
    }
    return { width, height, bpp, data: out };
}

const PIXEL_TOLERANCE = 2; // per colour channel (0-255): ignores renderer dithering noise, catches any visible change

function compareImages(A, B) {
    if (A.width !== B.width || A.height !== B.height) return `size changed ${A.width}x${A.height} -> ${B.width}x${B.height}`;
    if (A.bpp !== B.bpp) return "colour format changed";
    let bad = 0, max = 0;
    for (let i = 0; i < A.data.length; i += A.bpp) {
        let worst = 0;
        for (let c = 0; c < A.bpp; c++) worst = Math.max(worst, Math.abs(A.data[i + c] - B.data[i + c]));
        if (worst > PIXEL_TOLERANCE) bad++;
        if (worst > max) max = worst;
    }
    return bad === 0 ? null : `${bad} pixels differ (largest colour change ${max}/255)`;
}

async function shot(page, name, target) {
    // html{scroll-behavior:smooth} makes scrolling animate; pin the scroll position so screenshots are reproducible
    await page.addStyleTag({ content: "html{scroll-behavior:auto !important}" });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.mouse.move(1, 1);       // park the pointer where nothing has a hover effect
    await page.waitForTimeout(250);
    const loc = target ? page.locator(target) : null;
    const opts = { animations: "disabled", caret: "hide", mask: [page.locator("canvas")], maskColor: "#ff00ff" };
    const buf = loc ? await loc.screenshot(opts) : await page.screenshot(opts);
    const file = `${name}.png`;

    if (MODE === "record") {
        fs.writeFileSync(path.join(SCREENS_DIR, file), buf);
        return "match";
    }
    fs.mkdirSync(ACTUAL_DIR, { recursive: true });
    fs.writeFileSync(path.join(ACTUAL_DIR, file), buf);
    const baselineFile = path.join(SCREENS_DIR, file);
    if (!fs.existsSync(baselineFile)) return "no baseline image";
    const problem = compareImages(decodePng(fs.readFileSync(baselineFile)), decodePng(buf));
    return problem ? "MISMATCH: " + problem : "match";
}

visual("desktop-news-views", async ({ browser, base }) => {
    const a = await newApp(browser, base, { seed: NEXUS_FIXTURE });
    const p = a.page, h = {};
    await p.waitForTimeout(300);
    h["desktop-feed-home"] = await shot(p, "desktop-feed-home");
    await nav(p, "Trending"); h["desktop-feed-trending"] = await shot(p, "desktop-feed-trending");
    await nav(p, "Bookmarks"); h["desktop-feed-bookmarks"] = await shot(p, "desktop-feed-bookmarks");
    await nav(p, "Home"); await p.click("#news-feed article.news-card:nth-of-type(3) .comment-toggle");
    h["desktop-feed-comments-open"] = await shot(p, "desktop-feed-comments-open");
    await a.close();
    return h;
});

visual("desktop-games", async ({ browser, base }) => {
    const a = await newApp(browser, base);
    const p = a.page, h = {};
    await nav(p, "Games");
    h["desktop-games-hub"] = await shot(p, "desktop-games-hub");
    await p.click("[data-game-play]");
    await p.waitForSelector("#dogRunner #bigPlay", { state: "visible" });
    await p.waitForTimeout(900);
    h["desktop-game-home"] = await shot(p, "desktop-game-home");
    for (const [id, card] of PAGES) {
        await p.click(`#dogRunner #home .card:has(h3:text-is("${card}"))`);
        await p.waitForTimeout(200);
        h["desktop-game-page-" + id] = await shot(p, "desktop-game-page-" + id, "#dogRunner");
        await p.click(`#dogRunner #${id} .back`);
    }
    await a.close();
    return h;
});

visual("mobile", async ({ browser, base }) => {
    const a = await newApp(browser, base, { touch: true, viewport: { width: 390, height: 844 } });
    const p = a.page, h = {};
    h["mobile-feed-home"] = await shot(p, "mobile-feed-home");
    await nav(p, "Games");
    h["mobile-games-hub"] = await shot(p, "mobile-games-hub");
    await p.click("[data-game-play]");
    await p.waitForSelector("#dogRunner #bigPlay", { state: "visible" });
    await p.waitForTimeout(900);
    h["mobile-game-home"] = await shot(p, "mobile-game-home");
    await a.close();
    return h;
});

/* ------------------------------------------------------------------ runner */

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function diffObjects(expected, actual, prefix = "", out = []) {
    if (same(expected, actual)) return out;
    if (expected && actual && typeof expected === "object" && typeof actual === "object") {
        for (const k of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
            diffObjects(expected[k], actual[k], prefix ? `${prefix}.${k}` : k, out);
        }
    } else out.push({ path: prefix, expected, actual });
    return out;
}

(async () => {
    const { server, url } = await startServer(ROOT);
    const browser = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--autoplay-policy=no-user-gesture-required"] });
    const baseline = MODE === "verify" && fs.existsSync(RESULTS_FILE) ? JSON.parse(fs.readFileSync(RESULTS_FILE, "utf8")) : null;
    if (MODE === "verify" && !baseline) { console.error("No baseline found. Run: node tests/run.js --record"); process.exit(2); }

    console.log(`\nNEXUS tests | mode: ${MODE} | project: ${ROOT}\n`);
    const results = {};
    let failed = 0, warned = 0, passed = 0, skipped = 0;

    for (const c of checks) {
        if (c.visual && SKIP_VISUAL) { skipped++; continue; }
        if (ONLY && !c.name.includes(ONLY)) continue;
        let obs;
        try {
            obs = await c.fn({ browser, base: url });
        } catch (error) {
            obs = { __crashed: String(error.message).split("\n")[0] };
        }
        results[c.name] = obs;

        if (MODE === "record") {
            const crashed = obs && obs.__crashed;
            const jsErr = JSON.stringify(obs).match(/"(?:\w*[jJ]sErrors)":(\d+)/g)?.some(m => !m.endsWith(":0"));
            if (crashed || jsErr) { failed++; console.log(`  ✗ ${c.name}  (cannot record: ${crashed || "JavaScript errors on the page"})`); }
            else { passed++; console.log(`  ● recorded  ${c.name}`); }
            continue;
        }

        const expected = baseline.results[c.name];
        const diffs = expected === undefined ? [{ path: "(no baseline)", expected: null, actual: "present" }] : diffObjects(expected, obs);
        if (!diffs.length) { passed++; console.log(`  ✓ ${c.name}`); }
        else if (c.soft) { warned++; console.log(`  ! ${c.name}  (soft: ${diffs.length} difference(s), expected during modularisation)`); diffs.slice(0, 8).forEach(d => console.log(`      ${d.path}: ${JSON.stringify(d.expected)} -> ${JSON.stringify(d.actual)}`)); }
        else {
            failed++; console.log(`  ✗ ${c.name}`);
            diffs.slice(0, 12).forEach(d => console.log(`      ${d.path}: expected ${JSON.stringify(d.expected)?.slice(0, 160)}  got ${JSON.stringify(d.actual)?.slice(0, 160)}`));
            if (diffs.length > 12) console.log(`      ... and ${diffs.length - 12} more`);
        }
    }

    await browser.close(); server.close();

    if (MODE === "record" && ONLY) {
        console.log("\n(--only run: baseline file NOT written)");
    } else if (MODE === "record") {
        fs.writeFileSync(RESULTS_FILE, JSON.stringify({ recordedAgainst: path.basename(ROOT), checks: checks.length, results }, null, 2));
        console.log(`\nBaseline written: ${path.relative(process.cwd(), RESULTS_FILE)}  (${passed} recorded, ${failed} problems)`);
    } else {
        console.log(`\n${passed} passed, ${failed} FAILED, ${warned} soft warnings${skipped ? `, ${skipped} visual skipped` : ""}`);
        if (failed) console.log("Screenshots from this run (for comparing failures): tests/baseline/screens-actual/");
    }
    process.exit(failed ? 1 : 0);
})();
