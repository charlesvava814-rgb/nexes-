/*
 * NEXUS news sources: Hacker News, GDELT and the RSS feeds
 * Fetches every source, merges the results, removes duplicates and sorts newest first.
 * To add or remove an RSS feed, edit RSS_SOURCES below (44 feeds: 5 original + 10 international + 29 topic feeds).
 * Moved word for word from script.js. Registered as window.Nexus.newsSources.
 * Needs js/utils.js loaded first.
 */
(function () {

const { fetchWithTimeout } = window.Nexus.utils; // js/utils.js

const HN_API = "https://hacker-news.firebaseio.com/v0";
const GDELT_API = "https://api.gdeltproject.org/api/v2/doc/doc";
const RSS_PROXY = "https://api.allorigins.win/raw?url=";

const RSS_SOURCES = [
    { name: "BBC News", url: "https://feeds.bbci.co.uk/news/world/rss.xml" },
    { name: "The Guardian", url: "https://www.theguardian.com/world/rss" },
    { name: "Al Jazeera", url: "https://www.aljazeera.com/xml/rss/all.xml" },
    { name: "Times of India", url: "https://timesofindia.indiatimes.com/rssfeeds/296589292.cms" },
    { name: "NDTV", url: "https://feeds.feedburner.com/ndtvnews-top-stories" },

    // ---- International sources added in the news-source expansion ----
    // Only RSS 2.0 feeds work here (the reader looks for <item> entries), and English-language
    // feeds are used on purpose (see the note on non-Latin titles in README.md).
    // Europe
    { name: "Euronews", url: "https://www.euronews.com/rss" },
    { name: "Kyiv Independent", url: "https://kyivindependent.com/news-archive/rss/" },
    // North America
    { name: "NPR", url: "https://feeds.npr.org/1004/rss.xml" },
    // South America
    { name: "MercoPress", url: "https://en.mercopress.com/rss/" },
    // Africa
    { name: "Africanews", url: "https://www.africanews.com/feed/rss" },
    // Middle East
    { name: "The Jerusalem Post", url: "https://www.jpost.com/rss/rssfeedsinternational" },
    { name: "Arab News", url: "https://www.arabnews.com/rss" },
    // Asia
    { name: "Dawn", url: "https://www.dawn.com/feeds/home/" },
    // Oceania
    { name: "RNZ Pacific", url: "https://www.rnz.co.nz/rss/pacific.xml" },
    { name: "RNZ New Zealand", url: "https://www.rnz.co.nz/rss/national.xml" },

    // ---- Topic coverage added in the topics expansion (same rules: RSS 2.0, English) ----
    // Technology and AI
    { name: "NPR Technology", url: "https://feeds.npr.org/1019/rss.xml" },
    { name: "CBS News Technology", url: "https://www.cbsnews.com/latest/rss/technology" },
    { name: "Ars Technica", url: "https://arstechnica.com/feed/" },
    // Startups
    { name: "TechCrunch", url: "https://techcrunch.com/feed/" },
    { name: "TechCrunch Startups", url: "https://techcrunch.com/category/startups/feed/" },
    // Business and finance
    { name: "CBS MoneyWatch", url: "https://www.cbsnews.com/latest/rss/moneywatch" },
    { name: "BBC Business", url: "https://feeds.bbci.co.uk/news/business/rss.xml" },
    { name: "The Guardian Business", url: "https://www.theguardian.com/uk/business/rss" },
    // Science and space
    { name: "ScienceDaily", url: "https://www.sciencedaily.com/rss/all.xml" },
    { name: "Space.com", url: "https://www.space.com/feeds.xml" },
    { name: "NPR Science", url: "https://feeds.npr.org/1007/rss.xml" },
    // World politics
    { name: "NPR Politics", url: "https://feeds.npr.org/1014/rss.xml" },
    { name: "BBC Politics", url: "https://feeds.bbci.co.uk/news/politics/rss.xml" },
    { name: "The Guardian Politics", url: "https://www.theguardian.com/politics/rss" },
    // Gaming
    { name: "GamesRadar+", url: "https://www.gamesradar.com/feeds.xml" },
    { name: "PC Gamer", url: "https://www.pcgamer.com/feeds.xml" },
    { name: "IGN", url: "https://www.ign.com/rss/v2/articles/feed" },
    // Entertainment and music
    { name: "NPR Music", url: "https://feeds.npr.org/1008/rss.xml" },
    { name: "Variety", url: "https://variety.com/feed/" },
    { name: "BBC Entertainment", url: "https://feeds.bbci.co.uk/news/entertainment_and_arts/rss.xml" },
    // Sports
    { name: "ESPN", url: "https://www.espn.com/espn/rss/news" },
    { name: "Sky Sports", url: "https://www.skysports.com/rss/12040" },
    { name: "BBC Sport", url: "https://feeds.bbci.co.uk/sport/rss.xml" },
    // Health
    { name: "NPR Health", url: "https://feeds.npr.org/1128/rss.xml" },
    { name: "CBS News Health", url: "https://www.cbsnews.com/latest/rss/healthwatch" },
    { name: "BBC Health", url: "https://feeds.bbci.co.uk/news/health/rss.xml" },
    // Culture and society
    { name: "NPR Culture", url: "https://feeds.npr.org/1039/rss.xml" },
    { name: "The Week Culture & Life", url: "https://theweek.com/uk/feeds/tag/culture-life" },
    { name: "CS Monitor Culture", url: "https://rss.csmonitor.com/feeds/theculture" }
];

// STORY FORMAT
function createStory(title, url, source, time, id, author = "News Desk") {
    return {
        id: String(id),
        title,
        url,
        source,
        time: Number(time) || Math.floor(Date.now() / 1000),
        by: author,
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
                            item.by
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
            `gdelt-${index}-${article.url}`,
            article.source || "News Desk"
        );
    });
}

// RSS
async function fetchRSS(source) {
    try {
        const proxyURL = RSS_PROXY + encodeURIComponent(source.url);
        const response = await fetchWithTimeout(proxyURL, 12000);
        const xmlText = await response.text();

        const parser = new DOMParser();
        const xml = parser.parseFromString(xmlText, "text/xml");

        if (xml.querySelector("parsererror")) {
            throw new Error("Invalid RSS");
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
                    source.name,
                    Number.isNaN(parsed) ? Date.now() / 1000 : parsed / 1000,
                    `rss-${source.name}-${index}-${url}`
                );
            })
            .filter(Boolean);

    } catch (error) {
        console.warn(source.name + " failed:", error.message);
        return [];
    }
}

// ALL SOURCES
async function fetchAllNews() {
    const tasks = [
        fetchHackerNews(),
        fetchGDELT(),
        ...RSS_SOURCES.map(fetchRSS)
    ];

    const results = await Promise.allSettled(
        tasks.map(task =>
            Promise.race([
                task,
                new Promise((_, reject) =>
                    setTimeout(() => reject(new Error("Source timeout")), 15000)
                )
            ])
        )
    );

    let stories = [];

    results.forEach(result => {
        if (result.status === "fulfilled") {
            stories.push(...result.value);
        } else {
            console.warn("News source failed:", result.reason);
        }
    });

    return removeDuplicates(stories);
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
window.Nexus.newsSources = { RSS_SOURCES, createStory, fetchHackerNews, fetchGDELT, fetchRSS, fetchAllNews, removeDuplicates };

})();
