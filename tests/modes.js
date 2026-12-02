/*
 * NEXUS Global / Personal tests (real Chromium over HTTP; the feeds are SIMULATED by this script, not live).
 *
 *   npm run test:modes
 *
 * Proves: Global has no category chips and the sidebar has no CATEGORIES section; Personal collects, limits and shows its
 * OWN stories (also ones outside Global's 50), only from the chosen interests, with fair shares, the 7-day rule and no filler;
 * one request per feed per refresh cycle in both modes and none when switching; automatic refresh in both modes;
 * search scope per mode; likes, saves, comments and Bookmarks; interest screen, persistence, layout.
 * It cannot prove anything about real publishers or the real proxies.
 */
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const { startServer } = require("./server");

const SITE = path.resolve(process.env.NEXUS_ROOT || path.join(__dirname, "..", "site"));
const T_NOW = Date.parse("2026-11-30T04:00:00Z");
const DAY = 86400000;
const TOPICS = ["Technology & AI", "Business & Finance", "Science & Space", "World Politics", "Gaming", "Entertainment & Music", "Sports", "Health", "Startups", "Culture & Society"];
const PER_INTEREST = 40, DISPLAY = 60;                       // the documented Personal limits

const srcText = fs.readFileSync(path.join(SITE, "js", "news-sources.js"), "utf8");
const FEEDS = [...srcText.matchAll(/\{ name: "([^"]+)", url: "([^"]+)"(?:, topic: "([^"]*)")? \}/g)].map((m, i) => ({ name: m[1], url: m[2], topic: m[3], idx: i }));
const BY_URL = new Map(FEEDS.map(f => [f.url, f]));
const FEED = Object.fromEntries(FEEDS.map(f => [f.name, f]));
const esc = t => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");

/* ---- the simulated world: DATA[feed] = [{ title, link, ageMin }]. Every age is unique (one second per feed index), so order is never a tie ---- */
let DATA = {};
let reqs = [];                                               // every feed URL requested, in order
let HOLD = null;                                             // { names:Set, release:Promise } : feeds that wait
const link = (feed, slug) => `https://${new URL(FEED[feed].url).hostname}/s/${slug}`;
const ser = (feed, label, n, start, step) => Array.from({ length: n }, (_, k) => ({
    title: `${label} ${k}`, link: link(feed, `${label.replace(/\W+/g, "")}-${k}`), ageMin: start + k * step + FEED[feed].idx / 60
}));

function baseWorld() {
    return {
        // Sports: 120 stories, all newer than 4 hours: they fill Global's 50 completely
        "ESPN": ser("ESPN", "ESPN", 40, 1, 2),
        "Sky Sports": ser("Sky Sports", "Sky", 40, 2, 2),
        "BBC Sport": ser("BBC Sport", "BBCSport", 40, 3, 2),
        // Health and Gaming are OLDER (2.5 hours and more): none of them can be in Global's 50
        "NPR Health": ser("NPR Health", "HealthA", 15, 150, 10),
        "CBS News Health": ser("CBS News Health", "HealthB", 15, 155, 10),
        "IGN": ser("IGN", "Game", 40, 200, 10),
        "Eurogamer": ser("Eurogamer", "EuroG", 4, 210, 10),             // publishers added in the coverage pass
        "Rock Paper Shotgun": ser("Rock Paper Shotgun", "RPS", 4, 215, 10),
        // other topics with recent stories
        "Ars Technica": ser("Ars Technica", "TechA", 6, 3, 20),
        "NPR Technology": ser("NPR Technology", "TechB", 6, 13, 20),
        "BBC Business": ser("BBC Business", "Biz", 8, 6, 15),
        "Space.com": ser("Space.com", "Space", 8, 9, 15),
        "BBC News": ser("BBC News", "Politics", 8, 11, 15),
        "Variety": ser("Variety", "Movie", 8, 17, 15),
        "TechCrunch": [...ser("TechCrunch", "Startup", 3, 20, 30), ...ser("TechCrunch", "OldStartup", 10, 9 * 1440, 60)],   // 3 recent + 10 too old
        "NPR Culture": ser("NPR Culture", "OldCulture", 8, 9 * 1440, 60),   // Culture & Society: nothing recent
        "NDTV": ser("NDTV", "General", 8, 5, 15)                            // a general-news feed: no topic
    };
}
const feedBody = f => `<?xml version="1.0"?><rss version="2.0"><channel><title>${esc(f.name)}</title>` +
    (DATA[f.name] || []).map(it => `<item><title>${esc(it.title)}</title><link>${it.link}</link><pubDate>${new Date(T_NOW - it.ageMin * 60000).toUTCString()}</pubDate></item>`).join("") + `</channel></rss>`;

/* ---- what the page should show, computed here from DATA, independently of the app ---- */
const recent = () => Object.entries(DATA).flatMap(([name, list]) => list.filter(i => i.ageMin * 60000 <= 7 * DAY).map(i => ({ ...i, name, topic: FEED[name].topic })))
    .sort((a, b) => a.ageMin - b.ageMin);
const globalTitles = () => recent().slice(0, 50).map(s => s.title);
function expectedPersonal(interests) {
    const queues = interests.map(t => recent().filter(s => s.topic === t).slice(0, PER_INTEREST)).filter(q => q.length)
        .sort((a, b) => a[0].ageMin - b[0].ageMin);              // the interest with the newest story goes first
    const chosen = [];
    for (let round = 0; chosen.length < DISPLAY; round++) {
        let any = false;
        for (const q of queues) if (chosen.length < DISPLAY && q[round]) { chosen.push(q[round]); any = true; }
        if (!any) break;
    }
    chosen.sort((a, b) => a.ageMin - b.ageMin);
    return { chosen, titles: chosen.map(s => s.title) };
}

/* ---- the page ---- */
async function open(browser, base, { viewport = { width: 1400, height: 900 }, touch = false, storage, settleToo = true } = {}) {
    const ctx = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, locale: "en-US", timezoneId: "UTC", serviceWorkers: "block" });
    const page = await ctx.newPage();
    const log = { errors: [] };
    page.on("pageerror", e => log.errors.push(e.message));
    await page.clock.setFixedTime(T_NOW);
    await ctx.addInitScript(() => {
        window.__intervals = [];
        const si = window.setInterval.bind(window);
        window.setInterval = (fn, delay, ...r) => { window.__intervals.push({ delay, fn }); return si(fn, delay, ...r); };
    });
    const cors = { "access-control-allow-origin": "*" };
    await ctx.route("**/*", async route => {
        const url = route.request().url();
        if (url.startsWith(base)) return route.continue();
        const u = new URL(url);
        if (u.hostname === "fonts.googleapis.com") return route.fulfill({ contentType: "text/css", body: "" });
        if (u.hostname === "hacker-news.firebaseio.com") return route.fulfill({ json: [], headers: cors });
        if (u.hostname === "api.gdeltproject.org") return route.fulfill({ json: { articles: [] }, headers: cors });
        if (u.hostname === "api.allorigins.win") {
            const f = BY_URL.get(u.searchParams.get("url"));
            if (f) reqs.push(f.url);
            if (!f) return route.fulfill({ status: 503, body: "down" });
            if (HOLD && HOLD.names.has(f.name)) await HOLD.release;
            return route.fulfill({ status: 200, headers: cors, contentType: "application/xml", body: feedBody(f) }).catch(() => {});
        }
        return route.abort();
    });
    // seeded once per tab (not again on reload), so reloads really test what the page saved
    if (storage) await ctx.addInitScript(s => { if (!sessionStorage.getItem("__seeded")) { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); sessionStorage.setItem("__seeded", "1"); } }, storage);
    await page.goto(base + "/index.html");
    if (settleToo) await settle(page);
    return { ctx, page, log };
}
const settle = async page => {
    await page.waitForFunction(() => window.Nexus && !window.Nexus.state.isLoading && !window.Nexus.state.personalLoading, null, { timeout: 60000 });
    await page.waitForFunction(() => !/Connecting/.test(document.getElementById("news-feed").textContent), null, { timeout: 60000 });
};
const refresh = async page => { await page.evaluate(() => window.Nexus.feed.loadNews()); await settle(page); };
const titles = page => page.$$eval("#news-feed .news-card h2", hs => hs.map(h => { const c = h.cloneNode(true); c.querySelector(".open-icon")?.remove(); return c.textContent.replace(/\s+/g, " ").trim(); }));
const feedText = page => page.textContent("#news-feed");
const cardOf = (page, title) => page.locator("#news-feed .news-card", { hasText: new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?!\\d)") }).first();
const nav = (page, label) => page.click(`nav .nav-link:has-text("${label}")`);
const modeBtn = (page, mode) => page.locator(`.mode-btn[data-mode="${mode}"]`);
const pressed = page => page.$$eval(".mode-btn[aria-pressed='true']", bs => bs.map(b => b.dataset.mode));
const ls = (page, k) => page.evaluate(k => { const v = localStorage.getItem(k); return v === null ? null : JSON.parse(v); }, k);
const option = (page, topic) => page.locator(`.interest-option[data-topic="${topic.replace(/"/g, '\\"')}"]`);
const panelOpen = page => page.locator("#interest-panel").isVisible();
const feedVisible = page => page.locator("#news-feed").isVisible();
const choose = async (page, topics) => { for (const t of topics) await option(page, t).click(); };
const topicOf = title => recent().find(s => s.title === title)?.topic;
const countBy = (list, pred) => list.filter(pred).length;
const PERSONAL = interests => ({ nexusFeedMode: JSON.stringify("personal"), nexusInterests: JSON.stringify(interests) });
const store = page => page.evaluate(() => window.Nexus.state.personalStories.map(s => ({ title: s.title, topic: s.topic })));
const dupes = urls => { const c = {}; for (const u of urls) c[u] = (c[u] || 0) + 1; return Object.entries(c).filter(([, n]) => n > 1).map(([u]) => u); };
const urlsOf = names => names.map(n => FEED[n].url);
const feedsOf = topic => FEEDS.filter(f => f.topic === topic).map(f => f.name);

/* ---- harness ---- */
let passed = 0, failed = 0;
async function check(name, fn) {
    DATA = baseWorld(); reqs = []; HOLD = null;
    const t0 = Date.now();
    try { await fn(); passed++; console.log(`  ✓ ${name} (${((Date.now() - t0) / 1000).toFixed(1)}s)`); }
    catch (e) { failed++; console.log(`  ✗ ${name}\n      ${String(e.message).split("\n").join("\n      ")}`); }
}
const ok = (c, w) => { if (!c) throw new Error(w); };
const eq = (a, b, w) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error(`${w}\n  got:    ${x.slice(0, 500)}\n  wanted: ${y.slice(0, 500)}`); };
const until = async (fn, what) => { const t0 = Date.now(); for (;;) { if (await fn()) return; if (Date.now() - t0 > 5000) throw new Error("timed out: " + what); await new Promise(r => setTimeout(r, 50)); } };

(async () => {
    console.log("\nNEXUS Global / Personal | real Chromium, SIMULATED feeds | site:", SITE, "\n");
    const browser = await chromium.launch();
    const { server, url: base } = await startServer(SITE);

    /* ================= GLOBAL: no categories ================= */
    await check("GLOBAL (the first visit): one general feed, 50 newest, no topic chips, no CATEGORIES section; the sidebar keeps exactly Home, Explore, Trending, Bookmarks, Games", async () => {
        const { page, ctx, log } = await open(browser, base);
        eq(await pressed(page), ["global"], "pressed mode");
        eq(await titles(page), globalTitles(), "Global feed");
        eq(await page.locator(".categories, #topic-filter, .topic-chip").count(), 0, "chips / categories");
        ok(!(await page.textContent("aside, .sidebar, nav").then(t => /categories/i.test(t)).catch(() => false)), "the word CATEGORIES in the sidebar");
        const links = await page.$$eval("nav .nav-link", a => a.map(x => x.textContent.replace(/[^A-Za-z]/g, "")));
        eq(links, ["Home", "Explore", "Trending", "Bookmarks", "Games"], "sidebar links");
        ok(!(await panelOpen(page)) && !(await page.locator("#edit-interests").isVisible()) && !(await page.locator("#personal-summary").isVisible()), "no interest screen / summary / Edit button");
        eq(await page.textContent("#feed-title"), "Latest Stories", "Global heading");
        ok(recent().some(s => !s.topic) && (await titles(page)).some(t => t.startsWith("General")), "general-news stories are in Global");
        eq(await page.locator(".topic-tag").count(), 0, "no topic tags in Global");
        eq([await ls(page, "nexusFeedMode"), await ls(page, "nexusInterests")], [null, null], "nothing saved until the person chooses");
        eq(log.errors, [], "page errors");
        await ctx.close();
    });

    /* ================= interest screen ================= */
    await check("PERSONAL, first time: the interest screen replaces the feed, shows the 10 topics, and nothing can be saved until one is picked", async () => {
        const { page, ctx } = await open(browser, base);
        await modeBtn(page, "personal").click();
        ok(await panelOpen(page) && !(await feedVisible(page)), "interest screen instead of the feed");
        eq(await page.$$eval(".interest-option", o => o.map(x => x.dataset.topic)), TOPICS, "the 10 topics, in order");
        ok(await page.locator(".interest-save").isDisabled(), "Save disabled with nothing picked");
        eq(await page.locator(".interest-count").textContent(), "Pick at least one topic", "count text");
        ok(!(await page.locator("#personal-summary").isVisible()), "no Following row while choosing");
        eq(await ls(page, "nexusInterests"), null, "interests not saved yet");
        await ctx.close();
    });

    await check("interests: pick and un-pick several; Save builds the Personal feed at once and saves mode + interests", async () => {
        const { page, ctx } = await open(browser, base);
        await modeBtn(page, "personal").click();
        await choose(page, ["Sports", "Health", "Gaming"]);
        eq(await page.locator(".interest-count").textContent(), "3 selected", "count");
        await option(page, "Gaming").click();
        eq(await page.$$eval(".interest-option.selected", o => o.map(x => x.dataset.topic)), ["Sports", "Health"], "selected");
        await page.locator(".interest-save").click();
        ok(!(await panelOpen(page)) && (await feedVisible(page)), "feed back, screen closed");
        await until(async () => JSON.stringify(await titles(page)) === JSON.stringify(expectedPersonal(["Sports", "Health"]).titles), "Personal feed after Save");
        eq(await ls(page, "nexusInterests"), ["Sports", "Health"], "saved interests (standard topic order)");
        eq(await ls(page, "nexusFeedMode"), "personal", "saved mode");
        ok(await page.locator("#edit-interests").isVisible(), "Edit interests visible");
        await ctx.close();
    });

    await check("first-time Cancel ('Use Global instead') and Escape return to GLOBAL with its feed; nothing is saved but the mode", async () => {
        const { page, ctx } = await open(browser, base);
        await modeBtn(page, "personal").click();
        await page.locator(".interest-cancel").click();
        eq(await pressed(page), ["global"], "mode");
        eq(await titles(page), globalTitles(), "Global feed");
        eq([await ls(page, "nexusFeedMode"), await ls(page, "nexusInterests")], ["global", null], "saved");
        await modeBtn(page, "personal").click();
        await page.keyboard.press("Escape");
        eq(await pressed(page), ["global"], "Escape also returns to Global");
        await ctx.close();
    });

    await check("edit interests any time: the button opens the screen with the current picks; Cancel changes nothing; Save changes the feed; an empty selection cannot be saved", async () => {
        const { page, ctx } = await open(browser, base, { storage: PERSONAL(["Sports", "Health"]) });
        await page.click("#edit-interests");
        ok(await panelOpen(page) && !(await feedVisible(page)), "screen open");
        eq(await page.$$eval(".interest-option.selected", o => o.map(x => x.dataset.topic)), ["Sports", "Health"], "current picks");
        eq(await page.locator("h3#interest-title").textContent(), "Edit your interests", "heading");
        await choose(page, ["Gaming"]);
        await page.locator(".interest-cancel").click();
        eq(await ls(page, "nexusInterests"), ["Sports", "Health"], "Cancel keeps the interests");
        eq(await titles(page), expectedPersonal(["Sports", "Health"]).titles, "Cancel keeps the feed");
        await page.click("#edit-interests");
        await option(page, "Sports").click(); await option(page, "Health").click(); await option(page, "Gaming").click(); await option(page, "Startups").click();
        await page.locator(".interest-save").click();
        await until(async () => JSON.stringify(await titles(page)) === JSON.stringify(expectedPersonal(["Gaming", "Startups"]).titles), "feed follows the new interests");
        eq(await ls(page, "nexusInterests"), ["Gaming", "Startups"], "saved");
        await page.click("#edit-interests");
        await option(page, "Gaming").click(); await option(page, "Startups").click();
        ok(await page.locator(".interest-save").isDisabled(), "cannot save an empty selection");
        await ctx.close();
    });

    /* ================= PERSONAL: its own collection ================= */
    await check("PERSONAL is independent of Global's 50: Health (2.5 h+) and Gaming (3.3 h+) stories are shown although none of them is among Global's 50", async () => {
        const { page, ctx, log } = await open(browser, base, { storage: PERSONAL(["Health", "Gaming"]) });
        const got = await titles(page);
        const g = globalTitles();
        ok(g.every(t => topicOf(t) !== "Health" && topicOf(t) !== "Gaming"), "setup: Global's 50 hold no Health / Gaming story");
        eq(got, expectedPersonal(["Health", "Gaming"]).titles, "the Personal feed");
        ok(got.length > 0 && got.every(t => !g.includes(t)), "none of the Personal stories is in Global's 50");
        await modeBtn(page, "global").click();
        eq(await titles(page), g, "Global is unchanged and shows none of them");
        eq(log.errors, [], "page errors");
        await ctx.close();
    });

    await check("only the chosen interests: no general news, no other topics, no discovery filler, no too-old story", async () => {
        const { page, ctx } = await open(browser, base, { storage: PERSONAL(["Sports", "Health", "Gaming"]) });
        const got = await titles(page);
        ok(got.length > 0 && got.every(t => ["Sports", "Health", "Gaming"].includes(topicOf(t))), "all in the chosen topics");
        ok(!got.some(t => /^(General|Tech|Biz|Space|Politics|Movie|Startup|OldStartup|OldCulture)/.test(t)), "no unrelated story");
        const ages = got.map(t => recent().find(s => s.title === t).ageMin);
        ok(ages.every((a, i) => i === 0 || ages[i - 1] <= a), "newest first");
        eq(new Set(got).size, got.length, "no duplicates");
        await ctx.close();
    });

    await check("its own limits: the store keeps the 40 newest per interest (Sports 40 of 120, Health 30, Gaming 40), the feed shows 60 with a fair share of 20 each, newest first", async () => {
        const { page, ctx } = await open(browser, base, { storage: PERSONAL(["Sports", "Health", "Gaming"]) });
        const s = await store(page);
        eq(["Sports", "Health", "Gaming"].map(t => countBy(s, x => x.topic === t)), [40, 30, 40], "store per interest");
        const got = await titles(page);
        eq(got.length, DISPLAY, "display limit");
        eq(["Sports", "Health", "Gaming"].map(t => countBy(got, x => topicOf(x) === t)), [20, 20, 20], "fair share");
        eq(got, expectedPersonal(["Sports", "Health", "Gaming"]).titles, "the list");
        await ctx.close();
    });

    await check("one interest with a lot of news (Sports, 120 recent): the feed shows its 40 newest, not the whole topic", async () => {
        const { page, ctx } = await open(browser, base, { storage: PERSONAL(["Sports"]) });
        const got = await titles(page);
        eq(got.length, PER_INTEREST, "count");
        eq(got, recent().filter(s => s.topic === "Sports").slice(0, PER_INTEREST).map(s => s.title), "the 40 newest Sports stories");
        await ctx.close();
    });

    await check("quiet interests: fewer stories, never filler (Startups: 3 recent + 10 too old -> exactly 3); nothing recent (Culture & Society) -> a clean empty state", async () => {
        let t = await open(browser, base, { storage: PERSONAL(["Startups"]) });
        eq(await titles(t.page), expectedPersonal(["Startups"]).titles, "Startups list");
        eq((await titles(t.page)).length, 3, "three stories only");
        await t.ctx.close();
        t = await open(browser, base, { storage: PERSONAL(["Culture & Society"]) });
        eq(await t.page.locator("#news-feed .news-card").count(), 0, "cards");
        eq(await t.page.locator("#news-feed .empty-state").count(), 1, "empty-state box");
        ok((await feedText(t.page)).includes("No recent stories in your interests right now"), "message: " + (await feedText(t.page)).trim());
        await t.ctx.close();
    });

    await check("the 7-day rule: a Health story 6.9 days old is shown, one 7.1 days old is not (feed and store)", async () => {
        DATA["NPR Health"].push({ title: "Health edge in", link: link("NPR Health", "edge-in"), ageMin: 6.9 * 1440 });
        DATA["NPR Health"].push({ title: "Health edge out", link: link("NPR Health", "edge-out"), ageMin: 7.1 * 1440 });
        const { page, ctx } = await open(browser, base, { storage: PERSONAL(["Health"]) });
        const got = await titles(page);
        ok(got.includes("Health edge in") && !got.includes("Health edge out"), "feed");
        ok(!(await store(page)).some(s => s.title === "Health edge out"), "store");
        await ctx.close();
    });

    await check("Personal shows no stories from a feed it did not ask for: the Personal collection never contains general news or non-interest topics (even with all 10 interests)", async () => {
        const { page, ctx } = await open(browser, base, { storage: PERSONAL(TOPICS) });
        const s = await store(page);
        ok(s.length > 0 && s.every(x => TOPICS.includes(x.topic)), "every stored story has an interest topic");
        ok(!s.some(x => x.title.startsWith("General")), "no general news (NDTV)");
        await ctx.close();
    });

    /* ================= requests ================= */
    await check("PERSONAL first: with Personal saved, the first requests are the interest feeds (all Gaming feeds first, including the newer publishers); the other feeds follow", async () => {
        const { page, ctx } = await open(browser, base, { storage: PERSONAL(["Gaming"]) });
        eq(new Set(reqs.slice(0, feedsOf("Gaming").length)), new Set(urlsOf(feedsOf("Gaming"))), "first requests are the Gaming feeds");
        ok(reqs.length > 3, "Global's feeds are requested too");
        await ctx.close();
    });

    await check("no duplicate network requests: each feed URL is requested once per refresh cycle, in Personal and in Global, and again once per cycle after a refresh", async () => {
        for (const storage of [PERSONAL(["Sports", "Gaming"]), undefined]) {
            reqs = [];
            const { page, ctx } = await open(browser, base, storage ? { storage } : {});
            eq(dupes(reqs), [], "duplicated URLs on load");
            const n = reqs.length;
            ok(n >= 40, "a full cycle was requested: " + n);
            await refresh(page);
            eq(dupes(reqs.slice(n)), [], "duplicated URLs in the second cycle");
            ok(reqs.length > n, "the second cycle ran");
            await ctx.close();
        }
    });

    await check("switching modes costs no requests; a first Save of interests (from Global's loaded pool) costs none either, and still builds the full Personal feed", async () => {
        const { page, ctx } = await open(browser, base);
        const n = reqs.length;
        await modeBtn(page, "personal").click();
        await choose(page, ["Health", "Gaming"]);
        await page.locator(".interest-save").click();
        await until(async () => JSON.stringify(await titles(page)) === JSON.stringify(expectedPersonal(["Health", "Gaming"]).titles), "Personal feed after Save");
        for (const m of ["global", "personal", "global", "personal"]) await modeBtn(page, m).click();
        await page.waitForTimeout(300);
        eq(reqs.length, n, "new requests");
        await ctx.close();
    });

    await check("Personal collects without Global: fetchInterestNews(['Gaming']) with no share requests only the Gaming feeds (every one, including the newer publishers)", async () => {
        const { page, ctx } = await open(browser, base, { storage: { nexusFeedMode: '"global"' } });
        reqs = [];
        const n = await page.evaluate(async () => (await window.Nexus.newsSources.fetchInterestNews(["Gaming"])).length);
        eq(new Set(reqs), new Set(urlsOf(feedsOf("Gaming"))), "requested feeds");
        eq(n, 40 + 2 * 4, "stories returned");
        await ctx.close();
    });

    await check("Personal appears while Global's other feeds are still loading (they are held back; the page is still 'loading')", async () => {
        const interest = new Set(feedsOf("Gaming"));
        let release; const gate = new Promise(r => release = r);
        HOLD = { names: new Set(FEEDS.filter(f => !interest.has(f.name)).map(f => f.name)), release: gate };
        const { page, ctx } = await open(browser, base, { storage: PERSONAL(["Gaming"]), settleToo: false });
        await page.waitForFunction(() => document.querySelectorAll("#news-feed .news-card").length > 0, null, { timeout: 15000 });
        ok(await page.evaluate(() => window.Nexus.state.isLoading), "the page is still loading Global's feeds");
        eq((await titles(page)).length, 40, "Personal cards on screen");
        release();
        await settle(page);
        eq(await titles(page), expectedPersonal(["Gaming"]).titles, "same feed after everything arrived");
        await ctx.close();
    });

    /* ================= refresh ================= */
    await check("the 5-minute refresh works in PERSONAL and in GLOBAL: new stories arrive, mode / interests / limits hold, one request per feed", async () => {
        const { page, ctx } = await open(browser, base, { storage: PERSONAL(["Health", "Gaming"]) });
        eq(await page.evaluate(() => window.__intervals.filter(i => i.delay === 300000).length), 1, "one 5-minute timer");
        DATA["NPR Health"].unshift({ title: "HealthNew", link: link("NPR Health", "HealthNew"), ageMin: 0.5 });
        DATA["ESPN"].unshift({ title: "SportsNewer", link: link("ESPN", "SportsNewer"), ageMin: 0.2 });
        reqs = [];
        await page.evaluate(() => window.__intervals.find(i => i.delay === 300000).fn());
        await until(async () => (await titles(page)).includes("HealthNew"), "refresh in Personal");
        await settle(page);
        eq(await titles(page), expectedPersonal(["Health", "Gaming"]).titles, "Personal feed after the timer");
        ok(!(await titles(page)).includes("SportsNewer"), "a Sports story does not enter Personal");
        eq(dupes(reqs), [], "duplicate requests");
        eq(await pressed(page), ["personal"], "mode kept");
        await modeBtn(page, "global").click();
        eq((await titles(page))[0], "SportsNewer", "Global also got the new story from the same refresh");
        await page.evaluate(() => window.__intervals.find(i => i.delay === 300000).fn());
        await settle(page);
        eq(await titles(page), globalTitles(), "Global feed after the timer");
        eq(await pressed(page), ["global"], "mode kept");
        await ctx.close();
    });

    await check("a refresh while the interest screen is open does not close it or lose the picks", async () => {
        const { page, ctx } = await open(browser, base);
        await modeBtn(page, "personal").click();
        await choose(page, ["Sports"]);
        await page.evaluate(() => window.__intervals.find(i => i.delay === 300000).fn());
        await refresh(page);
        ok(await panelOpen(page), "screen still open");
        eq(await page.$$eval(".interest-option.selected", o => o.map(x => x.dataset.topic)), ["Sports"], "picks kept");
        await ctx.close();
    });

    /* ================= persistence ================= */
    await check("mode and interests are remembered after a reload, in a new tab, and while in Global (no interest screen again)", async () => {
        const { page, ctx } = await open(browser, base);
        await modeBtn(page, "personal").click();
        await choose(page, ["Gaming", "Startups"]);
        await page.locator(".interest-save").click();
        const want = expectedPersonal(["Gaming", "Startups"]).titles;
        await page.reload(); await settle(page);
        eq(await pressed(page), ["personal"], "mode after reload");
        eq(await titles(page), want, "feed after reload");
        eq(await page.$$eval(".interest-pill", p => p.map(x => x.textContent.trim())).then(a => a.map(t => t.replace(/^\P{L}+/u, ""))), ["Gaming", "Startups"], "Following pills");
        const page2 = await ctx.newPage();
        await page2.route("**/*", r => r.fallback());
        await page2.goto(base + "/index.html"); await settle(page2);
        eq(await titles(page2), want, "feed in a new tab");
        await page2.close();
        await modeBtn(page, "global").click();
        await page.reload(); await settle(page);
        eq(await pressed(page), ["global"], "Global remembered");
        eq(await ls(page, "nexusInterests"), ["Gaming", "Startups"], "interests kept while in Global");
        await modeBtn(page, "personal").click();
        ok(!(await panelOpen(page)), "no interest screen again");
        eq(await titles(page), want, "back in Personal");
        await ctx.close();
    });

    await check("damaged saved data is harmless: unknown mode -> Global; unknown topics dropped; unreadable data ignored; Personal without interests -> the screen again", async () => {
        let t = await open(browser, base, { storage: { nexusFeedMode: '"banana"', nexusInterests: '["Nonsense","Sports",42]' } });
        eq(await pressed(t.page), ["global"], "mode");
        eq(await titles(t.page), globalTitles(), "feed");
        await t.ctx.close();
        t = await open(browser, base, { storage: PERSONAL(["Nonsense", "Health"]) });
        eq(await titles(t.page), expectedPersonal(["Health"]).titles, "unknown topic dropped");
        await t.ctx.close();
        t = await open(browser, base, { storage: { nexusFeedMode: "{not json", nexusInterests: '"oops"' } });
        eq(await pressed(t.page), ["global"], "unreadable data");
        eq(t.log.errors, [], "no page errors");
        await t.ctx.close();
        t = await open(browser, base, { storage: { nexusFeedMode: '"personal"' } });
        ok(await panelOpen(t.page) && !(await feedVisible(t.page)), "interest screen shown");
        await t.ctx.close();
    });

    /* ================= interface ================= */
    await check("Personal looks like its own feed: heading 'Your Feed', Following row with the interests, a story count, a topic tag on every card (none in Global)", async () => {
        const { page, ctx } = await open(browser, base, { storage: PERSONAL(["Health", "Gaming"]) });
        eq(await page.textContent("#feed-title"), "Your Feed", "heading");
        ok(await page.locator("#personal-summary").isVisible(), "Following row");
        eq(await page.$$eval(".interest-pill", p => p.length), 2, "pills");
        const n = (await titles(page)).length;
        eq((await page.textContent(".personal-count")).trim(), `${n} recent stories from your interests`, "count text");
        eq(await page.locator("#news-feed .news-card .topic-tag").count(), n, "a topic tag on every card");
        const tags = await page.$$eval(".topic-tag", t => [...new Set(t.map(x => x.textContent.replace(/^\P{L}+/u, "").trim()))].sort());
        eq(tags, ["Gaming", "Health"], "tags");
        eq(await page.locator(".topic-chip").count(), 0, "no chips in Personal either");
        await modeBtn(page, "global").click();
        eq(await page.locator(".topic-tag").count(), 0, "no tags in Global");
        ok(!(await page.locator("#personal-summary").isVisible()), "Following row hidden in Global");
        eq(await page.textContent("#feed-title"), "Latest Stories", "Global heading back");
        await ctx.close();
    });

    await check("search follows the mode: Personal searches Personal's own stories only; Global searches Global's (up to the 50 newest matches); clearing returns to the mode's feed", async () => {
        const { page, ctx } = await open(browser, base, { storage: PERSONAL(["Health"]) });
        const box = page.locator(".search-box input");
        await box.fill("HealthA 1");
        ok((await titles(page)).length > 0 && (await titles(page)).every(t => /healtha 1/i.test(t)), "Personal finds Health stories");
        await box.fill("Sky");
        ok((await feedText(page)).includes("No stories found."), "Personal does not find a Sports story");
        await box.fill("");
        eq(await titles(page), expectedPersonal(["Health"]).titles, "clearing -> Personal feed");
        await modeBtn(page, "global").click();
        await box.fill("Sky");
        eq((await titles(page)).length, 40, "Global finds the Sky Sports stories");
        await box.fill("story");
        await box.fill("ESPN");
        eq((await titles(page)).length, 40, "Global: ESPN stories");
        await box.fill("");
        eq(await titles(page), globalTitles(), "clearing -> Global feed");
        await ctx.close();
    });

    await check("Trending and Explore follow the mode: Explore = the mode's feed, Trending ranks that same list; Home returns", async () => {
        const { page, ctx } = await open(browser, base, { storage: PERSONAL(["Health", "Gaming"]) });
        const want = expectedPersonal(["Health", "Gaming"]).titles;
        await nav(page, "Explore");
        eq(await titles(page), want, "Explore in Personal");
        await nav(page, "Trending");
        eq((await titles(page)).sort(), [...want].sort(), "Trending in Personal ranks the same stories");
        await modeBtn(page, "global").click();
        eq((await titles(page)).sort(), [...globalTitles()].sort(), "Trending in Global");
        await nav(page, "Home");
        eq(await titles(page), globalTitles(), "Home in Global");
        await ctx.close();
    });

    await check("Games: the mode bar, the Following row and the interest screen are hidden; coming back restores them", async () => {
        const { page, ctx } = await open(browser, base);
        await modeBtn(page, "personal").click();
        await nav(page, "Games");
        ok(!(await page.locator("#mode-bar").isVisible()) && !(await panelOpen(page)), "hidden in Games");
        await nav(page, "Home");
        ok(await panelOpen(page) && await page.locator("#mode-bar").isVisible(), "screen and bar are back");
        await choose(page, ["Health"]);
        await page.locator(".interest-save").click();
        await nav(page, "Games");
        ok(!(await page.locator("#personal-summary").isVisible()), "Following row hidden in Games");
        await nav(page, "Home");
        eq(await pressed(page), ["personal"], "mode kept");
        await until(async () => JSON.stringify(await titles(page)) === JSON.stringify(expectedPersonal(["Health"]).titles), "feed after Games");
        await ctx.close();
    });

    /* ================= bookmarks, likes, comments ================= */
    await check("likes, saves and comments work on Personal stories (also ones outside Global's 50) and are the same in Global where the story exists; Bookmarks does not depend on the mode", async () => {
        const { page, ctx } = await open(browser, base, { storage: PERSONAL(["Health", "Gaming"]) });
        const c = t => cardOf(page, t);
        const target = "HealthA 2";                                       // a Personal-only story
        await c(target).locator(".like-btn").click();
        await c(target).locator(".bookmark-btn").click();
        await c(target).locator(".comment-toggle").click();
        await c(target).locator(".comment-form input").fill("personal comment");
        await c(target).locator(".comment-form button").click();
        ok(/Liked/.test(await c(target).locator(".like-btn").textContent()) && /Comments \(1\)/.test(await c(target).locator(".comment-toggle").textContent()), "like and comment in Personal");
        await refresh(page);
        ok(/Liked/.test(await c(target).locator(".like-btn").textContent()) && /Saved/.test(await c(target).locator(".bookmark-btn").textContent()), "they survive a refresh");
        await nav(page, "Bookmarks");
        eq(await titles(page), [target], "Bookmarks in Personal mode");
        await modeBtn(page, "global").click();
        eq(await titles(page), [target], "Bookmarks in Global mode (same)");
        eq(await page.locator(".topic-chip").count(), 0, "no chips in Bookmarks");
        await ctx.close();
    });

    await check("a story saved from Personal stays in Bookmarks (with its like and comment) after the feeds forget it AND the page is reloaded, then can be unsaved", async () => {
        const { page, ctx } = await open(browser, base, { storage: PERSONAL(["Gaming"]) });
        const target = "Game 3";
        const href = await cardOf(page, target).locator(".news-actions a").first().getAttribute("href");
        await cardOf(page, target).locator(".like-btn").click();
        await cardOf(page, target).locator(".bookmark-btn").click();
        await cardOf(page, target).locator(".comment-toggle").click();
        await cardOf(page, target).locator(".comment-form input").fill("kept");
        await cardOf(page, target).locator(".comment-form button").click();
        DATA = {};                                                          // every feed is empty from now on
        await page.reload(); await settle(page);
        eq(await titles(page), [], "Personal feed is empty");
        await nav(page, "Bookmarks");
        eq(await titles(page), [target], "Bookmarks still has it");
        const c = cardOf(page, target);
        eq(await c.locator(".news-actions a").first().getAttribute("href"), href, "original link kept");
        ok(/Liked/.test(await c.locator(".like-btn").textContent()) && /Comments \(1\)/.test(await c.locator(".comment-toggle").textContent()), "like and comment kept");
        await c.locator(".bookmark-btn").click();
        eq(await page.locator("#news-feed .news-card").count(), 0, "unsaved");
        eq(await ls(page, "nexusSavedStories"), {}, "copy removed");
        await ctx.close();
    });

    /* ================= layout ================= */
    await check("desktop (1400 px): the mode bar, Following row and interest screen sit inside the column; nothing scrolls sideways", async () => {
        const { page, ctx } = await open(browser, base);
        await modeBtn(page, "personal").click();
        const m = await page.evaluate(() => {
            const col = document.querySelector(".feed").getBoundingClientRect();
            const box = el => document.querySelector(el).getBoundingClientRect();
            const inside = r => r.left >= col.left - 1 && r.right <= col.right + 1;
            return { bar: inside(box("#mode-bar")), panel: inside(box("#interest-panel")), grid: inside(box(".interest-grid")),
                     cols: new Set([...document.querySelectorAll(".interest-option")].map(o => Math.round(o.getBoundingClientRect().left))).size,
                     overflow: document.documentElement.scrollWidth > window.innerWidth };
        });
        ok(m.bar && m.panel && m.grid, "inside the column " + JSON.stringify(m));
        ok(m.cols >= 3 && !m.overflow, "columns / overflow " + JSON.stringify(m));
        if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, "modes-interests-desktop.png") });
        await choose(page, ["Health", "Gaming", "Sports"]); await page.locator(".interest-save").click();
        await until(async () => (await titles(page)).length === DISPLAY, "feed");
        const s = await page.evaluate(() => { const r = document.querySelector("#personal-summary").getBoundingClientRect(), c = document.querySelector(".feed").getBoundingClientRect(); return r.left >= c.left - 1 && r.right <= c.right + 1 && document.documentElement.scrollWidth <= window.innerWidth; });
        ok(s, "Following row inside the column");
        if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, "modes-personal-desktop.png") });
        await ctx.close();
    });

    await check("phone (390 px): switch and interest screen fit (2 columns), Following row wraps inside the screen, everything works by tap, no sideways scrolling", async () => {
        const { page, ctx } = await open(browser, base, { viewport: { width: 390, height: 844 }, touch: true });
        await modeBtn(page, "personal").tap();
        const m = await page.evaluate(() => {
            const w = window.innerWidth, r = s => document.querySelector(s).getBoundingClientRect();
            const lefts = new Set([...document.querySelectorAll(".interest-option")].map(o => Math.round(o.getBoundingClientRect().left)));
            return { switchFits: r(".mode-switch").left >= 0 && r(".mode-switch").right <= w, panelFits: r("#interest-panel").right <= w, cols: lefts.size,
                     buttonsFit: r(".interest-actions").right <= w, overflow: document.documentElement.scrollWidth > w };
        });
        ok(m.switchFits && m.panelFits && m.buttonsFit && !m.overflow, "fit " + JSON.stringify(m));
        eq(m.cols, 2, "two columns on a phone");
        await option(page, "Health").tap(); await option(page, "Gaming").tap(); await option(page, "Sports").tap();
        if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, "modes-interests-mobile.png") });
        await page.locator(".interest-save").tap();
        await until(async () => (await titles(page)).length === DISPLAY, "feed after tapping Save");
        const f = await page.evaluate(() => { const r = document.querySelector("#personal-summary").getBoundingClientRect(); return { fits: r.left >= 0 && r.right <= window.innerWidth, overflow: document.documentElement.scrollWidth > window.innerWidth }; });
        ok(f.fits && !f.overflow, "Following row " + JSON.stringify(f));
        if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, "modes-personal-mobile.png") });
        await page.locator("#edit-interests").tap();
        ok(await panelOpen(page), "Edit interests by tap");
        await page.locator(".interest-cancel").tap();
        await modeBtn(page, "global").tap();
        eq(await titles(page), globalTitles(), "Global by tap");
        ok(!(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)), "page scrolls sideways");
        await ctx.close();
    });

    server.close(); await browser.close();
    console.log(`\n${passed} passed, ${failed} FAILED\n`);
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
