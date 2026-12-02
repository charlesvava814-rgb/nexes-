/*
 * NEXUS news sources: Hacker News, GDELT and the RSS feeds
 * Fetches every source, merges the results, removes duplicates and sorts newest first.
 * To add or remove an RSS feed, edit RSS_SOURCES below (60 feeds: 5 original + 10 international + 29 topic feeds + 16 added in the coverage pass). Each has a topic for the filter bar.
 * Moved word for word from script.js. Registered as window.Nexus.newsSources.
 * Needs js/utils.js loaded first.
 */
(function () {

const { fetchWithTimeout } = window.Nexus.utils; // js/utils.js

const HN_API = "https://hacker-news.firebaseio.com/v0";
const GDELT_API = "https://api.gdeltproject.org/api/v2/doc/doc";
const RSS_PROXY = "https://api.allorigins.win/raw?url=";

// Your OWN proxy (optional, most reliable). Deploy proxy/cloudflare-worker.js (steps in proxy/README.md) and paste its
// address here, for example "https://nexus-rss.yourname.workers.dev". Leave it "" to use only the free public proxies.
const CUSTOM_PROXY = "https://nexus-news-proxy.charlesvava814.workers.dev/";

// Proxies are tried in this order for every feed; the next one is used only when the previous one fails
// (error, rate limit, timeout, or an answer that is not RSS).
const RSS_PROXIES = [
    ...(CUSTOM_PROXY ? [{ name: "own proxy", build: url => `${CUSTOM_PROXY}?url=${encodeURIComponent(url)}` }] : []),
    { name: "allorigins", build: url => RSS_PROXY + encodeURIComponent(url) },
    { name: "codetabs", build: url => `https://api.codetabs.com/v1/proxy/?quest=${encodeURIComponent(url)}` }
];

const RSS_ATTEMPT_TIMEOUT = 8000;   // one proxy, one feed
const RSS_CONCURRENCY = 6;          // feeds fetched at the same time (60 at once overloads the free proxies)
const RSS_DEADLINE = 22000;         // stop waiting for slow feeds after this long and show what has arrived

// The topics shown in the filter bar (js/topics.js). A story's topic comes from the feed it was read from:
// every RSS_SOURCES entry below has a topic, and Hacker News is "Technology & AI". An entry with topic: ""
// is a general news feed (mixed subjects, no single topic): its stories show under "All" only.
const TOPICS = [
    "Technology & AI",
    "Business & Finance",
    "Science & Space",
    "World Politics",
    "Gaming",
    "Entertainment & Music",
    "Sports",
    "Health",
    "Startups",
    "Culture & Society"
];

const RSS_SOURCES = [
    { name: "BBC News", url: "https://feeds.bbci.co.uk/news/world/rss.xml", topic: "World Politics" },
    { name: "The Guardian", url: "https://www.theguardian.com/world/rss", topic: "World Politics" },
    { name: "Al Jazeera", url: "https://www.aljazeera.com/xml/rss/all.xml", topic: "World Politics" },
    { name: "Times of India", url: "https://timesofindia.indiatimes.com/rssfeeds/296589292.cms", topic: "World Politics" },
    { name: "NDTV", url: "https://feeds.feedburner.com/ndtvnews-top-stories", topic: "" },

    // ---- International sources added in the news-source expansion ----
    // Only RSS 2.0 feeds work here (the reader looks for <item> entries), and English-language
    // feeds are used on purpose (see the note on non-Latin titles in README.md).
    // Europe
    { name: "Euronews", url: "https://www.euronews.com/rss", topic: "" },
    { name: "Kyiv Independent", url: "https://kyivindependent.com/news-archive/rss/", topic: "World Politics" },
    // North America
    { name: "NPR", url: "https://feeds.npr.org/1004/rss.xml", topic: "World Politics" },
    // South America
    { name: "MercoPress", url: "https://en.mercopress.com/rss/", topic: "" },
    // Africa
    { name: "Africanews", url: "https://www.africanews.com/feed/rss", topic: "" },
    // Middle East
    { name: "The Jerusalem Post", url: "https://www.jpost.com/rss/rssfeedsinternational", topic: "World Politics" },
    { name: "Arab News", url: "https://www.arabnews.com/rss", topic: "" },
    // Asia
    { name: "Dawn", url: "https://www.dawn.com/feeds/home/", topic: "" },
    // Oceania
    { name: "RNZ Pacific", url: "https://www.rnz.co.nz/rss/pacific.xml", topic: "" },
    { name: "RNZ New Zealand", url: "https://www.rnz.co.nz/rss/national.xml", topic: "" },

    // ---- Topic coverage added in the topics expansion (same rules: RSS 2.0, English) ----
    // Technology and AI
    { name: "NPR Technology", url: "https://feeds.npr.org/1019/rss.xml", topic: "Technology & AI" },
    { name: "CBS News Technology", url: "https://www.cbsnews.com/latest/rss/technology", topic: "Technology & AI" },
    { name: "Ars Technica", url: "https://arstechnica.com/feed/", topic: "Technology & AI" },
    { name: "BBC Technology", url: "https://feeds.bbci.co.uk/news/technology/rss.xml", topic: "Technology & AI" },
    // Startups
    { name: "TechCrunch", url: "https://techcrunch.com/feed/", topic: "Startups" },
    { name: "TechCrunch Startups", url: "https://techcrunch.com/category/startups/feed/", topic: "Startups" },
    { name: "Crunchbase News", url: "https://news.crunchbase.com/feed/", topic: "Startups" },
    { name: "EU-Startups", url: "https://www.eu-startups.com/feed/", topic: "Startups" },
    { name: "Sifted", url: "https://sifted.eu/feed/", topic: "Startups" },
    { name: "Inc42", url: "https://inc42.com/feed/", topic: "Startups" },
    // Business and finance
    { name: "CBS MoneyWatch", url: "https://www.cbsnews.com/latest/rss/moneywatch", topic: "Business & Finance" },
    { name: "BBC Business", url: "https://feeds.bbci.co.uk/news/business/rss.xml", topic: "Business & Finance" },
    { name: "The Guardian Business", url: "https://www.theguardian.com/uk/business/rss", topic: "Business & Finance" },
    { name: "NYT Business", url: "https://rss.nytimes.com/services/xml/rss/nyt/Business.xml", topic: "Business & Finance" },
    // Science and space
    { name: "ScienceDaily", url: "https://www.sciencedaily.com/rss/all.xml", topic: "Science & Space" },
    { name: "Space.com", url: "https://www.space.com/feeds.xml", topic: "Science & Space" },
    { name: "NPR Science", url: "https://feeds.npr.org/1007/rss.xml", topic: "Science & Space" },
    { name: "NASA", url: "https://www.nasa.gov/feed/", topic: "Science & Space" },
    { name: "Nature", url: "https://www.nature.com/nature.rss", topic: "Science & Space" },
    // World politics
    { name: "NPR Politics", url: "https://feeds.npr.org/1014/rss.xml", topic: "World Politics" },
    { name: "BBC Politics", url: "https://feeds.bbci.co.uk/news/politics/rss.xml", topic: "World Politics" },
    { name: "The Guardian Politics", url: "https://www.theguardian.com/politics/rss", topic: "World Politics" },
    // Gaming
    { name: "GamesRadar+", url: "https://www.gamesradar.com/feeds.xml", topic: "Gaming" },
    { name: "PC Gamer", url: "https://www.pcgamer.com/feeds.xml", topic: "Gaming" },
    { name: "IGN", url: "https://www.ign.com/rss/v2/articles/feed", topic: "Gaming" },
    { name: "Eurogamer", url: "https://www.eurogamer.net/feed", topic: "Gaming" },
    { name: "Rock Paper Shotgun", url: "https://www.rockpapershotgun.com/feed", topic: "Gaming" },
    { name: "Polygon", url: "https://www.polygon.com/rss/index.xml", topic: "Gaming" },
    // Entertainment and music
    { name: "NPR Music", url: "https://feeds.npr.org/1008/rss.xml", topic: "Entertainment & Music" },
    { name: "Variety", url: "https://variety.com/feed/", topic: "Entertainment & Music" },
    { name: "BBC Entertainment", url: "https://feeds.bbci.co.uk/news/entertainment_and_arts/rss.xml", topic: "Entertainment & Music" },
    { name: "The Guardian Music", url: "https://www.theguardian.com/music/rss", topic: "Entertainment & Music" },
    { name: "NYT Movies", url: "https://rss.nytimes.com/services/xml/rss/nyt/Movies.xml", topic: "Entertainment & Music" },
    // Sports
    { name: "ESPN", url: "https://www.espn.com/espn/rss/news", topic: "Sports" },
    { name: "Sky Sports", url: "https://www.skysports.com/rss/12040", topic: "Sports" },
    { name: "BBC Sport", url: "https://feeds.bbci.co.uk/sport/rss.xml", topic: "Sports" },
    // Health
    { name: "NPR Health", url: "https://feeds.npr.org/1128/rss.xml", topic: "Health" },
    { name: "CBS News Health", url: "https://www.cbsnews.com/latest/rss/healthwatch", topic: "Health" },
    { name: "BBC Health", url: "https://feeds.bbci.co.uk/news/health/rss.xml", topic: "Health" },
    { name: "NYT Health", url: "https://rss.nytimes.com/services/xml/rss/nyt/Health.xml", topic: "Health" },
    // Culture and society
    { name: "NPR Culture", url: "https://feeds.npr.org/1039/rss.xml", topic: "Culture & Society" },
    { name: "The Week Culture & Life", url: "https://theweek.com/uk/feeds/tag/culture-life", topic: "Culture & Society" },
    { name: "CS Monitor Culture", url: "https://rss.csmonitor.com/feeds/theculture", topic: "Culture & Society" },
    { name: "NYT Arts", url: "https://rss.nytimes.com/services/xml/rss/nyt/Arts.xml", topic: "Culture & Society" },
    { name: "The Guardian Culture", url: "https://www.theguardian.com/uk/culture/rss", topic: "Culture & Society" }
];

// STORY FORMAT
function createStory(title, url, source, time, id, author = "News Desk", topic = "") {
    return {
        id: String(id),
        title,
        url,
        source,
        time: Number(time) || Math.floor(Date.now() / 1000),
        by: author,
        topic,
        score: 0,
        descendants: 0
    };
}

// HACKER NEWS
async function fetchHackerNews() {
    const response = await fetchWithTimeout(`${HN_API}/topstories.json`);
    const ids = (await response.json()).slice(0, 60);
    const stories = [];

    for (let i = 0; i < ids.length; i += 10) {
        const results = await Promise.all(
            ids.slice(i, i + 10).map(async id => {
                try {
                    const response = await fetchWithTimeout(
                        `${HN_API}/item/${id}.json`, 8000
                    );

                    const item = await response.json();

                    if (!item || item.type !== "story" || !item.title) {
                        return null;
                    }

                    return {
                        ...createStory(
                            item.title,
                            item.url,
                            "Hacker News",
                            item.time,
                            `hn-${item.id}`,
                            item.by,
                            "Technology & AI"
                        ),
                        score: item.score || 0,
                        descendants: item.descendants || 0,
                        discussionURL:
                            `https://news.ycombinator.com/item?id=${item.id}`
                    };
                } catch {
                    return null;
                }
            })
        );

        stories.push(...results.filter(Boolean));
    }

    return stories;
}

// GDELT
async function fetchGDELT() {
    const params = new URLSearchParams({
        query: "world OR technology OR science OR business",
        mode: "ArtList",
        format: "json",
        maxrecords: "250",
        sort: "DateDesc"
    });

    const response = await fetchWithTimeout(
        `${GDELT_API}?${params}`, 12000
    );

    const data = await response.json();

    return (data.articles || []).map((article, index) => {
        let timestamp = Date.now() / 1000;

        if (article.seendate) {
            const date = article.seendate.replace(
                /^(\d{4})(\d{2})(\d{2})T/,
                "$1-$2-$3T"
            );

            const parsed = Date.parse(date);
            if (!Number.isNaN(parsed)) timestamp = parsed / 1000;
        }

        return createStory(
            article.title,
            article.url,
            article.domain || "GDELT News",
            timestamp,
            `gdelt-${article.url}`,
            article.source || "News Desk"
        );
    });
}

// RSS
// Turns the text a proxy returned into stories. Throws when it is not an RSS feed (error page, HTML, JSON ...).
function parseRSS(xmlText, sourceName, topic = "") {
    const parser = new DOMParser();
    const xml = parser.parseFromString(xmlText, "text/xml");

    if (xml.querySelector("parsererror")) {
        throw new Error("Invalid RSS");
    }

    if (!xml.querySelector("rss, channel")) {
        throw new Error("Not an RSS feed");
    }

    return [...xml.querySelectorAll("item")]
        .map((item, index) => {
            const title = item.querySelector("title")?.textContent?.trim();
            const url = item.querySelector("link")?.textContent?.trim();
            const date = item.querySelector("pubDate")?.textContent;

            if (!title || !url) return null;

            const parsed = date ? Date.parse(date) : NaN;

            return createStory(
                title,
                url,
                sourceName,
                Number.isNaN(parsed) ? Date.now() / 1000 : parsed / 1000,
                `rss-${sourceName}-${url}`,
                undefined,
                topic
            );
        })
        .filter(Boolean);
}

// One feed through one proxy. Never throws: returns { ok, proxy, items | error, status, bytes, ms }.
async function tryProxy(source, proxy, timeout = RSS_ATTEMPT_TIMEOUT) {
    const started = Date.now();
    const result = { ok: false, proxy: proxy.name, ms: 0 };
    let timer;

    try {
        const response = await fetchWithTimeout(proxy.build(source.url), timeout);
        result.status = response.status;

        // the timeout inside fetchWithTimeout stops once headers arrive, so the body gets its own limit
        const xmlText = await Promise.race([
            response.text(),
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error("Timed out reading the answer")), timeout);
            })
        ]);

        result.bytes = xmlText.length;
        result.items = parseRSS(xmlText, source.name, source.topic);
        result.ok = true;
    } catch (error) {
        result.error = error.name === "AbortError" ? "Timed out" : error.message;
    } finally {
        clearTimeout(timer);
        result.ms = Date.now() - started;
    }

    return result;
}

// What happened to each feed in the latest load (see the browser console: "NEXUS RSS", or open rss-check.html).
let lastReport = [];

// Per load: how often each proxy worked, failed, was slow to fail, or is still being waited on. A proxy that has never
// worked is skipped for the rest of the load after 3 timeouts, or after 1 timeout while the other requests to it have
// all waited several seconds (a hanging proxy costs up to 8 seconds per feed), or after 8 failures in a row. A few
// failures never count: one feed whose publisher is down, or three, must not make a working proxy look dead, and a
// proxy that answers with an error straight away costs next to nothing since the next proxy is tried at once.
const PROXY_FAIL_LIMIT = 8;
let proxyStats = {};

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

function proxyIsDead(name) {
    const stat = proxyStats[name];
    if (!stat || stat.worked > 0) return false;
    if (stat.slow >= 3 || stat.failed >= PROXY_FAIL_LIMIT) return true;
    const t = now();
    const hanging = stat.starts.filter(start => t - start >= RSS_ATTEMPT_TIMEOUT / 2).length;
    return stat.slow >= 1 && stat.slow + hanging >= RSS_CONCURRENCY;
}

// Fetches one feed through the proxy chain. Returns its stories together with a report entry for it (what happened).
async function collectFeed(source) {
    const failures = [];

    for (const proxy of RSS_PROXIES) {
        if (proxyIsDead(proxy.name)) {
            failures.push(`${proxy.name}: skipped (failing)`);
            continue;
        }

        const stat = proxyStats[proxy.name] || (proxyStats[proxy.name] = { worked: 0, failed: 0, slow: 0, starts: [] });
        const startedAt = now();
        stat.starts.push(startedAt);
        const attempt = await tryProxy(source, proxy);
        stat.starts.splice(stat.starts.indexOf(startedAt), 1);
        if (attempt.ok) stat.worked++;
        else {
            stat.failed++;
            if (now() - startedAt >= RSS_ATTEMPT_TIMEOUT / 2) stat.slow++;
        }

        if (attempt.ok) {
            return { items: attempt.items, entry: { source: source.name, ok: true, via: attempt.proxy, items: attempt.items.length, tried: failures.length + 1 } };
        }

        failures.push(`${attempt.proxy}: ${attempt.error}`);
    }

    console.warn(source.name + " failed:", failures.join("; "));
    return { items: [], entry: { source: source.name, ok: false, via: "", items: 0, tried: failures.length, error: failures.join("; ") } };
}

async function fetchRSS(source) {
    const result = await collectFeed(source);
    lastReport.push(result.entry);
    return result.items;
}

// REQUEST SHARE
// One share is made per refresh cycle (js/feed.js). Whoever asks for a feed first (the Global collection or the
// Personal collection) makes the request; anyone asking for the same feed later in that cycle gets the same answer.
// So a feed is requested at most once per cycle, however many collections want it. Without a share, nothing is shared.
function createShare() {
    const answers = new Map();
    return {
        once(key, produce) {
            if (!answers.has(key)) answers.set(key, produce());
            return answers.get(key);
        }
    };
}

async function fetchFeed(source, share) {
    const result = await (share ? share.once(source.url, () => collectFeed(source)) : collectFeed(source));
    lastReport.push(result.entry);
    return result.items;
}

// Hacker News / GDELT with the 15 second limit they always had (shared like the feeds)
function slowSource(key, produce, share) {
    const run = share ? share.once(key, produce) : produce();
    return Promise.race([
        run,
        new Promise((_, reject) => setTimeout(() => reject(new Error("Source timeout")), 15000))
    ]);
}

// Reports and proxy statistics start fresh when no collection is running; a second collection that starts while one is
// running (Global and Personal at once) adds to the same ones.
let activeRuns = 0;

function beginRun() {
    if (activeRuns === 0) {
        lastReport = [];
        proxyStats = {};
    }
    activeRuns++;
}

function endRun() {
    activeRuns--;
}

async function runLimited(list, limit, worker) {
    let next = 0;

    await Promise.all(
        Array.from({ length: Math.min(limit, list.length) }, async () => {
            while (next < list.length) {
                const index = next++;
                await worker(list[index], index);
            }
        })
    );
}

// ALL SOURCES
async function fetchAllNews(share) {
    beginRun();

    try {
        const rssResults = new Array(RSS_SOURCES.length).fill(null);
        const rssRun = runLimited(RSS_SOURCES, RSS_CONCURRENCY, async (source, index) => {
            rssResults[index] = await fetchFeed(source, share);
        });

        let deadlineTimer;
        const rssOrDeadline = Promise.race([
            rssRun,
            new Promise(resolve => { deadlineTimer = setTimeout(resolve, RSS_DEADLINE); })
        ]);

        const results = await Promise.allSettled([
            slowSource("hn", fetchHackerNews, share),
            slowSource("gdelt", fetchGDELT, share)
        ]);

        await rssOrDeadline;
        clearTimeout(deadlineTimer);

        let stories = [];

        results.forEach(result => {
            if (result.status === "fulfilled") {
                stories.push(...result.value);
            } else {
                console.warn("News source failed:", result.reason);
            }
        });

        // same order as RSS_SOURCES, so the first copy of a duplicate is always the same one
        rssResults.forEach(list => { if (list) stories.push(...list); });

        const loaded = new Set(lastReport.filter(r => r.ok).map(r => r.source)).size;
        console.info(`NEXUS RSS: ${loaded} of ${RSS_SOURCES.length} feeds loaded` +
            (loaded < RSS_SOURCES.length ? ` (${RSS_SOURCES.length - loaded} failed or were too slow)` : ""));

        return removeDuplicates(stories);
    } finally {
        endRun();
    }
}

// PERSONAL COLLECTION
// Collects only what the given interests need: the feeds whose topic is one of them (every feed carries its topic), and
// Hacker News for "Technology & AI". It uses the same proxy chain, time limits and parsing as fetchAllNews, and a share
// (see above) so that nothing is requested twice in a cycle. The stories come back deduplicated, newest first.
async function fetchInterestNews(interests, share) {
    const wanted = RSS_SOURCES.filter(source => source.topic && interests.includes(source.topic));
    beginRun();

    try {
        const rssResults = new Array(wanted.length).fill(null);
        const rssRun = runLimited(wanted, RSS_CONCURRENCY, async (source, index) => {
            rssResults[index] = await fetchFeed(source, share);
        });

        let deadlineTimer;
        const rssOrDeadline = Promise.race([
            rssRun,
            new Promise(resolve => { deadlineTimer = setTimeout(resolve, RSS_DEADLINE); })
        ]);

        const stories = [];

        if (interests.includes("Technology & AI")) {
            try {
                stories.push(...await slowSource("hn", fetchHackerNews, share));
            } catch (error) {
                console.warn("News source failed:", error);
            }
        }

        await rssOrDeadline;
        clearTimeout(deadlineTimer);

        rssResults.forEach(list => { if (list) stories.push(...list); });
        return removeDuplicates(stories);
    } finally {
        endRun();
    }
}

// REMOVE DUPLICATES
function removeDuplicates(stories) {
    const seenTitles = new Set();
    const seenURLs = new Set();

    return stories.filter(story => {
        const title = story.title.toLowerCase().replace(/[^a-z0-9]/g, "");
        const url = story.url || "";

        if (seenTitles.has(title)) return false;
        if (url && seenURLs.has(url)) return false;

        seenTitles.add(title);
        if (url) seenURLs.add(url);

        return true;
    }).sort((a, b) => b.time - a.time);
}

window.Nexus = window.Nexus || {};
window.Nexus.newsSources = { TOPICS, RSS_SOURCES, RSS_PROXIES, createStory, fetchHackerNews, fetchGDELT, fetchRSS, parseRSS, tryProxy, fetchAllNews, fetchInterestNews, createShare, removeDuplicates, getReport: () => lastReport };

})();
