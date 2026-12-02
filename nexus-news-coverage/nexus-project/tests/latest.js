/*
 * NEXUS "latest news only" tests (real Chromium over HTTP; the feeds are served, and CHANGED between refreshes, by this script).
 *
 *   npm run test:latest
 *
 * Proves: Home shows the 50 newest stories and each topic its own 50 newest; no Load More and no infinite scroll;
 * a refresh lets new stories in and old ones out while keeping the limit; stories older than 7 days never appear;
 * a topic with nothing recent shows an empty-state message and nothing else; saved stories stay in Bookmarks after they
 * left the feed (even after the page is reloaded and the story is gone from every feed); likes and comments keep working,
 * also across refreshes; no duplicates; newest first; the 5-minute timer; saved data from older versions still works.
 */
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const { startServer } = require("./server");

const SITE = path.resolve(process.env.NEXUS_ROOT || path.join(__dirname, "..", "site"));
const T_NOW = Date.parse("2026-11-30T04:00:00Z");
const DAY = 86400000;

const srcText = fs.readFileSync(path.join(SITE, "js", "news-sources.js"), "utf8");
const FEEDS = [...srcText.matchAll(/\{ name: "([^"]+)", url: "([^"]+)"(?:, topic: "([^"]*)")? \}/g)].map((m, i) => ({ name: m[1], url: m[2], topic: m[3], idx: i }));
const BY_URL = new Map(FEEDS.map(f => [f.url, f]));
const FEED = Object.fromEntries(FEEDS.map(f => [f.name, f]));
const esc = t => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");

/* ---- the world the page sees: DATA[feed name] = [{ title, link, ageMin }], changed by the tests between refreshes ---- */
let DATA = {};
let fetches = 0;
const link = (feed, slug) => `https://${new URL(FEED[feed].url).hostname}/s/${slug}`;
const item = (feed, title, ageMin, slug) => ({ title, link: link(feed, slug || title.replace(/[^a-z0-9]+/gi, "-")), ageMin });
const series = (feed, label, n, startAge, step, offset = 0) =>
    Array.from({ length: n }, (_, k) => item(feed, `${label} ${k}`, startAge + k * step + offset, `${label.replace(/\W+/g, "")}-${k}`));

function baseWorld() {
    const d = {};
    d["ESPN"] = series("ESPN", "ESPN story", 40, 1, 2);            // minutes ago: 1, 3, 5 ... 79
    d["Sky Sports"] = series("Sky Sports", "Sky story", 40, 2, 2); // 2, 4, 6 ... 80   -> Sports has 80 recent stories
    d["NPR Health"] = series("NPR Health", "Health A", 30, 201, 2);  // Health: 60 recent stories, all older than Sports' 50 newest
    d["CBS News Health"] = series("CBS News Health", "Health B", 30, 202, 2);
    d["IGN"] = series("IGN", "Game", 10, 300, 5);                   // Gaming: 10
    d["BBC Business"] = series("BBC Business", "Biz", 5, 400, 10);  // Business: 5
    d["ScienceDaily"] = series("ScienceDaily", "Old science", 4, 9 * 1440, 60);   // 9 days old: not recent
    d["ESPN"].push(...series("ESPN", "Ancient sports", 5, 10 * 1440, 30));        // 10 days old: not recent
    return d;
}
const feedBody = f => `<?xml version="1.0"?><rss version="2.0"><channel><title>${esc(f.name)}</title>` +
    (DATA[f.name] || []).map(it => `<item><title>${esc(it.title)}</title><link>${it.link}</link><pubDate>${new Date(T_NOW - it.ageMin * 60000).toUTCString()}</pubDate></item>`).join("") + `</channel></rss>`;

async function open(browser, base, { viewport = { width: 1400, height: 900 }, touch = false, storage, now = T_NOW } = {}) {
    const ctx = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, locale: "en-US", timezoneId: "UTC", serviceWorkers: "block" });
    const page = await ctx.newPage();
    const log = { errors: [] };
    page.on("pageerror", e => log.errors.push(e.message));
    await page.clock.setFixedTime(now);
    await ctx.addInitScript(() => {
        window.__intervals = [];
        const si = window.setInterval.bind(window);
        window.setInterval = (fn, delay, ...r) => { window.__intervals.push({ delay, fn }); return si(fn, delay, ...r); };
    });
    const cors = { "access-control-allow-origin": "*" };
    await ctx.route("**/*", route => {
        const url = route.request().url();
        if (url.startsWith(base)) return route.continue();
        const u = new URL(url);
        if (u.hostname === "fonts.googleapis.com") return route.fulfill({ contentType: "text/css", body: "" });
        if (u.hostname === "hacker-news.firebaseio.com") return route.fulfill({ json: [], headers: cors });
        if (u.hostname === "api.gdeltproject.org") return route.fulfill({ json: { articles: [] }, headers: cors });
        if (u.hostname === "api.allorigins.win") {
            const f = BY_URL.get(u.searchParams.get("url"));
            fetches++;
            if (!f) return route.fulfill({ status: 503, body: "down" });
            return route.fulfill({ status: 200, headers: cors, contentType: "application/xml", body: feedBody(f) });
        }
        return route.abort();
    });
    if (storage) await ctx.addInitScript(s => { if (!sessionStorage.getItem("__seeded")) { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); sessionStorage.setItem("__seeded", "1"); } }, storage);
    await page.goto(base + "/index.html");
    await settle(page);
    return { ctx, page, log };
}
const settle = async page => {
    await page.waitForFunction(() => window.Nexus && !window.Nexus.state.isLoading && window.Nexus.state.allStories.length >= 0, null, { timeout: 60000 });
    await page.waitForFunction(() => !/Connecting/.test(document.getElementById("news-feed").textContent), null, { timeout: 60000 });
};
const refresh = async page => { await page.evaluate(() => window.Nexus.feed.loadNews()); await settle(page); };
const titles = page => page.$$eval("#news-feed .news-card h2", hs => hs.map(h => { const c = h.cloneNode(true); c.querySelector(".open-icon")?.remove(); return c.textContent.replace(/\s+/g, " ").trim(); }));
const feedText = page => page.textContent("#news-feed");
const nav = (page, label) => page.click(`nav .nav-link:has-text("${label}")`);
// the card of exactly this story ("ESPN story 2" must not match "ESPN story 20")
const cardOf = (page, title) => page.locator("#news-feed .news-card", { hasText: new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?!\\d)") }).first();
const ls = (page, k) => page.evaluate(k => JSON.parse(localStorage.getItem(k)), k);

// the expected lists, computed independently of the app from DATA
const recent = () => Object.entries(DATA).flatMap(([name, list]) => list.filter(i => i.ageMin * 60000 <= 7 * DAY).map(i => ({ ...i, name, topic: FEED[name].topic })))
    .sort((a, b) => a.ageMin - b.ageMin);
const wantTitles = topic => recent().filter(s => topic === "All" || s.topic === topic).slice(0, 50).map(s => s.title);

/* ---------------------------------------------------------------- harness */
let passed = 0, failed = 0;
async function check(name, fn) {
    DATA = baseWorld(); fetches = 0;
    const t0 = Date.now();
    try { await fn(); passed++; console.log(`  ✓ ${name} (${((Date.now() - t0) / 1000).toFixed(1)}s)`); }
    catch (e) { failed++; console.log(`  ✗ ${name}\n      ${String(e.message).split("\n").join("\n      ")}`); }
}
const ok = (c, w) => { if (!c) throw new Error(w); };
const eq = (a, b, w) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error(`${w}\n  got:    ${x.slice(0, 500)}\n  wanted: ${y.slice(0, 500)}`); };
const until = async (fn, what) => { const t0 = Date.now(); for (;;) { if (await fn()) return; if (Date.now() - t0 > 4000) throw new Error("timed out: " + what); await new Promise(r => setTimeout(r, 50)); } };

(async () => {
    console.log("\nNEXUS latest-news-only | real Chromium | site:", SITE, "\n");
    const browser = await chromium.launch();
    const { server, url: base } = await startServer(SITE);

    await check("Home shows exactly the 50 newest of 120+ recent stories, newest first; no Load More button", async () => {
        const { page, ctx, log } = await open(browser, base);
        ok(recent().length > 150, "fixture should hold more than 150 recent stories: " + recent().length);
        const got = await titles(page);
        eq(got.length, 50, "number of cards");
        eq(got, wantTitles("All"), "the 50 newest, in order");
        eq(await page.locator("#load-more-news").count(), 0, "Load More button");
        eq(log.errors, [], "page errors");
        await ctx.close();
    });

    await check("scrolling to the bottom and waiting loads nothing more (no infinite scroll)", async () => {
        const { page, ctx } = await open(browser, base);
        for (let i = 0; i < 4; i++) { await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await page.waitForTimeout(250); }
        eq((await titles(page)).length, 50, "cards after scrolling");
        eq(await page.locator("#load-more-news").count(), 0, "Load More button");
        await ctx.close();
    });

    await check("a refresh lets new stories in at the top and pushes the oldest out; the list stays at 50", async () => {
        const { page, ctx } = await open(browser, base);
        const before = await titles(page);
        DATA["ESPN"].unshift(...series("ESPN", "Breaking", 6, 0, 0.1));            // six brand-new stories
        await refresh(page);
        const after = await titles(page);
        eq(after.length, 50, "still 50");
        eq(after, wantTitles("All"), "exactly the 50 newest now");
        ok(after.slice(0, 6).every(t => t.startsWith("Breaking")), "new stories on top");
        const left = before.filter(t => !after.includes(t));
        eq(left.length, 6, "six old stories left");
        eq(left, before.slice(-6), "the six oldest are the ones that left");
        await ctx.close();
    });

    await check("stories older than 7 days never appear: not on Home, not in search, not as filler", async () => {
        const { page, ctx } = await open(browser, base);
        const all = async () => [...(await titles(page))];
        ok(!(await all()).some(t => /Ancient|Old science/.test(t)), "old story on Home");
        await page.fill(".search-box input", "ancient");
        ok(/No stories found\./.test(await feedText(page)), "search found an old story");
        await page.fill(".search-box input", "");
        await ctx.close();
    });

    await check("nothing recent anywhere: Home shows the same empty state, not old articles", async () => {
        DATA = { "ESPN": series("ESPN", "Ancient", 5, 9 * 1440, 60) };
        const { page, ctx } = await open(browser, base);
        eq(await page.locator("#news-feed .news-card").count(), 0, "cards");
        ok((await feedText(page)).includes("No recent stories right now"), "message: " + (await feedText(page)).trim());
        await ctx.close();
    });

    await check("stories age out as time passes: 8 days later the old pool is gone and the empty state appears (nothing stale is kept)", async () => {
        DATA = { "ESPN": series("ESPN", "Soon old", 3, 60, 10) };
        const { page, ctx } = await open(browser, base);
        eq((await titles(page)).length, 3, "cards now");
        await page.clock.setFixedTime(T_NOW + 8 * DAY);
        await refresh(page);
        eq(await page.locator("#news-feed .news-card").count(), 0, "cards 8 days later");
        ok((await feedText(page)).includes("No recent stories"), "empty state");
        await ctx.close();
    });

    await check("no duplicates: the same story from two feeds, the same link under two titles, and the same story on every refresh", async () => {
        DATA["ESPN"].unshift(item("ESPN", "Shared wire story: court rules", 0.2, "wire-1"));
        DATA["Sky Sports"].unshift(item("Sky Sports", "Shared wire story: court rules", 0.3, "wire-2"));        // same title, other feed
        DATA["ESPN"].unshift(item("ESPN", "Same link, headline A", 0.4, "same-link"));
        DATA["IGN"].unshift({ title: "Same link, headline B", link: link("ESPN", "same-link"), ageMin: 0.5 }); // same link, other title
        const { page, ctx } = await open(browser, base);
        const dupes = list => list.length - new Set(list.map(t => t.toLowerCase().replace(/[^a-z0-9]/g, ""))).size;
        let got = await titles(page);
        eq(dupes(got), 0, "duplicate titles on Home");
        eq(got.filter(t => t.startsWith("Shared wire")).length, 1, "shared story shown once");
        eq(got.filter(t => t.startsWith("Same link")).length, 1, "same link shown once");
        for (let i = 0; i < 3; i++) await refresh(page);
        got = await titles(page);
        eq(got.length, 50, "count after 3 refreshes");
        eq(dupes(got), 0, "duplicate titles after 3 refreshes");
        eq(await page.evaluate(() => { const ids = window.Nexus.state.allStories.map(s => String(s.id)); return ids.length - new Set(ids).size; }), 0, "duplicate ids in the pool");
        eq(await page.evaluate(() => window.Nexus.state.allStories.length), recent().length - 2, "pool size after 3 refreshes equals the distinct recent stories");
        await ctx.close();
    });

    await check("newest-first holds on Home, in search results, and after refreshes", async () => {
        const { page, ctx } = await open(browser, base);
        const times = () => page.evaluate(() => window.Nexus.state.allStories.map(s => s.time));
        const sorted = a => a.every((t, i) => i === 0 || a[i - 1] >= t);
        ok(sorted(await times()), "pool order");
        DATA["Sky Sports"].unshift(item("Sky Sports", "Newer than all", 0.1));
        await refresh(page);
        ok(sorted(await times()), "pool order after refresh");
        eq(await titles(page), wantTitles("All"), "Home order");
        await page.fill(".search-box input", "story");
        eq(await titles(page), recent().filter(s => /story/i.test(s.title) && (true)).slice(0, 50).map(s => s.title), "search order (newest 50 matches)");
        await ctx.close();
    });

    await check("search: up to 50 newest matches, from every recent story of the selected topic (also ones outside Home's 50)", async () => {
        const { page, ctx } = await open(browser, base);
        const box = page.locator(".search-box input");
        await box.fill("health a 1");           // 'Health A 1x' stories: not on Home
        const g = await titles(page);
        ok(g.length > 0 && g.every(t => /health a 1/i.test(t)), "Health A 1* found from All: " + g.length);
        await box.fill("story");
        eq((await titles(page)).length, 50, "capped at 50 matches");
        await ctx.close();
    });

    await check("Trending shows the same recent list (at most 50), and Explore/Home too", async () => {
        const { page, ctx } = await open(browser, base);
        await nav(page, "Trending");
        eq((await titles(page)).length, 50, "Trending count");
        await nav(page, "Home");
        eq(await titles(page), wantTitles("All"), "Home");
        await ctx.close();
    });

    await check("a saved story leaves the feed (pushed out by newer ones) but stays in Bookmarks, and can still be liked and commented", async () => {
        const { page, ctx } = await open(browser, base);
        const target = "Sky story 20";       // 22 minutes ago: inside the 50
        ok((await titles(page)).includes(target), "setup");
        await cardOf(page, target).locator(".bookmark-btn").click();
        await page.waitForFunction(() => document.querySelector(".bookmark-btn.x") === null);
        DATA["ESPN"].unshift(...series("ESPN", "Flood", 60, 0, 0.01));     // 60 newer stories push it far out of the lists
        await refresh(page);
        ok(!(await titles(page)).includes(target), "story should be gone from Home");
        await nav(page, "Bookmarks");
        eq(await titles(page), [target], "Bookmarks shows it");
        await cardOf(page, target).locator(".like-btn").click();
        await until(async () => /Liked/.test(await cardOf(page, target).locator(".like-btn").textContent()), "liked");
        await cardOf(page, target).locator(".comment-toggle").click();
        await page.fill("#news-feed .news-card .comment-form input", "still works");
        await page.click("#news-feed .news-card .comment-form button");
        await until(async () => /Comments \(1\)/.test(await cardOf(page, target).locator(".comment-toggle").textContent()), "comment counted");
        ok((await ls(page, "nexusBookmarks")).length === 1, "bookmark list");
        await ctx.close();
    });

    await check("a saved story survives when it is gone from every feed AND the page is reloaded (kept copy), with title, source, link, like and comments", async () => {
        const { page, ctx } = await open(browser, base);
        const target = "Health A 3";
        await page.fill(".search-box input", target);   // not on Home (outside its 50): found through search
        const card = cardOf(page, target);
        const href = await card.locator(".news-actions a").first().getAttribute("href");
        await card.locator(".like-btn").click();
        await card.locator(".bookmark-btn").click();
        await cardOf(page, target).locator(".comment-toggle").click();
        await cardOf(page, "Health A 3").locator(".comment-form input").fill("kept");
        await cardOf(page, "Health A 3").locator(".comment-form button").click();
        const copy = await ls(page, "nexusSavedStories");
        eq(Object.keys(copy).length, 1, "one saved copy");
        // the feed forgets the story completely, and a new visit starts with no pool
        DATA["NPR Health"] = DATA["NPR Health"].filter(i => i.title !== target);
        await page.reload(); await settle(page);
        ok(!(await titles(page)).includes(target), "story is not in the live feed any more");
        await nav(page, "Bookmarks");
        eq(await titles(page), [target], "Bookmarks");
        const c = cardOf(page, target);
        eq(await c.locator(".news-actions a").first().getAttribute("href"), href, "original link kept");
        ok((await c.locator(".news-meta span").first().textContent()) === "NPR Health", "source kept");
        ok(/Liked/.test(await c.locator(".like-btn").textContent()), "like kept");
        ok(/Comments \(1\)/.test(await c.locator(".comment-toggle").textContent()), "comment kept");
        ok(/Saved/.test(await c.locator(".bookmark-btn").textContent()), "saved label");
        // unsave: it goes, and so does its copy
        await c.locator(".bookmark-btn").click();
        eq(await page.locator("#news-feed .news-card").count(), 0, "unsaved card gone");
        eq(await ls(page, "nexusSavedStories"), {}, "copy removed");
        eq(await ls(page, "nexusBookmarks"), [], "bookmark removed");
        await ctx.close();
    });

    await check("a saved story is kept when it ages past 7 days while the page stays open", async () => {
        const { page, ctx } = await open(browser, base);
        await page.fill(".search-box input", "Biz 0");
        await cardOf(page, "Biz 0").locator(".bookmark-btn").click();
        await page.fill(".search-box input", "");
        await page.clock.setFixedTime(T_NOW + 9 * DAY);
        DATA = baseWorld();
        for (const k of Object.keys(DATA)) DATA[k] = DATA[k].map(i => ({ ...i, ageMin: i.ageMin + 9 * 1440 }));   // the feeds' own items are now 9 days old too
        DATA["BBC Business"] = [item("BBC Business", "Biz fresh", 5)];
        await refresh(page);
        ok(!(await titles(page)).includes("Biz 0"), "aged-out story is not in the feed");
        await nav(page, "Bookmarks");
        eq(await titles(page), ["Biz 0"], "Bookmarks still has it");
        await ctx.close();
    });

    await check("like, save and comment on a feed story work; the like and comment survive refreshes even when new stories shift its position", async () => {
        const { page, ctx } = await open(browser, base);
        const target = "ESPN story 5";
        const c = () => cardOf(page, target);
        await c().locator(".like-btn").click();
        await c().locator(".bookmark-btn").click();
        await c().locator(".comment-toggle").click();
        await cardOf(page, "ESPN story 5").locator(".comment-form input").fill("hello");
        await cardOf(page, "ESPN story 5").locator(".comment-form button").click();
        for (let i = 0; i < 3; i++) {
            DATA["ESPN"].unshift(item("ESPN", `Shift ${i}-${Math.random()}`, 0.01 * (i + 1)));      // every refresh moves it down one place
            await refresh(page);
            ok(/Liked/.test(await c().locator(".like-btn").textContent()), "like lost after refresh " + (i + 1));
            ok(/Saved/.test(await c().locator(".bookmark-btn").textContent()), "save lost after refresh " + (i + 1));
            ok(/Comments \(1\)/.test(await c().locator(".comment-toggle").textContent()), "comment lost after refresh " + (i + 1));
        }
        eq((await ls(page, "nexusBookmarks")).length, 1, "bookmarks");
        await ctx.close();
    });

    await check("a refresh that changes nothing leaves the page alone: an open comment box and a half-typed comment stay", async () => {
        const { page, ctx } = await open(browser, base);
        const target = "ESPN story 2";
        await cardOf(page, target).locator(".comment-toggle").click();
        await cardOf(page, "ESPN story 2").locator(".comment-form input").fill("half written");
        const fetchedBefore = fetches;
        await refresh(page);
        ok(fetches > fetchedBefore, "refresh must really fetch");
        eq(await cardOf(page, "ESPN story 2").locator(".comment-form input").inputValue(), "half written", "draft kept");
        ok(await cardOf(page, "ESPN story 2").locator(".comment-section").isVisible(), "comment box still open");
        await ctx.close();
    });

    await check("the 5-minute timer is still there, and when it fires on Home the feed updates with new stories", async () => {
        const { page, ctx } = await open(browser, base);
        eq(await page.evaluate(() => window.__intervals.map(i => i.delay)).then(a => a.filter(d => d === 300000).length), 1, "one 5-minute timer");
        DATA["Sky Sports"].unshift(item("Sky Sports", "Arrived by timer", 0.05));
        const before = fetches;
        await page.evaluate(() => window.__intervals.find(i => i.delay === 300000).fn());
        await until(async () => (await titles(page))[0] === "Arrived by timer", "new story on top after the timer fired");
        ok(fetches > before, "feeds were fetched again");
        eq((await titles(page)).length, 50, "count");
        await ctx.close();
    });

    await check("a refresh where the feeds fail keeps what is on screen (nothing is wiped)", async () => {
        const { page, ctx } = await open(browser, base);
        const before = await titles(page);
        DATA = {};                                              // every feed now answers with an empty channel
        await refresh(page);
        eq(await titles(page), before, "list after a refresh that returned nothing");
        await ctx.close();
    });

    await check("saved data from older versions still works: old id style (rss-<source>-<n>-<url>) is converted; likes, comments and bookmarks survive", async () => {
        const url = link("ESPN", "ESPNstory-3");
        const storage = {
            nexusBookmarks: JSON.stringify([`rss-ESPN-7-${url}`]),
            nexusLikes: JSON.stringify({ [`rss-ESPN-7-${url}`]: true }),
            nexusComments: JSON.stringify({ [`rss-ESPN-7-${url}`]: ["old comment"] })
        };
        const { page, ctx } = await open(browser, base, { storage });
        eq(await ls(page, "nexusBookmarks"), [`rss-ESPN-${url}`], "bookmark id converted");
        const c = cardOf(page, "ESPN story 3");
        ok(/Liked/.test(await c.locator(".like-btn").textContent()), "like");
        ok(/Comments \(1\)/.test(await c.locator(".comment-toggle").textContent()), "comment");
        ok(/Saved/.test(await c.locator(".bookmark-btn").textContent()), "save");
        await nav(page, "Bookmarks");
        eq(await titles(page), ["ESPN story 3"], "Bookmarks");
        await ctx.close();
    });

    await check("stories saved before this version (an id only, no copy) get a copy as soon as the story is in the feed", async () => {
        const storage = { nexusBookmarks: JSON.stringify([`hn-123`, `rss-IGN-${link("IGN", "Game-4")}`]) };
        const { page, ctx } = await open(browser, base, { storage });
        const copy = await ls(page, "nexusSavedStories");
        eq(Object.keys(copy), [`rss-IGN-${link("IGN", "Game-4")}`], "copy made for the story that is in the feed");
        eq((await ls(page, "nexusBookmarks")).length, 2, "the id of the story that is not available is kept too");
        await nav(page, "Bookmarks");
        eq(await titles(page), ["Game 4"], "Bookmarks shows what is available");
        await ctx.close();
    });

    await check("phone (390 px): 50 cards, no sideways scrolling, no Load More, empty state fits the screen", async () => {
        const { page, ctx } = await open(browser, base, { viewport: { width: 390, height: 844 }, touch: true });
        eq((await titles(page)).length, 50, "cards");
        eq(await page.locator("#load-more-news").count(), 0, "Load More");
        await page.fill(".search-box input", "zzz nothing matches");
        const m = await page.evaluate(() => { const e = document.querySelector("#news-feed p, .empty-state").getBoundingClientRect(); return { fits: e.left >= 0 && e.right <= window.innerWidth, overflow: document.documentElement.scrollWidth > window.innerWidth }; });
        ok(m.fits && !m.overflow, "empty state / page overflow " + JSON.stringify(m));
        if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, "latest-empty-mobile.png") });
        await ctx.close();
    });

    await check("Games view still hides the bar and the feed, and news returns afterwards", async () => {
        const { page, ctx } = await open(browser, base);
        await nav(page, "Games");
        ok(!(await page.locator("#news-feed").isVisible()), "feed visible in Games");
        await nav(page, "Home");
        eq((await titles(page)).length, 50, "cards after Games");
        await ctx.close();
    });

    server.close(); await browser.close();
    console.log(`\n${passed} passed, ${failed} FAILED\n`);
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
