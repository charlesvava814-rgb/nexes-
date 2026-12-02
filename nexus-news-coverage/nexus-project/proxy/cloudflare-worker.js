/*
 * NEXUS RSS proxy: a tiny Cloudflare Worker that fetches a news feed for your website.
 *
 * Why: browsers may not read other sites' RSS feeds directly (CORS), and the free public proxies
 * (allorigins, codetabs) are slow, rate-limited and sometimes down. This one is yours.
 * It only fetches the news sites listed in ALLOWED_HOSTS, so nobody can use it as an open proxy.
 *
 * Use:  https://YOUR-WORKER.workers.dev/?url=https%3A%2F%2Ffeeds.bbci.co.uk%2Fnews%2Fworld%2Frss.xml
 * Setup steps are in proxy/README.md.
 */
const ALLOWED_HOSTS = [
    "arstechnica.com",
    "en.mercopress.com",
    "feeds.bbci.co.uk",
    "feeds.feedburner.com",
    "feeds.npr.org",
    "inc42.com",
    "kyivindependent.com",
    "news.crunchbase.com",
    "rss.csmonitor.com",
    "rss.nytimes.com",
    "sifted.eu",
    "techcrunch.com",
    "theweek.com",
    "timesofindia.indiatimes.com",
    "variety.com",
    "www.africanews.com",
    "www.aljazeera.com",
    "www.arabnews.com",
    "www.cbsnews.com",
    "www.dawn.com",
    "www.espn.com",
    "www.eu-startups.com",
    "www.eurogamer.net",
    "www.euronews.com",
    "www.gamesradar.com",
    "www.ign.com",
    "www.jpost.com",
    "www.nasa.gov",
    "www.nature.com",
    "www.pcgamer.com",
    "www.polygon.com",
    "www.rnz.co.nz",
    "www.rockpapershotgun.com",
    "www.sciencedaily.com",
    "www.skysports.com",
    "www.space.com",
    "www.theguardian.com"
];

const CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "*"
};

function reply(status, text) {
    return new Response(text, { status, headers: { ...CORS, "Content-Type": "text/plain; charset=utf-8" } });
}

export default {
    async fetch(request) {
        if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
        if (request.method !== "GET") return reply(405, "GET only");

        const target = new URL(request.url).searchParams.get("url");
        if (!target) return reply(400, "Missing ?url=");

        let feed;
        try { feed = new URL(target); } catch (e) { return reply(400, "Bad url"); }
        if (feed.protocol !== "https:" && feed.protocol !== "http:") return reply(400, "Bad url");
        if (!ALLOWED_HOSTS.includes(feed.hostname)) return reply(403, "Host not allowed: " + feed.hostname);

        try {
            const upstream = await fetch(feed.href, {
                headers: {
                    "User-Agent": "Mozilla/5.0 (compatible; NEXUS-RSS/1.0)",
                    "Accept": "application/rss+xml, application/xml, text/xml, */*"
                },
                redirect: "follow",
                signal: AbortSignal.timeout(8000),
                cf: { cacheTtl: 300, cacheEverything: true }
            });

            if (!upstream.ok) return reply(502, "Upstream answered " + upstream.status);

            return new Response(await upstream.text(), {
                status: 200,
                headers: { ...CORS, "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=300" }
            });
        } catch (error) {
            return reply(502, "Could not fetch the feed: " + error.message);
        }
    }
};
