/*
 * NEXUS RSS-loading tests, run in a real Chromium browser over real HTTP.
 *
 *   npm run test:rss
 *
 * The page, the browser's fetch/CORS rules and (for the own-proxy case) the Cloudflare Worker code are all real.
 * What is stand-in: the publishers (served from this script) and the public proxies, which are emulated with the
 * failure modes seen in the wild: down (503 without CORS headers), rate-limited (429 after 20 requests), an HTML
 * error page answered with 200, and a proxy that never answers.
 *
 * It proves: how the OLD loader ended up with Hacker News only; that the new loader shows articles from all feeds in
 * each of those situations; that a dead proxy is abandoned quickly; and that the Worker (proxy/cloudflare-worker.js) works.
 * It cannot prove that allorigins.win / codetabs are reachable from your visitors' browsers: that is what
 * site/rss-check.html is for, on your real site.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { pathToFileURL } = require("url");
const { chromium } = require("playwright");
const { startServer } = require("./server");

const SITE = path.resolve(process.env.NEXUS_ROOT || path.join(__dirname, "..", "site"));
const WORKER = path.join(__dirname, "..", "proxy", "cloudflare-worker.js");
const OLD_LOADER = path.join(__dirname, "fixtures", "news-sources.before-rss-fix.js");
const T_NOW = Date.parse("2026-11-30T04:00:00Z");

/* ---------------------------------------------------------------- feeds, read from the project itself */

const srcText = fs.readFileSync(path.join(SITE, "js", "news-sources.js"), "utf8");
const FEEDS = [...srcText.matchAll(/\{ name: "([^"]+)", url: "([^"]+)"(?:, topic: "([^"]*)")? \}/g)].map((m, i) => ({ name: m[1], url: m[2], idx: i }));
const BY_URL = new Map(FEEDS.map(f => [f.url, f]));
const N_ITEMS = 3;
const esc = t => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const itemTime = (f, j) => T_NOW - (j * 1800 + f.idx * 37 + 60) * 1000;
const linkOf = (f, j) => `https://${new URL(f.url).hostname}/story/${f.idx}-${j}`;
const titleOf = (f, j) => `${f.name} headline ${j + 1}`;

function feedBody(f) {
    const items = Array.from({ length: N_ITEMS }, (_, j) =>
        `<item><title>${esc(titleOf(f, j))}</title><link>${linkOf(f, j)}</link><pubDate>${new Date(itemTime(f, j)).toUTCString()}</pubDate></item>`).join("");
    return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${esc(f.name)}</title>${items}</channel></rss>`;
}

const HN = [1, 2, 3].map(i => ({ id: 9000 + i, title: `Hacker News story ${i}`, url: `https://example.com/hn/${i}`, time: T_NOW / 1000 - 3600 * i }));

/* ---------------------------------------------------------------- site variants */

function variant(mutate) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-site-"));
    fs.cpSync(SITE, dir, { recursive: true });
    mutate && mutate(dir);
    return dir;
}
// The frozen pre-fix loader predates the topic list and the request share that js/personal.js and js/feed.js use, so the variant is given a topic list, a share that shares nothing and an empty interest collector.
const oldSite = () => variant(d => {
    const target = path.join(d, "js", "news-sources.js");
    fs.copyFileSync(OLD_LOADER, target);
    fs.appendFileSync(target, '\nwindow.Nexus.newsSources.TOPICS = ["Technology & AI","Business & Finance","Science & Space","World Politics","Gaming","Entertainment & Music","Sports","Health","Startups","Culture & Society"];\n' +
        'window.Nexus.newsSources.createShare = () => ({ once: (key, produce) => produce() });\n' +
        'window.Nexus.newsSources.fetchInterestNews = async () => [];\n');
});
const PROXY_SETTING = /const CUSTOM_PROXY = "[^"]*";/;
const ownProxySite = url => variant(d => {
    const f = path.join(d, "js", "news-sources.js");
    const t = fs.readFileSync(f, "utf8");
    if (!PROXY_SETTING.test(t)) throw new Error("CUSTOM_PROXY setting not found");
    fs.writeFileSync(f, t.replace(PROXY_SETTING, () => `const CUSTOM_PROXY = "${url}";`));
});

/* ---------------------------------------------------------------- proxy emulation */

function makeProxy(kind, delay = 0) {
    const p = { kind, served: 0, requests: 0, inflight: 0, maxInflight: 0, targets: [] };
    p.handle = async (route, target) => {
        p.requests++; p.targets.push(target);
        p.inflight++; p.maxInflight = Math.max(p.maxInflight, p.inflight);
        try {
            if (delay) await new Promise(r => setTimeout(r, delay));
            const cors = { "access-control-allow-origin": "*" };
            const feed = BY_URL.get(target);
            if (kind === "hang") return;                                   // never answered
            if (kind === "down") return await route.fulfill({ status: 503, contentType: "text/html", body: "Service Unavailable" }); // no CORS header
            if (kind === "ratelimit" && p.served >= 20) return await route.fulfill({ status: 429, contentType: "text/plain", body: "Too Many Requests" });
            if (kind === "html") return await route.fulfill({ status: 200, headers: cors, contentType: "text/html", body: "<html><body>Error: could not fetch</body></html>" });
            if (!feed) return await route.fulfill({ status: 404, headers: cors, body: "unknown" });
            p.served++;
            await route.fulfill({ status: 200, headers: cors, contentType: "application/xml", body: feedBody(feed) });
        } finally { p.inflight--; }
    };
    return p;
}

async function openPage(browser, base, { onPage, allorigins, codetabs, pagePath = "/index.html", wait = true, extraAllowed = [] }) {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: "en-US", timezoneId: "UTC", serviceWorkers: "block" });
    const page = await ctx.newPage();
    if (typeof onPage === "function") onPage(page);
    const log = { warns: [], infos: [], errors: [] };
    page.on("pageerror", e => log.errors.push(e.message));
    page.on("console", m => { if (m.type() === "warning") log.warns.push(m.text()); if (m.type() === "info") log.infos.push(m.text()); });
    await page.clock.setFixedTime(T_NOW);
    await ctx.route("**/*", route => {
        const url = route.request().url();
        if (url.startsWith(base) || extraAllowed.some(a => url.startsWith(a))) return route.continue();
        const u = new URL(url);
        if (u.hostname === "fonts.googleapis.com") return route.fulfill({ contentType: "text/css", body: "" });
        if (u.hostname === "hacker-news.firebaseio.com") {
            if (u.pathname.endsWith("topstories.json")) return route.fulfill({ json: HN.map(h => h.id), headers: { "access-control-allow-origin": "*" } });
            const id = Number(u.pathname.match(/item\/(\d+)\.json/)?.[1]);
            const h = HN.find(x => x.id === id);
            return route.fulfill({ json: { id, type: "story", by: "x", score: 1, descendants: 0, ...h }, headers: { "access-control-allow-origin": "*" } });
        }
        if (u.hostname === "api.gdeltproject.org") return route.fulfill({ json: { articles: [] }, headers: { "access-control-allow-origin": "*" } });
        if (u.hostname === "api.allorigins.win") return allorigins.handle(route, u.searchParams.get("url"));
        if (u.hostname === "api.codetabs.com") return codetabs.handle(route, u.searchParams.get("quest"));
        return route.abort();
    });
    await page.goto(base + pagePath);
    if (wait) {
        await page.waitForSelector("#news-feed .news-card");
        await page.waitForFunction(() => window.Nexus.state.allStories.length > 0 && !window.Nexus.state.isLoading, null, { timeout: 90000 });
    }
    return { ctx, page, log };
}

const sourcesInState = page => page.evaluate(() => {
    const c = {}; window.Nexus.state.allStories.forEach(s => { c[s.source] = (c[s.source] || 0) + 1; }); return c;
});
const visibleCards = page => page.$$eval("#news-feed .news-card", cs => cs.map(c => ({
    source: c.querySelector(".news-meta span").textContent,
    href: c.querySelector("h2 a, a")?.getAttribute("href")
})));

/* ---------------------------------------------------------------- tiny test harness */

let passed = 0, failed = 0;
async function check(name, fn) {
    const t0 = Date.now();
    try { await fn(); passed++; console.log(`  ✓ ${name} (${((Date.now() - t0) / 1000).toFixed(1)}s)`); }
    catch (e) { failed++; console.log(`  ✗ ${name}\n      ${String(e.message).split("\n").join("\n      ")}`); }
}
const ok = (c, w) => { if (!c) throw new Error(w); };
const eq = (a, b, w) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error(`${w}\n  got:    ${x.slice(0, 500)}\n  wanted: ${y.slice(0, 500)}`); };
const rssNames = counts => Object.keys(counts).filter(n => n !== "Hacker News");

async function allFeedsAppear(page, log, label) {
    const counts = await sourcesInState(page);
    eq(rssNames(counts).sort(), FEEDS.map(f => f.name).sort(), `${label}: feeds present in the page`);
    eq(counts["Hacker News"], 3, `${label}: Hacker News stories`);
    for (const f of FEEDS) eq(counts[f.name], N_ITEMS, `${label}: ${f.name} stories`);
    const cards = await visibleCards(page);
    eq(cards.length, 50, `${label}: Home shows the 50 newest stories`);
    const rssCards = cards.filter(c => c.source !== "Hacker News");
    ok(new Set(rssCards.map(c => c.source)).size >= 15, `${label}: only ${new Set(rssCards.map(c => c.source)).size} RSS sources among the 50 cards`);
    for (const c of rssCards) {
        const f = FEEDS.find(x => x.name === c.source);
        ok(f && Array.from({ length: N_ITEMS }, (_, j) => linkOf(f, j)).includes(c.href), `${label}: ${c.source} card link ${c.href}`);
    }
    eq(log.errors, [], `${label}: page errors`);
}

/* ---------------------------------------------------------------- run */

(async () => {
    console.log("\nNEXUS RSS loading | real Chromium | site:", SITE, "\n");
    const browser = await chromium.launch();
    const servers = [];
    const serve = async dir => { const s = await startServer(dir); servers.push(s.server); return s.url; };

    const NEW = await serve(ownProxySite(""));   // the public-proxy scenarios: the shipped own-proxy address is blanked in this copy
    const OLD = await serve(oldSite());

    console.log("The problem, reproduced with the OLD loader (one proxy, all feeds at once):");

    await check("OLD loader, allorigins down: only Hacker News appears (the reported symptom)", async () => {
        const ao = makeProxy("down"), ct = makeProxy("ok");
        const { page, ctx } = await openPage(browser, OLD, { allorigins: ao, codetabs: ct });
        const counts = await sourcesInState(page);
        eq(Object.keys(counts), ["Hacker News"], "sources in the page");
        eq(ao.requests, 44, "requests made to the dead proxy (the old loader knows 44 feeds)");
        eq(ct.requests, 0, "old loader never tries another proxy");
        await ctx.close();
    });

    await check("OLD loader, allorigins rate-limits after 20 requests: only 20 of its 44 feeds appear", async () => {
        const ao = makeProxy("ratelimit"), ct = makeProxy("ok");
        const { page, ctx } = await openPage(browser, OLD, { allorigins: ao, codetabs: ct });
        eq(rssNames(await sourcesInState(page)).length, 20, "feeds that appeared");
        await ctx.close();
    });

    console.log("\nThe fix, same situations, new loader:");

    await check("allorigins down -> every feed loads through the fallback proxy; cards from many sources are on screen", async () => {
        const ao = makeProxy("down"), ct = makeProxy("ok");
        const { page, ctx, log } = await openPage(browser, NEW, { allorigins: ao, codetabs: ct });
        await allFeedsAppear(page, log, "allorigins down");
        ok(ao.requests <= 16, `dead proxy was asked ${ao.requests} times (should be abandoned after about 8 failures)`);
        eq(ct.requests, FEEDS.length, "fallback requests");
        ok(log.infos.some(t => t.includes(`NEXUS RSS: ${FEEDS.length} of ${FEEDS.length} feeds loaded`)), "console summary");
        await ctx.close();
    });

    await check("allorigins rate-limits after 20 requests -> all 60 feeds still load (the rest via fallback)", async () => {
        const ao = makeProxy("ratelimit"), ct = makeProxy("ok");
        const { page, ctx, log } = await openPage(browser, NEW, { allorigins: ao, codetabs: ct });
        await allFeedsAppear(page, log, "rate limit");
        eq(ao.served, 20, "served by allorigins");
        eq(ct.served, FEEDS.length - 20, "served by the fallback");
        await ctx.close();
    });

    await check("allorigins answers 200 with an HTML error page -> detected as 'not RSS', fallback used, all feeds load", async () => {
        const ao = makeProxy("html"), ct = makeProxy("ok");
        const { page, ctx, log } = await openPage(browser, NEW, { allorigins: ao, codetabs: ct });
        await allFeedsAppear(page, log, "html errors");
        await ctx.close();
    });

    await check("allorigins never answers (hangs) -> abandoned after a few attempts; all feeds load well inside the 22 s limit", async () => {
        const ao = makeProxy("hang"), ct = makeProxy("ok");
        const t0 = Date.now();
        const { page, ctx, log } = await openPage(browser, NEW, { allorigins: ao, codetabs: ct });
        const secs = (Date.now() - t0) / 1000;
        await allFeedsAppear(page, log, "hang");
        ok(secs < 20, `took ${secs.toFixed(1)} s`);
        ok(ao.requests <= 12, `hanging proxy was asked ${ao.requests} times`);
        await ctx.close();
    });

    await check("healthy allorigins -> used for everything, fallback never touched, at most 6 feeds in flight at once", async () => {
        const ao = makeProxy("ok", 120), ct = makeProxy("ok");
        const { page, ctx, log } = await openPage(browser, NEW, { allorigins: ao, codetabs: ct });
        await allFeedsAppear(page, log, "healthy");
        eq(ct.requests, 0, "fallback requests");
        ok(ao.maxInflight <= 6, `max in flight ${ao.maxInflight}`);
        await ctx.close();
    });

    await check("ONE feed fails instantly while the other requests are still on their way -> allorigins is not written off; the fallback is never used", async () => {
        // regression: "failed once + 5 others in flight" used to be read as "proxy is hanging", so every later feed skipped it
        const ao = makeProxy("ok", 400), ct = makeProxy("ok");
        const bad = FEEDS[0].url, good = ao.handle;
        ao.handle = (route, target) => target === bad
            ? (ao.requests++, ao.targets.push(target), route.fulfill({ status: 404, headers: { "access-control-allow-origin": "*" }, contentType: "text/plain", body: "Not Found" }))
            : good(route, target);
        const { page, ctx } = await openPage(browser, NEW, { allorigins: ao, codetabs: ct });
        const per = await sourcesInState(page);
        eq(Object.keys(per).filter(n => n !== "Hacker News").length, 60, "feeds that loaded (the failing one via the fallback)");
        eq(ct.targets.filter(t => t !== bad).length, 0, "other feeds sent to the fallback");
        await ctx.close();
    });

    await check("both public proxies down -> Hacker News still shows, page does not break, one clear warning per feed", async () => {
        const ao = makeProxy("down"), ct = makeProxy("down");
        const t0 = Date.now();
        const { page, ctx, log } = await openPage(browser, NEW, { allorigins: ao, codetabs: ct });
        eq(Object.keys(await sourcesInState(page)), ["Hacker News"], "sources");
        eq(log.errors, [], "page errors");
        eq(log.warns.filter(w => /failed/.test(w)).length, FEEDS.length, "warnings");
        ok(log.warns.some(w => /allorigins: .*codetabs: /.test(w)), "warning names both proxies");
        ok(log.infos.some(t => t.includes(`NEXUS RSS: 0 of ${FEEDS.length}`)), "console summary");
        ok((Date.now() - t0) < 15000, "took too long");
        await ctx.close();
    });

    console.log("\nYour own proxy (proxy/cloudflare-worker.js), real HTTP:");

    const workerModule = (await import(pathToFileURL(WORKER).href)).default;
    const upstreamLog = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, opts) => {   // the publishers, as seen from the Worker
        upstreamLog.push({ url: String(url), ua: opts && opts.headers && opts.headers["User-Agent"] });
        const f = BY_URL.get(String(url));
        if (!f) return new Response("nope", { status: 404 });
        return new Response(feedBody(f), { status: 200 });
    };
    const workerServer = http.createServer(async (req, res) => {
        const r = await workerModule.fetch(new Request("http://worker.test" + req.url, { method: req.method }));
        res.writeHead(r.status, Object.fromEntries(r.headers));
        res.end(Buffer.from(await r.arrayBuffer()));
    });
    await new Promise(r => workerServer.listen(0, "127.0.0.1", r));
    const WORKER_URL = `http://127.0.0.1:${workerServer.address().port}`;

    await check("worker: every feed host is on its allow-list", async () => {
        for (const f of FEEDS) {
            const r = await workerModule.fetch(new Request(`http://w.test/?url=${encodeURIComponent(f.url)}`));
            eq(r.status, 200, `${f.name} (${new URL(f.url).hostname}) through the worker`);
        }
    });
    await check("worker: refuses other hosts and bad requests, answers CORS pre-flight, reports upstream failures with CORS headers", async () => {
        const call = (q, init) => workerModule.fetch(new Request("http://w.test/" + q, init));
        let r = await call("?url=" + encodeURIComponent("https://evil.example.com/x")); eq(r.status, 403, "other host");
        eq(r.headers.get("access-control-allow-origin"), "*", "CORS on refusals");
        r = await call(""); eq(r.status, 400, "missing url");
        r = await call("?url=not-a-url"); eq(r.status, 400, "bad url");
        r = await call("?url=" + encodeURIComponent("file:///etc/passwd")); eq(r.status, 400, "file scheme");
        r = await call("", { method: "OPTIONS" }); eq(r.status, 204, "OPTIONS");
        r = await call("?url=" + encodeURIComponent("https://feeds.npr.org/9999/rss.xml")); eq(r.status, 502, "upstream 404 becomes 502");
        eq(r.headers.get("access-control-allow-origin"), "*", "CORS on 502");
        r = await call("?url=" + encodeURIComponent(FEEDS[0].url));
        ok(/xml/.test(r.headers.get("content-type")), "content type"); ok((await r.text()).includes("<rss"), "body is RSS");
        ok(upstreamLog.every(u => /Mozilla/.test(u.ua || "")), "browser-like User-Agent sent upstream");
    });

    await check("with the own proxy set and BOTH public proxies down, all 60 feeds load through the Worker; public proxies are never called", async () => {
        const ao = makeProxy("down"), ct = makeProxy("down");
        const base = await serve(ownProxySite(WORKER_URL));
        const before = upstreamLog.length;
        const { page, ctx, log } = await openPage(browser, base, { allorigins: ao, codetabs: ct, extraAllowed: [WORKER_URL] });
        await allFeedsAppear(page, log, "own proxy");
        eq(ao.requests + ct.requests, 0, "public proxy requests");
        eq(upstreamLog.length - before, FEEDS.length, "feeds fetched by the worker");
        await ctx.close();
    });

    await check("own proxy down -> falls back to the public proxies and everything still loads", async () => {
        const ao = makeProxy("ok"), ct = makeProxy("ok");
        const base = await serve(ownProxySite("http://127.0.0.1:9"));   // nothing listens there
        const { page, ctx, log } = await openPage(browser, base, { allorigins: ao, codetabs: ct, extraAllowed: ["http://127.0.0.1:9"] });
        await allFeedsAppear(page, log, "own proxy down");
        await ctx.close();
    });
    await check("the SHIPPED site: CUSTOM_PROXY is the user's Worker (asked first, exact URL form); with that Worker unreachable here, the public proxies still load all 60 feeds", async () => {
        const WORKER_SHIPPED = "https://nexus-news-proxy.charlesvava814.workers.dev/";
        ok(fs.readFileSync(path.join(SITE, "js", "news-sources.js"), "utf8").includes(`const CUSTOM_PROXY = "${WORKER_SHIPPED}";`), "setting in the shipped file");
        const ao = makeProxy("ok"), ct = makeProxy("ok");
        const base = await serve(SITE);                                       // exactly as shipped, nothing blanked
        const seen = [];
        const { page, ctx, log } = await openPage(browser, base, { allorigins: ao, codetabs: ct, onPage: pg => pg.on("request", r => { if (r.url().includes("workers.dev")) seen.push(r.url()); }) });
        await allFeedsAppear(page, log, "shipped site, Worker unreachable in the sandbox");
        ok(seen.length > 0 && seen.every(u => u.startsWith(WORKER_SHIPPED + "?url=https%3A%2F%2F")), "Worker requests use <address>/?url=<encoded feed>: " + seen[0]);
        ok(ao.requests > 0, "public proxies were the fallback");
        await ctx.close();
    });

    globalThis.fetch = realFetch;

    console.log("\nDiagnostic page (site/rss-check.html):");

    await check("rss-check.html tests every feed through every proxy and reports which one fails and why", async () => {
        const ao = makeProxy("down"), ct = makeProxy("ok");
        const { page, ctx, log } = await openPage(browser, NEW, { allorigins: ao, codetabs: ct, pagePath: "/rss-check.html", wait: false });
        await page.click("#run");
        await page.waitForFunction(() => /^Finished/.test(document.getElementById("summary").textContent), null, { timeout: 90000 });
        eq(await page.textContent("#summary"), `Finished: ${FEEDS.length} of ${FEEDS.length} feeds are readable through at least one proxy.`, "summary");
        const rows = await page.$$eval("#out tbody tr", trs => trs.map(t => [...t.children].map(c => c.textContent)));
        eq(rows.length, FEEDS.length, "rows");
        ok(rows.every(r => /^FAILED/.test(r[1]) && /^OK: 3 items/.test(r[2])), "each row shows allorigins failed and codetabs OK");
        eq(log.errors, [], "page errors");
        await ctx.close();
    });

    globalThis.fetch = realFetch;
    workerServer.close(); servers.forEach(s => s.close());
    await browser.close();
    console.log(`\n${passed} passed, ${failed} FAILED\n`);
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
