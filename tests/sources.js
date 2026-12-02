/*
 * NEXUS news-source expansion tests (separate from the 31 baseline checks).
 *
 *   npm run test:sources
 *
 * What this proves, with the network mocked:
 *   - the 5 original feeds are unchanged; the 10 international feeds and 29 topic feeds are configured correctly
 *   - every new feed is requested through the proxy and parsed (title, original link, source name, date)
 *   - articles from every new feed actually appear as cards in the page (found with the search box)
 *   - merging, newest-first sorting and duplicate removal work across all 60 feeds
 *   - one broken feed never breaks the others (abort, HTTP 500, HTML page, empty body, malformed XML, hang)
 *   - cards from the new feeds fit on desktop and phone screens, and can be liked / saved
 *
 * What it can NOT prove: that each publisher's real feed is reachable through the free allorigins proxy
 * from your visitors' browsers at this moment. The fixtures are synthetic test data that copy the structure
 * (RSS 2.0, date formats, link styles, extra tags) of each feed as it looked when it was checked.
 */
const path = require("path");
const { chromium } = require("playwright");
const { startServer } = require("./server");

const ROOT = path.resolve(process.env.NEXUS_ROOT || path.join(__dirname, "..", "site"));
const T_NOW = Date.parse("2026-11-30T04:00:00Z");

/* ---------------------------------------------------------------- the feeds under test */

const ORIGINAL = [
    ["BBC News", "https://feeds.bbci.co.uk/news/world/rss.xml"],
    ["The Guardian", "https://www.theguardian.com/world/rss"],
    ["Al Jazeera", "https://www.aljazeera.com/xml/rss/all.xml"],
    ["Times of India", "https://timesofindia.indiatimes.com/rssfeeds/296589292.cms"],
    ["NDTV", "https://feeds.feedburner.com/ndtvnews-top-stories"]
];

// name, url, region, utc offset of its dates (minutes), item count, quirks
const INTL = [
    { name: "Euronews", url: "https://www.euronews.com/rss", region: "Europe", tz: 60, n: 4, quirk: "cdata+atom" },
    { name: "Kyiv Independent", url: "https://kyivindependent.com/news-archive/rss/", region: "Europe", tz: 0, n: 3, quirk: "typographic" },
    { name: "NPR", url: "https://feeds.npr.org/1004/rss.xml", region: "North America", tz: -300, n: 4 },
    { name: "MercoPress", url: "https://en.mercopress.com/rss/", region: "South America", tz: 0, n: 4, quirk: "utm" },
    { name: "Africanews", url: "https://www.africanews.com/feed/rss", region: "Africa", tz: 0, n: 4, quirk: "http" },
    { name: "The Jerusalem Post", url: "https://www.jpost.com/rss/rssfeedsinternational", region: "Middle East", tz: 0, n: 4, quirk: "custom-tags+shared" },
    { name: "Arab News", url: "https://www.arabnews.com/rss", region: "Middle East", tz: 0, n: 4, quirk: "shared" },
    { name: "Dawn", url: "https://www.dawn.com/feeds/home/", region: "Asia", tz: 300, n: 4, quirk: "invalid-items" },
    { name: "RNZ Pacific", url: "https://www.rnz.co.nz/rss/pacific.xml", region: "Oceania", tz: 780, n: 3 },
    { name: "RNZ New Zealand", url: "https://www.rnz.co.nz/rss/national.xml", region: "Oceania", tz: 780, n: 3, quirk: "same-url-as-pacific" }
];

// Topic feeds: name, url, topic, utc offset, count, optional zone label used in the dates ("EST", "GMT"), quirks
const TOPICS = [
    { name: "NPR Technology", url: "https://feeds.npr.org/1019/rss.xml", topic: "Technology and AI", tz: -300, n: 4, quirk: "shared-topic-a" },
    { name: "CBS News Technology", url: "https://www.cbsnews.com/latest/rss/technology", topic: "Technology and AI", tz: -300, n: 4, quirk: "shared-topic-b" },
    { name: "Ars Technica", url: "https://arstechnica.com/feed/", topic: "Technology and AI", tz: 0, n: 4, quirk: "media-ns" },
    { name: "BBC Technology", url: "https://feeds.bbci.co.uk/news/technology/rss.xml", topic: "Technology and AI", tz: 0, n: 4, zone: "GMT" },
    { name: "TechCrunch", url: "https://techcrunch.com/feed/", topic: "Startups", tz: 0, n: 4, quirk: "tc-main" },
    { name: "TechCrunch Startups", url: "https://techcrunch.com/category/startups/feed/", topic: "Startups", tz: 0, n: 3, quirk: "same-url-as-techcrunch" },
    { name: "Crunchbase News", url: "https://news.crunchbase.com/feed/", topic: "Startups", tz: 0, n: 4 },
    { name: "EU-Startups", url: "https://www.eu-startups.com/feed/", topic: "Startups", tz: 0, n: 4 },
    { name: "Sifted", url: "https://sifted.eu/feed/", topic: "Startups", tz: 0, n: 4 },
    { name: "Inc42", url: "https://inc42.com/feed/", topic: "Startups", tz: 0, n: 4 },
    { name: "CBS MoneyWatch", url: "https://www.cbsnews.com/latest/rss/moneywatch", topic: "Business and finance", tz: -300, n: 4 },
    { name: "BBC Business", url: "https://feeds.bbci.co.uk/news/business/rss.xml", topic: "Business and finance", tz: 0, zone: "GMT", n: 4 },
    { name: "The Guardian Business", url: "https://www.theguardian.com/uk/business/rss", topic: "Business and finance", tz: 0, zone: "GMT", n: 4 },
    { name: "NYT Business", url: "https://rss.nytimes.com/services/xml/rss/nyt/Business.xml", topic: "Business and finance", tz: 0, n: 4, zone: "GMT" },
    { name: "ScienceDaily", url: "https://www.sciencedaily.com/rss/all.xml", topic: "Science and space", tz: -300, zone: "EST", n: 4 },
    { name: "Space.com", url: "https://www.space.com/feeds.xml", topic: "Science and space", tz: 0, n: 5, quirk: "media-ns" },
    { name: "NPR Science", url: "https://feeds.npr.org/1007/rss.xml", topic: "Science and space", tz: -300, n: 4 },
    { name: "NASA", url: "https://www.nasa.gov/feed/", topic: "Science and space", tz: 0, n: 4 },
    { name: "Nature", url: "https://www.nature.com/nature.rss", topic: "Science and space", tz: 0, n: 4 },
    { name: "NPR Politics", url: "https://feeds.npr.org/1014/rss.xml", topic: "World politics", tz: -300, n: 4 },
    { name: "BBC Politics", url: "https://feeds.bbci.co.uk/news/politics/rss.xml", topic: "World politics", tz: 0, zone: "GMT", n: 4 },
    { name: "The Guardian Politics", url: "https://www.theguardian.com/politics/rss", topic: "World politics", tz: 0, zone: "GMT", n: 4 },
    { name: "GamesRadar+", url: "https://www.gamesradar.com/feeds.xml", topic: "Gaming", tz: 0, n: 4, quirk: "media-ns" },
    { name: "PC Gamer", url: "https://www.pcgamer.com/feeds.xml", topic: "Gaming", tz: 0, n: 4, quirk: "media-ns" },
    { name: "IGN", url: "https://www.ign.com/rss/v2/articles/feed", topic: "Gaming", tz: 0, n: 4 },
    { name: "Eurogamer", url: "https://www.eurogamer.net/feed", topic: "Gaming", tz: 0, n: 4 },
    { name: "Rock Paper Shotgun", url: "https://www.rockpapershotgun.com/feed", topic: "Gaming", tz: 0, n: 4 },
    { name: "Polygon", url: "https://www.polygon.com/rss/index.xml", topic: "Gaming", tz: 0, n: 4 },
    { name: "NPR Music", url: "https://feeds.npr.org/1008/rss.xml", topic: "Entertainment and music", tz: -300, n: 4 },
    { name: "Variety", url: "https://variety.com/feed/", topic: "Entertainment and music", tz: 0, n: 4, quirk: "typographic" },
    { name: "BBC Entertainment", url: "https://feeds.bbci.co.uk/news/entertainment_and_arts/rss.xml", topic: "Entertainment and music", tz: 0, zone: "GMT", n: 4 },
    { name: "The Guardian Music", url: "https://www.theguardian.com/music/rss", topic: "Entertainment and music", tz: 0, n: 4, zone: "GMT" },
    { name: "NYT Movies", url: "https://rss.nytimes.com/services/xml/rss/nyt/Movies.xml", topic: "Entertainment and music", tz: 0, n: 4, zone: "GMT" },
    { name: "ESPN", url: "https://www.espn.com/espn/rss/news", topic: "Sports", tz: -300, zone: "EST", n: 5, quirk: "same-minute" },
    { name: "Sky Sports", url: "https://www.skysports.com/rss/12040", topic: "Sports", tz: 0, zone: "GMT", n: 4 },
    { name: "BBC Sport", url: "https://feeds.bbci.co.uk/sport/rss.xml", topic: "Sports", tz: 0, zone: "GMT", n: 4 },
    { name: "NPR Health", url: "https://feeds.npr.org/1128/rss.xml", topic: "Health", tz: -300, n: 4 },
    { name: "CBS News Health", url: "https://www.cbsnews.com/latest/rss/healthwatch", topic: "Health", tz: -300, n: 4 },
    { name: "BBC Health", url: "https://feeds.bbci.co.uk/news/health/rss.xml", topic: "Health", tz: 0, zone: "GMT", n: 4 },
    { name: "NYT Health", url: "https://rss.nytimes.com/services/xml/rss/nyt/Health.xml", topic: "Health", tz: 0, n: 4, zone: "GMT" },
    { name: "NPR Culture", url: "https://feeds.npr.org/1039/rss.xml", topic: "Culture and society", tz: -300, n: 4 },
    { name: "The Week Culture & Life", url: "https://theweek.com/uk/feeds/tag/culture-life", topic: "Culture and society", tz: 0, n: 4, quirk: "ampersand-name" },
    { name: "CS Monitor Culture", url: "https://rss.csmonitor.com/feeds/theculture", topic: "Culture and society", tz: -300, zone: "EST", n: 3, quirk: "icid" },
    { name: "NYT Arts", url: "https://rss.nytimes.com/services/xml/rss/nyt/Arts.xml", topic: "Culture and society", tz: 0, n: 4, zone: "GMT" },
    { name: "The Guardian Culture", url: "https://www.theguardian.com/uk/culture/rss", topic: "Culture and society", tz: 0, n: 4, zone: "GMT" }
];
const NEW = INTL.concat(TOPICS);   // everything added, in the same order as RSS_SOURCES

const SHARED_TITLE_A = "Shared wire story: court meets under sanctions";
const SHARED_TITLE_B = "Shared Wire Story: Court meets under sanctions!"; // normalises to the same title
const SAME_URL = "https://www.rnz.co.nz/news/pacific/2900001/same-article";
const SHARED_TOPIC_A = "Shared tech story: chipmaker faces questions in Washington";
const SHARED_TOPIC_B = "Shared Tech Story: chipmaker faces questions in Washington!"; // same headline, different punctuation
const TC_URL = "https://techcrunch.com/2026/11/30/startup-raises-seed-round/";

/* ---------------------------------------------------------------- fixture builders */

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const p2 = n => String(n).padStart(2, "0");
function rfc822(ms, tzMin, zone) {
    const d = new Date(ms + tzMin * 60000);
    const sign = tzMin < 0 ? "-" : "+", a = Math.abs(tzMin);
    return `${DAYS[d.getUTCDay()]}, ${p2(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ` +
        `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())} ` +
        (zone || `${sign}${p2(Math.floor(a / 60))}${p2(a % 60)}`);   // "EST" / "GMT" labels, as ESPN, Sky and BBC send
}
const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

// Each feed gets its own, never-overlapping set of timestamps so the expected order is unambiguous.
function buildFeed(def, idx) {
    const items = [];
    for (let j = 0; j < def.n; j++) {
        let ms = T_NOW - (j * 900 + idx * 53 + 60) * 1000;
        let title = `${def.name} sample story ${j + 1}`;
        let link = `https://${def.name.toLowerCase().replace(/[^a-z]/g, "")}.example.com/2026/11/30/story-${j + 1}`;
        let rawTitle = esc(title);
        if (def.quirk === "cdata+atom" && j === 1) { title = "Euronews sample: markets & rates"; rawTitle = `<![CDATA[${title}]]>`; }
        if (def.quirk === "typographic" && j === 0) { title = "‘I screamed’ — town still in shock after drone strike"; rawTitle = esc(title); }
        if (def.quirk === "utm") link += "?utm_source=feed&utm_medium=rss&utm_content=main&utm_campaign=rss";
        if (def.quirk === "http") link = link.replace("https://", "http://");
        if (def.quirk === "custom-tags+shared" && j === 0) { title = SHARED_TITLE_A; rawTitle = esc(title); }
        if (def.quirk === "shared" && j === 0) { title = SHARED_TITLE_B; rawTitle = esc(title); }
        if (def.quirk === "same-url-as-pacific" && j === 0) link = SAME_URL;
        if (def.name === "RNZ Pacific" && j === 0) link = SAME_URL;
        if (def.quirk === "shared-topic-a" && j === 0) { title = SHARED_TOPIC_A; rawTitle = esc(title); }
        if (def.quirk === "shared-topic-b" && j === 0) { title = SHARED_TOPIC_B; rawTitle = esc(title); }
        if (def.quirk === "tc-main" && j === 0) link = TC_URL;
        if (def.quirk === "same-url-as-techcrunch" && j === 0) link = TC_URL;
        if (def.quirk === "icid") link += "?icid=rss";
        if (def.quirk === "same-minute") ms = T_NOW - (idx * 53 + 60 + Math.floor(j / 2) * 900) * 1000 - 0;   // pairs of items with equal times
        if (def.quirk === "ampersand-name" && j === 0) { title = "Books & ideas: why we still read"; rawTitle = esc(title); }
        items.push({ title, link, ms, rawTitle });
    }
    const xml = items.map(i =>
        `<item><title>${i.rawTitle}</title><link>${esc(i.link)}</link>` +
        `<pubDate>${rfc822(i.ms, def.tz, def.zone)}</pubDate>` +
        (def.quirk === "media-ns" ? `<dc:creator>Staff</dc:creator><media:title>Image title that must not replace the story title</media:title><media:content url="https://img.example.com/a.jpg" medium="image"><media:thumbnail url="https://img.example.com/t.jpg"/></media:content>` : "") +
        (def.quirk === "custom-tags+shared" ? `<channelName>x</channelName><isPremium>false</isPremium><RelatedItemID1 />` : "") +
        (def.name === "Africanews" ? `<author>desk@example.com</author>` : "") +
        `<description>&lt;p&gt;html in description&lt;/p&gt;</description></item>`).join("\n");
    const invalid = def.quirk === "invalid-items"
        ? `<item><title>Item without a link</title></item><item><link>https://dawn.example.com/no-title</link></item>` : "";
    const ns = def.quirk === "cdata+atom" ? ` xmlns:atom="http://www.w3.org/2005/Atom"`
        : def.quirk === "media-ns" ? ` xmlns:media="http://search.yahoo.com/mrss/" xmlns:dc="http://purl.org/dc/elements/1.1/"` : "";
    return {
        items,
        body: `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"${ns}><channel><title>${esc(def.name)}</title>` +
            `<link>https://example.com</link><description>d</description>${xml}${invalid}</channel></rss>`
    };
}

const FEEDS = new Map();       // url -> { name, items, body }
ORIGINAL.forEach(([name, url], i) => {
    const def = { name, n: 2, tz: 0 };
    const f = buildFeed(def, 100 + i);
    FEEDS.set(url, { name, ...f });
});
NEW.forEach((def, i) => FEEDS.set(def.url, { name: def.name, region: def.region, ...buildFeed(def, i) }));

const HN = [{ id: 1, title: "HN sample story one", url: "https://hn.example.com/1", time: Math.floor((T_NOW - 7200e3) / 1000) },
            { id: 2, title: "HN sample story two", url: "https://hn.example.com/2", time: Math.floor((T_NOW - 7500e3) / 1000) }];
const GD = [{ url: "https://gd.example.com/1", title: "GDELT sample one", seendate: "20261130T020000Z", domain: "gd.example.com" },
            { url: "https://gd.example.com/2", title: "GDELT sample two", seendate: "20261130T015500Z", domain: "gd.example.com" }];

/* ---------------------------------------------------------------- page harness */

const BAD = {
    abort: r => r.abort(),
    http500: r => r.fulfill({ status: 500, contentType: "text/plain", body: "Internal error" }),
    html: r => r.fulfill({ status: 200, contentType: "text/html", body: "<html><body><h1>Access denied</h1></body></html>" }),
    empty: r => r.fulfill({ status: 200, contentType: "application/xml", body: "" }),
    malformed: r => r.fulfill({ status: 200, contentType: "application/xml", body: "<rss><channel><item><title>broken</channel>" }),
    hang: () => { /* never answered */ }
};

async function open(browser, base, { fail = {}, viewport, touch = false } = {}) {
    const ctx = await browser.newContext({
        viewport: viewport || { width: 1400, height: 900 }, hasTouch: touch, isMobile: touch,
        deviceScaleFactor: 1, locale: "en-US", timezoneId: "UTC", serviceWorkers: "block"
    });
    const page = await ctx.newPage();
    const log = { requested: [], warns: [], errors: [] };
    page.on("pageerror", e => log.errors.push(e.message));
    page.on("console", m => { if (m.type() === "warning") log.warns.push(m.text()); });
    await page.clock.setFixedTime(T_NOW);

    await ctx.route("**/*", route => {
        const url = route.request().url();
        if (url.startsWith(base)) return route.continue();
        const u = new URL(url);
        if (u.hostname === "fonts.googleapis.com") return route.fulfill({ contentType: "text/css", body: "" });
        if (u.hostname === "hacker-news.firebaseio.com") {
            if (u.pathname.endsWith("topstories.json")) return route.fulfill({ json: HN.map(h => h.id) });
            const id = Number(u.pathname.match(/item\/(\d+)\.json/)?.[1]);
            const h = HN.find(x => x.id === id);
            return route.fulfill({ json: { id, type: "story", by: "someone", score: 1, descendants: 0, ...h } });
        }
        if (u.hostname === "api.gdeltproject.org") return route.fulfill({ json: { articles: GD } });
        if (u.hostname === "api.allorigins.win") {
            const target = u.searchParams.get("url");
            log.requested.push(target);
            const feed = FEEDS.get(target);
            if (!feed) return route.abort();
            if (fail[feed.name]) return BAD[fail[feed.name]](route);
            return route.fulfill({ contentType: "application/xml", body: feed.body });
        }
        return route.abort();
    });

    await page.goto(base + "/index.html");
    await page.waitForSelector("#news-feed .news-card");
    // wait until loading has finished (all sources answered or failed)
    await page.waitForFunction(() => window.Nexus.state.allStories.length > 0 && !window.Nexus.state.isLoading);
    return { ctx, page, log };
}

const stories = page => page.evaluate(() => window.Nexus.state.allStories.map(s => ({ title: s.title, url: s.url, source: s.source, time: s.time, id: s.id })));

/* ---------------------------------------------------------------- expectations (computed from the fixtures) */

function expected(failedNames = []) {
    // same order the app uses: HN, GDELT, then RSS_SOURCES in order; first copy wins; then newest first
    const all = [];
    HN.forEach(h => all.push({ title: h.title, url: h.url, source: "Hacker News", time: h.time }));
    // Existing behaviour (recorded in the baseline, not changed here): the app cannot parse GDELT's compact
    // timestamps, so every GDELT story gets "now" as its time and sorts to the top.
    GD.forEach(g => all.push({ title: g.title, url: g.url, source: g.domain, time: T_NOW / 1000 }));
    for (const [, feed] of FEEDS) {
        if (failedNames.includes(feed.name)) continue;
        feed.items.forEach(i => all.push({ title: i.title, url: i.link, source: feed.name, time: i.ms / 1000 }));
    }
    const seenT = new Set(), seenU = new Set();
    const kept = all.filter(s => {
        const t = s.title.toLowerCase().replace(/[^a-z0-9]/g, "");
        if (seenT.has(t) || seenU.has(s.url)) return false;
        seenT.add(t); seenU.add(s.url); return true;
    });
    return kept.sort((a, b) => b.time - a.time);
}

/* ---------------------------------------------------------------- runner */

const results = [];
async function check(name, fn) {
    const t0 = Date.now();
    try {
        await fn();
        results.push({ name, ok: true });
        console.log(`  ✓ ${name}  (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
    } catch (e) {
        results.push({ name, ok: false, msg: e.message });
        console.log(`  ✗ ${name}\n      ${String(e.message).split("\n").join("\n      ")}`);
    }
}
function eq(actual, wanted, what) {
    const a = JSON.stringify(actual), w = JSON.stringify(wanted);
    if (a !== w) throw new Error(`${what}\n expected: ${w.slice(0, 600)}\n      got: ${a.slice(0, 600)}`);
}
const ok = (cond, what) => { if (!cond) throw new Error(what); };

(async () => {
    const { server, url: base } = await startServer(ROOT);
    const browser = await chromium.launch();
    console.log(`\nNEXUS news-source expansion tests | project: ${ROOT}\n`);

    /* ---- configuration ---- */
    await check("config: 5 original feeds unchanged and first; 10 international + 45 topic feeds added after them", async () => {
        const page = await (await browser.newContext()).newPage();
        await page.route("**/*", r => r.request().url().startsWith(base) ? r.continue() : r.abort());
        await page.goto(base + "/index.html");
        const src = await page.evaluate(() => window.Nexus.newsSources.RSS_SOURCES.map(s => [s.name, s.url]));
        eq(src.slice(0, 5), ORIGINAL, "original feeds changed");
        eq(src.slice(5), NEW.map(n => [n.name, n.url]), "new feeds differ from the plan");
        eq(src.length, 60, "feed count");
        eq(new Set(src.map(s => s[0])).size, 60, "duplicate source names");
        eq(new Set(src.map(s => s[1])).size, 60, "duplicate feed URLs");
        ok(src.every(s => s[1].startsWith("https://")), "a feed is not https");
        const regions = [...new Set(INTL.map(n => n.region))].sort();
        eq(regions, ["Africa", "Asia", "Europe", "Middle East", "North America", "Oceania", "South America"], "regions covered");
    });

    await check("config: all 10 requested topics are covered, each by at least 2 feeds", async () => {
        const topics = {};
        TOPICS.forEach(t => (topics[t.topic] = topics[t.topic] || []).push(t.name));
        eq(Object.keys(topics).sort(), ["Business and finance", "Culture and society", "Entertainment and music", "Gaming",
            "Health", "Science and space", "Sports", "Startups", "Technology and AI", "World politics"], "topics covered");
        for (const [t, names] of Object.entries(topics)) ok(names.length >= 2, `${t} has only ${names.length} feed(s)`);
    });

    /* ---- one full load ---- */
    let base1;
    await check("every new feed is requested through the proxy exactly once, with the exact URL", async () => {
        const app = await open(browser, base);
        base1 = app;
        const want = [...ORIGINAL.map(o => o[1]), ...NEW.map(n => n.url)].sort();
        eq([...app.log.requested].sort(), want, "proxy requests");
        eq(app.log.errors, [], "page errors");
        eq(app.log.warns, [], "console warnings with every feed healthy");
    });

    await check("each new source: story count, titles, ORIGINAL links and source name preserved", async () => {
        const got = await stories(base1.page);
        const want = expected();
        for (const def of NEW) {
            const g = got.filter(s => s.source === def.name).map(s => [s.title, s.url]).sort();
            const w = want.filter(s => s.source === def.name).map(s => [s.title, s.url]).sort();
            eq(g, w, `${def.name} stories`);
            ok(w.length > 0, `${def.name} produced no stories in the expectation`);
        }
        // links are untouched: utm parameters kept, http kept, no rewriting
        ok(got.some(s => s.source === "MercoPress" && s.url.includes("utm_source=feed&utm_medium=rss")), "MercoPress link was altered");
        ok(got.filter(s => s.source === "Africanews").every(s => s.url.startsWith("http://")), "Africanews link was altered");
        // typographic characters, CDATA titles and &amp; survive intact
        ok(got.some(s => s.title === "‘I screamed’ — town still in shock after drone strike"), "typographic title damaged");
        ok(got.some(s => s.title === "Euronews sample: markets & rates"), "CDATA / ampersand title damaged");
        // items without a link or without a title are skipped, not shown
        ok(!got.some(s => s.title === "Item without a link" || s.url === "https://dawn.example.com/no-title"), "invalid RSS item was shown");
    });

    await check("dates: every offset format (+0500, -0500, +1300, GMT) lands on the right moment", async () => {
        const got = await stories(base1.page);
        const want = expected();
        for (const s of want) {
            const g = got.find(x => x.url === s.url);
            ok(g, `missing ${s.url}`);
            eq(g.time, s.time, `time of ${s.source} / ${s.title}`);
        }
    });

    await check("merge + sort: all sources merged, strictly newest first", async () => {
        const got = await stories(base1.page);
        const want = expected();
        eq(got.map(s => s.url), want.map(s => s.url), "merged order");
        for (let i = 1; i < got.length; i++) ok(got[i - 1].time >= got[i].time, `not sorted at ${i}`);
        const bySource = new Set(got.map(s => s.source));
        for (const n of [...ORIGINAL.map(o => o[0]), ...NEW.map(n => n.name), "Hacker News", "gd.example.com"]) ok(bySource.has(n), `source missing: ${n}`);
    });

    await check("duplicates: same headline across sources, and same link across sources, are removed", async () => {
        const got = await stories(base1.page);
        const shared = got.filter(s => /shared wire story/i.test(s.title));
        eq(shared.map(s => s.source), ["The Jerusalem Post"], "shared headline should keep one copy (first source wins)");
        const sameUrl = got.filter(s => s.url === SAME_URL);
        eq(sameUrl.map(s => s.source), ["RNZ Pacific"], "same link should keep one copy");
        const norm = t => t.toLowerCase().replace(/[^a-z0-9]/g, "");
        const sharedTech = got.filter(s => /shared tech story/i.test(s.title));
        eq(sharedTech.map(s => s.source), ["NPR Technology"], "same headline in two tech feeds should keep one copy");
        const tcSame = got.filter(s => s.url === TC_URL);
        eq(tcSame.map(s => s.source), ["TechCrunch"], "a startup story that is in both TechCrunch feeds should show once");
        eq(new Set(got.map(s => norm(s.title))).size, got.length, "duplicate normalised titles remain");
        eq(new Set(got.map(s => s.url)).size, got.length, "duplicate links remain");
        eq(got.length, expected().length, "total story count");
    });

    await check("rendering: Home shows the 50 newest cards, newest first, with source name, link and arrow", async () => {
        const cards = await base1.page.$$eval("#news-feed .news-card", cs => cs.map(c => ({
            source: c.querySelector(".news-meta span").textContent,
            title: c.querySelector("h2").textContent.replace(/\s+/g, " ").trim().replace(/\s*↗$/, ""),
            href: c.querySelector("h2 a, a")?.getAttribute("href")
        })));
        const want = expected().slice(0, 50);
        eq(cards.length, 50, "number of cards on Home");
        eq(cards.map(c => c.title), want.map(w => w.title), "card order");
        eq(cards.map(c => c.source), want.map(w => w.source), "card source labels");
        ok(cards.every(c => c.href), "a card has no link");
    });

    await check("every new feed's articles appear as cards in the page (found through the search box), with the original link", async () => {
        const app = await open(browser, base);
        const want = expected();
        for (const def of NEW) {
            await app.page.fill(".search-box input", def.name);
            const cards = await app.page.$$eval("#news-feed .news-card", cs => cs.map(c => ({
                source: c.querySelector(".news-meta span").textContent,
                title: c.querySelector("h2").textContent.replace(/\s+/g, " ").trim().replace(/\s*↗$/, ""),
                href: c.querySelector("h2 a, a")?.getAttribute("href")
            })));
            const mine = cards.filter(c => c.source === def.name);
            const w = want.filter(s => s.source === def.name);
            ok(w.length > 0, `${def.name}: expectation is empty`);
            eq(mine.map(c => [c.title, c.href]).sort(), w.map(s => [s.title, s.url]).sort(), `${def.name}: cards on screen`);
        }
        await app.page.fill(".search-box input", "");
        await app.ctx.close();
    });

    await check("like and save a story from a new source; both survive a reload", async () => {
        const app = await open(browser, base);
        const target = (await stories(app.page)).find(s => s.source === "Africanews");
        const card = app.page.locator("#news-feed .news-card", { hasText: target.title }).first();
        await card.locator(".like-btn").click();
        const card2 = app.page.locator("#news-feed .news-card", { hasText: target.title }).first();
        await card2.locator(".bookmark-btn").click();
        const saved = await app.page.evaluate(() => [localStorage.getItem("nexusLikes"), localStorage.getItem("nexusBookmarks")]);
        ok(saved[0].includes(target.id) && saved[1].includes(target.id), "like/save not stored under the story id");
        await app.page.reload();
        await app.page.waitForFunction(() => window.Nexus.state.allStories.length > 0 && !window.Nexus.state.isLoading);
        await app.page.click('nav .nav-link:has-text("Bookmarks")');
        const titles = await app.page.$$eval("#news-feed .news-card h2", h => h.map(x => x.textContent));
        ok(titles.some(t => t.includes(target.title)), "saved story missing from Bookmarks after reload");
        await app.ctx.close();
    });

    /* ---- layouts ---- */
    await check("desktop (1400px) and phone (390px): new-source cards fit, no sideways scrolling", async () => {
        for (const vp of [{ width: 1400, height: 900 }, { width: 390, height: 844 }]) {
            const app = await open(browser, base, { viewport: vp, touch: vp.width < 500 });
            const m = await app.page.evaluate(() => ({
                overflow: document.documentElement.scrollWidth - window.innerWidth,
                cardsTooWide: [...document.querySelectorAll("#news-feed .news-card")].filter(c => c.getBoundingClientRect().right > window.innerWidth + 1).length,
                sources: [...document.querySelectorAll("#news-feed .news-card .news-meta span:first-child")].map(s => s.textContent)
            }));
            ok(m.overflow <= 0, `${vp.width}px: page scrolls sideways by ${m.overflow}px`);
            eq(m.cardsTooWide, 0, `${vp.width}px: cards wider than the screen`);
            ok(m.sources.some(s => NEW.some(n => n.name === s)), `${vp.width}px: no new-source card in the first batch`);
            await app.ctx.close();
        }
    });

    /* ---- failure isolation ---- */
    const MODES = ["abort", "http500", "html", "empty", "malformed"];
    for (const [i, def] of NEW.entries()) {
        const mode = MODES[i % MODES.length];
        await check(`failure isolation: ${def.name} ${mode} -> everything else still loads`, async () => {
            const app = await open(browser, base, { fail: { [def.name]: mode } });
            const got = await stories(app.page);
            const want = expected([def.name]);
            eq(got.map(s => s.url), want.map(s => s.url), "stories when this feed is down");
            ok(!got.some(s => s.source === def.name), "the broken feed still produced stories");
            eq(app.log.errors, [], "page errors");
            // A well-formed HTML page (for example a proxy "access denied" page) is valid XML with no <item>
            // entries, so the existing reader quietly returns nothing for it; every other failure logs a warning.
            if (mode !== "html") ok(app.log.warns.some(w => w.includes(def.name + " failed")), "no warning logged for the broken feed");
            await app.ctx.close();
        });
    }

    await check("failure isolation: ALL 39 new feeds down -> the original 5 + Hacker News + GDELT still work", async () => {
        const fail = Object.fromEntries(NEW.map(n => [n.name, "abort"]));
        const app = await open(browser, base, { fail });
        const got = await stories(app.page);
        eq(got.map(s => s.url), expected(NEW.map(n => n.name)).map(s => s.url), "stories");
        eq(app.log.errors, [], "page errors");
        await app.ctx.close();
    });

    await check("failure isolation: a feed that never answers is cut off after ~12 s and the rest appear", async () => {
        const t0 = Date.now();
        const app = await open(browser, base, { fail: { Dawn: "hang" } });
        const secs = (Date.now() - t0) / 1000;
        const got = await stories(app.page);
        eq(got.map(s => s.url), expected(["Dawn"]).map(s => s.url), "stories while Dawn hangs");
        ok(secs < 20, `took ${secs.toFixed(1)}s`);
        await app.ctx.close();
    });

    await browser.close();
    server.close();

    const failed = results.filter(r => !r.ok);
    console.log(`\n${results.length - failed.length} passed, ${failed.length} FAILED\n`);
    process.exit(failed.length ? 1 : 0);
})();
