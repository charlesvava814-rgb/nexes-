/*
 * NEXUS Personal / Global modes: the saved choices, and the rules of the Personal collection
 *
 * GLOBAL    the general feed across all topics: the 50 newest stories of the last 7 days (js/feed.js).
 * PERSONAL  its own feed. It collects, on its own, the news of the topics the person picked (js/feed.js asks
 *           fetchInterestNews for exactly those feeds) and keeps them in state.personalStories, with limits of its own:
 *             * it keeps the 40 newest stories of each interest (COLLECT_PER_INTEREST),
 *             * it shows up to 60 stories (DISPLAY_LIMIT), shared out fairly between the interests,
 *             * it uses its own freshness rule (MAX_AGE, the same 7 days to begin with),
 *             * it never contains a story of a topic that was not picked.
 *           Nothing here fetches anything. This file only decides what the Personal collection keeps and shows.
 *
 * Saved in localStorage: nexusFeedMode ("personal" | "global") and nexusInterests (a list of topic names).
 * Registered as window.Nexus.personal. Needs js/storage.js, js/news-sources.js and js/state.js loaded first.
 */
(function () {

const { getData, setData } = window.Nexus.storage;                 // js/storage.js
const { TOPICS, removeDuplicates } = window.Nexus.newsSources;     // js/news-sources.js
const state = window.Nexus.state;                                  // js/state.js

const MODE_KEY = "nexusFeedMode";
const INTERESTS_KEY = "nexusInterests";

// THE PERSONAL LIMITS (their own, separate from Global's 50 and its 7 days; change them here)
const COLLECT_PER_INTEREST = 40;                  // stories kept per interest
const DISPLAY_LIMIT = 60;                         // stories shown in the Personal feed
const MAX_AGE = 7 * 24 * 60 * 60 * 1000;          // freshness: published in the last 7 days (milliseconds)

// one icon per topic (the interest screen, the "Following" row and the tag on each Personal story)
const ICONS = {
    "Technology & AI": "🤖", "Business & Finance": "💰", "Science & Space": "🔬", "World Politics": "🌍",
    "Gaming": "🎮", "Entertainment & Music": "🎬", "Sports": "⚽", "Health": "🩺", "Startups": "🚀", "Culture & Society": "🎭"
};

// SAVED CHOICES (anything unreadable or unknown is ignored, never trusted)
function loadMode() {
    return getData(MODE_KEY, "global") === "personal" ? "personal" : "global";
}

function loadInterests() {
    const saved = getData(INTERESTS_KEY, []);
    return Array.isArray(saved) ? TOPICS.filter(topic => saved.includes(topic)) : [];
}

function setMode(mode) {
    state.feedMode = mode === "personal" ? "personal" : "global";
    try { setData(MODE_KEY, state.feedMode); } catch { /* storage blocked: the choice lasts until the page closes */ }
}

function setInterests(topics) {
    state.interests = TOPICS.filter(topic => topics.includes(topic));   // keeps the standard order, drops anything unknown
    try { setData(INTERESTS_KEY, state.interests); } catch { /* as above */ }
}

// THE COLLECTION
// current: the stories already in the Personal collection. incoming: newly collected stories (or stories that were
// already loaded elsewhere). Returns the new collection, newest first: only stories of the given interests, no
// duplicates (the fresh copy of a story wins), nothing older than MAX_AGE, and at most the 40 newest of each interest.
function mergeStore(current, incoming, interests) {
    const wanted = new Set(interests);
    const kept = removeDuplicates([...incoming, ...current].filter(story => story.topic && wanted.has(story.topic)))
        .filter(story => Date.now() - story.time * 1000 <= MAX_AGE);

    const perTopic = {};
    return kept.filter(story => (perTopic[story.topic] = (perTopic[story.topic] || 0) + 1) <= COLLECT_PER_INTEREST);
}

// THE FEED
// Up to 60 stories of the collection, shared out fairly between the interests: the interests take turns, each giving its
// newest story that is not yet in the feed, so one busy interest cannot crowd out the others, and an interest with few
// stories simply leaves room for the rest. If there are fewer than 60 recent stories, the feed is shorter. The result is
// newest first.
function composeFeed(store, interests, limit = DISPLAY_LIMIT) {
    const queues = interests
        .map(topic => store.filter(story => story.topic === topic))
        .filter(list => list.length)
        .sort((a, b) => b[0].time - a[0].time);

    const picked = new Set();

    while (picked.size < limit && queues.some(queue => queue.length)) {
        for (const queue of queues) {
            if (picked.size >= limit) break;
            if (queue.length) picked.add(queue.shift());
        }
    }

    return store.filter(story => picked.has(story));
}

// start-up: restore what the person chose last time
state.feedMode = loadMode();
state.interests = loadInterests();

window.Nexus = window.Nexus || {};
window.Nexus.personal = { TOPICS, ICONS, COLLECT_PER_INTEREST, DISPLAY_LIMIT, MAX_AGE, setMode, setInterests, mergeStore, composeFeed };

})();
