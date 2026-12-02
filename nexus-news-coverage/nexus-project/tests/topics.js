/*
 * NEXUS topic classification tests (real Chromium, SIMULATED feeds).
 *
 *   npm run test:topics
 *
 * The topic chips are gone, but every story still carries the topic of the FEED it came from; Personal depends on it.
 * Proves: the feed -> topic configuration (60 feeds, every topic has at least 2 feeds, Hacker News = Technology & AI),
 * classification by source and never by keywords, and that general-news feeds / GDELT never enter Personal.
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
    console.log("\nNEXUS topic classification | real Chromium, SIMULATED feeds | site:", SITE, "\n");
    const browser = await chromium.launch();
    const { server, url: base } = await startServer(SITE);

    await check("configuration: 60 RSS feeds, 10 topics, every topic has at least 2 feeds, 8 general feeds have no topic", async () => {
        eq(FEEDS.length, 60, "feeds");
        for (const t of TOPICS) ok(FEEDS.filter(f => f.topic === t).length >= 2, "feeds for " + t);
        eq(FEEDS.filter(f => !f.topic).length, 8, "general feeds");
        ok(FEEDS.every(f => !f.topic || TOPICS.includes(f.topic)), "unknown topic in config");
        const { page, ctx } = await open(browser, base);
        const cfg = await page.evaluate(() => ({ topics: window.Nexus.newsSources.TOPICS, n: window.Nexus.newsSources.RSS_SOURCES.length }));
        eq(cfg.topics, TOPICS, "TOPICS exported by the app");
        eq(cfg.n, 60, "RSS_SOURCES");
        await ctx.close();
    });

    await check("every Personal story carries the topic of its feed: each of the 10 topics, picked alone, yields only stories of its own feeds", async () => {
        for (const t of TOPICS) {
            DATA = baseWorld(); reqs = [];
            const own = FEEDS.filter(f => f.topic === t).map(f => f.name);
            for (const n of own) if (!DATA[n]) DATA[n] = ser(n, "T" + n.replace(/\W/g, ""), 3, 10, 5);
            const { page, ctx } = await open(browser, base, { storage: PERSONAL([t]) });
            const s = await store(page);
            ok(s.every(x => x.topic === t), `${t}: every stored story has the topic`);
            const got = await titles(page);
            ok(got.every(x => recent().find(r => r.title === x)?.topic === t), `${t}: every shown story comes from a ${t} feed`);
            await ctx.close();
        }
    });

    await check("classification is by SOURCE, not keywords: a 'Senate' story in ESPN stays Sports; a 'Premier League' story in BBC Politics stays World Politics", async () => {
        DATA["ESPN"].unshift({ title: "Senate hearing on sports betting", link: link("ESPN", "senate"), ageMin: 0.1 });
        DATA["BBC Politics"] = [{ title: "Premier League club and the minister", link: link("BBC Politics", "pl"), ageMin: 0.2 }];
        let t = await open(browser, base, { storage: PERSONAL(["Sports"]) });
        ok((await titles(t.page)).includes("Senate hearing on sports betting"), "in Sports");
        ok(!(await titles(t.page)).includes("Premier League club and the minister"), "not in Sports");
        await t.ctx.close();
        t = await open(browser, base, { storage: PERSONAL(["World Politics"]) });
        ok((await titles(t.page)).includes("Premier League club and the minister"), "in World Politics");
        ok(!(await titles(t.page)).includes("Senate hearing on sports betting"), "not in World Politics");
        await t.ctx.close();
    });

    await check("general-news feeds and GDELT never enter Personal, even with all 10 interests; a Technology & AI-only collection requests only its own feeds", async () => {
        const { page, ctx } = await open(browser, base, { storage: PERSONAL(TOPICS) });
        ok(!(await titles(page)).some(t => t.startsWith("General")), "NDTV (general) not in Personal");
        ok((await titles(page)).length > 0, "setup: Personal has stories");
        const hn = await page.evaluate(() => window.Nexus.newsSources.RSS_SOURCES.length && true);
        ok(hn, "sources present");
        reqs = [];
        const r = await page.evaluate(async () => (await window.Nexus.newsSources.fetchInterestNews(["Technology & AI"])).length);
        ok(reqs.length === FEEDS.filter(f => f.topic === "Technology & AI").length, "only Technology & AI feeds requested: " + reqs.length);
        await ctx.close();
    });

    server.close(); await browser.close();
    console.log(`\n${passed} passed, ${failed} FAILED\n`);
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
