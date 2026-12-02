/*
 * NEXUS news feed: loading, rendering and headline clicks
 * Moved from script.js. NEXUS shows only RECENT news, in two modes (js/personal.js, js/modes.js), each with its own
 * collection of stories:
 *
 *   GLOBAL    state.allStories  = every recent story of all sources (last 7 days, no duplicates, newest first).
 *             The Global feed shows the 50 newest of it.
 *   PERSONAL  state.personalStories = the recent stories of the person's interests, collected on their own: only the
 *             feeds of those topics are asked for (fetchInterestNews). The Personal feed shows up to 60 of them.
 *
 * Both collections are refreshed by loadNews() every 5 minutes. They share ONE record of the requests made in a cycle
 * (a "share"), so a feed that both want is requested once. Saved (bookmarked) stories are kept as copies in
 * localStorage, so they stay in Bookmarks after leaving both collections. There is no Load More and no infinite scroll.
 * Registered as window.Nexus.feed.
 */
(function () {

const { escapeHTML, getSafeURL, getTimeAgo } = window.Nexus.utils;       // js/utils.js
const { getData, getBookmarks, getSavedStories, syncSavedCopies, migrateStoryIds } = window.Nexus.storage; // js/storage.js
const { fetchAllNews, fetchInterestNews, createShare, removeDuplicates } = window.Nexus.newsSources; // js/news-sources.js
const { ICONS, DISPLAY_LIMIT, mergeStore, composeFeed } = window.Nexus.personal; // js/personal.js
const state = window.Nexus.state;                                        // js/state.js

const newsFeed = document.getElementById("news-feed");

const MAX_STORIES = 50;                              // most stories the Global feed shows
const MAX_STORY_AGE = 7 * 24 * 60 * 60 * 1000;      // "recent" = published in the last 7 days (milliseconds)

migrateStoryIds(); // ids saved by older versions contained the story's position in its feed; see js/storage.js

// THE LISTS
// Global: the 50 newest stories of the pool.
// Personal: up to 60 stories of the Personal collection, shared out fairly between the interests.
function modeStories() {
    if (state.feedMode === "personal") return composeFeed(state.personalStories, state.interests, DISPLAY_LIMIT);
    return state.allStories.slice(0, MAX_STORIES);
}

// Search looks through the current mode's own collection and shows the newest matches (up to the mode's limit)
function searchStories(query) {
    const matches = story =>
        story.title.toLowerCase().includes(query) ||
        story.source.toLowerCase().includes(query) ||
        (story.by || "").toLowerCase().includes(query);

    if (state.feedMode === "personal") return state.personalStories.filter(matches).slice(0, DISPLAY_LIMIT);
    return state.allStories.filter(matches).slice(0, MAX_STORIES);
}

const isRecent = story => Date.now() - story.time * 1000 <= MAX_STORY_AGE;

// New stories in, no duplicates, too-old stories out, newest first. The fresh copy of a story wins over the older copy.
function mergeStories(current, fresh) {
    return removeDuplicates([...fresh, ...current]).filter(isRecent);
}

// A saved story, from either live collection if it is still there, otherwise from the copy kept when it was saved
function findStory(id) {
    const wanted = String(id);
    const live = state.allStories.find(story => String(story.id) === wanted)
        || state.personalStories.find(story => String(story.id) === wanted);
    if (live) return live;

    const copy = getSavedStories()[wanted];
    return copy && typeof copy.title === "string" ? copy : null;
}

// Every saved story that can be shown (live or from its copy), newest first
function savedStories() {
    const seen = new Set();
    const list = [];

    getBookmarks().forEach(id => {
        if (seen.has(String(id))) return;
        seen.add(String(id));

        const story = findStory(id);
        if (story && typeof story.source === "string") list.push(story);
    });

    return list.sort((a, b) => b.time - a.time);
}

// THE REQUEST SHARE
// One share per refresh cycle (see js/news-sources.js): whoever asks for a feed first makes the request, the other gets
// the same answer. A share made less than a minute ago is reused (switching modes, editing interests), so those never
// repeat requests that were just made; only feeds not asked for yet are fetched.
const SHARE_LIFETIME = 60 * 1000;
let currentShare = null;
let shareMadeAt = 0;
const clock = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

function newShare() {
    currentShare = createShare();
    shareMadeAt = clock();
    return currentShare;
}

function usableShare() {
    return currentShare && clock() - shareMadeAt < SHARE_LIFETIME ? currentShare : newShare();
}

// THE PERSONAL COLLECTION
// Stories that are already loaded (the Global pool) are free, so they go in first: the Personal feed has something at
// once. No request is made for this.
function seedPersonal() {
    state.personalStories = mergeStore(state.personalStories, state.allStories, state.interests);
}

// Collects the news of the current interests on its own. One collection per set of interests at a time; if the
// interests change while one is running, the next one follows it.
let personalRun = null;   // { key, promise }

function collectPersonal(share) {
    if (!state.interests.length) return Promise.resolve();

    const key = state.interests.join("|");
    if (personalRun && personalRun.key === key) return personalRun.promise;

    const previous = personalRun ? personalRun.promise : Promise.resolve();
    const run = { key, promise: null };

    state.personalLoading = state.personalStories.length === 0;

    run.promise = previous.then(async () => {
        try {
            const fresh = await fetchInterestNews(key.split("|"), share || usableShare());
            state.personalStories = mergeStore(state.personalStories, fresh, state.interests);
        } catch (error) {
            console.error(error);
        } finally {
            if (personalRun === run) {
                personalRun = null;
                state.personalLoading = false;
            }
        }
    });

    personalRun = run;
    return run.promise;
}

// Used when Personal is switched on or the interests change: show what is there at once, collect, then show the result
async function refreshPersonal() {
    if (!state.interests.length) return;

    seedPersonal();
    const collecting = collectPersonal();
    renderCurrentFeed();
    await collecting;
    renderCurrentFeed({ quiet: true });
}

// What was last drawn, so a refresh that changes nothing can leave the page alone (an open comment box stays open)
let drawn = "";

// LOAD NEWS (first load, then every 5 minutes)
// One cycle: both collections are refreshed with one share, so no feed is requested twice. In Personal mode the
// Personal collection goes first, so the person's feed appears as soon as its own feeds are in, without waiting for the
// other feeds. In Global mode Personal follows and is answered from the share.
async function loadNews() {
    if (state.isLoading) return;

    state.isLoading = true;
    const hadStories = state.allStories.length > 0 || state.personalStories.length > 0;
    const personalFirst = state.feedMode === "personal" && state.interests.length > 0;
    let drewEarly = false;

    if (!hadStories) {
        drawn = "";
        newsFeed.innerHTML =
            "<p style='text-align:center;padding:30px'>Connecting to news sources...</p>";
    }

    try {
        const share = newShare();

        if (personalFirst) {
            seedPersonal();
            await collectPersonal(share);
            renderCurrentFeed({ quiet: hadStories });
            drewEarly = true;
        }

        const fresh = await fetchAllNews(share);
        state.allStories = mergeStories(state.allStories, fresh);

        if (state.interests.length) {
            seedPersonal();                                  // anything the other feeds brought for these interests
            if (!personalFirst) await collectPersonal(share);   // answered from the share: no new requests
        }

        syncSavedCopies([...state.allStories, ...state.personalStories]);

        if (!fresh.length && !state.allStories.length && !state.personalStories.length) {
            if (state.currentMode !== "bookmarks") {
                drawn = "";
                newsFeed.innerHTML = "<p>No news sources responded. Please try again.</p>";
            }
            return;
        }

        renderCurrentFeed({ quiet: hadStories || drewEarly });

    } catch (error) {
        console.error(error);
        if (!hadStories && !drewEarly) {
            drawn = "";
            newsFeed.innerHTML =
                "<p>Unable to load news. Check your internet connection.</p>";
        }
    } finally {
        state.isLoading = false;
    }
}

// DISPLAY NEWS
function displayNews(stories, append = false, emptyMessage = "<p>No stories found.</p>", showTopic = false) {
    if (!append) newsFeed.innerHTML = "";

    if (!stories.length && !append) {
        newsFeed.innerHTML = emptyMessage;
        return;
    }

    const bookmarks = getBookmarks();
    const likes = getData("nexusLikes", {});
    const comments = getData("nexusComments", {});

    stories.forEach(story => {
        const id = String(story.id);
        const safeURL = getSafeURL(story.url);

        const isLiked = likes[id] === true;
        const isBookmarked = bookmarks.some(item => String(item) === id);
        const storyComments = comments[id] || [];

        const card = document.createElement("article");
        card.className = "news-card";

        card.innerHTML = `
            <div class="news-meta">
                <span>${escapeHTML(story.source)}</span>
                <span class="news-time">${getTimeAgo(story.time)}</span>
                ${showTopic && story.topic ? `<span class="topic-tag">${ICONS[story.topic] || ""} ${escapeHTML(story.topic)}</span>` : ""}
            </div>

            <h2 class="clickable-headline"
                ${safeURL ? `data-url="${safeURL}"` : ""}
                title="Open original article">
                ${escapeHTML(story.title)}
                <span class="open-icon">↗</span>
            </h2>

            <p class="news-description">
                Posted by ${escapeHTML(story.by || "News Desk")}
                · ${story.score || 0} points
                · ${story.descendants || 0} comments
            </p>

            <div class="news-actions">
                ${
                    safeURL
                    ? `<a href="${safeURL}" target="_blank" rel="noopener noreferrer">Read Original Story ↗</a>`
                    : ""
                }

                ${
                    story.discussionURL
                    ? `<a href="${getSafeURL(story.discussionURL)}" target="_blank" rel="noopener noreferrer">Original Discussion ↗</a>`
                    : ""
                }
            </div>

            <div class="social-actions">
                <button class="like-btn ${isLiked ? "liked" : ""}" data-id="${escapeHTML(id)}">
                    ${isLiked ? "❤️ Liked" : "🤍 Like"}
                </button>

                <button class="comment-toggle" data-id="${escapeHTML(id)}">
                    💬 Comments (${storyComments.length})
                </button>

                <button class="bookmark-btn" data-id="${escapeHTML(id)}">
                    ${isBookmarked ? "🔖 Saved" : "🔖 Save"}
                </button>
            </div>

            <div class="comment-section" id="comments-${escapeHTML(id)}" hidden>
                <div class="comment-list">
                    ${storyComments.map(comment =>
                        `<div class="user-comment">${escapeHTML(comment)}</div>`
                    ).join("")}
                </div>

                <form class="comment-form" data-id="${escapeHTML(id)}">
                    <input type="text" placeholder="Write a comment..." maxlength="500" required>
                    <button type="submit">Post</button>
                </form>
            </div>
        `;

        newsFeed.appendChild(card);
    });
}

// CLICK HEADLINE TO OPEN ORIGINAL ARTICLE
newsFeed.addEventListener("click", event => {
    const headline = event.target.closest(".clickable-headline");

    if (!headline) return;

    const url = headline.dataset.url;

    if (url) {
        window.open(url, "_blank", "noopener,noreferrer");
    }
});

// EMPTY STATES
function noRecentStories() {
    if (state.feedMode === "personal") {
        if (state.personalLoading) {
            return "<p class='collecting'>Collecting the latest stories from your interests...</p>";
        }

        return `<div class="empty-state">
            <strong>No recent stories in your interests right now</strong>
            <span>Your feed shows fewer stories rather than unrelated news. Add more interests, or switch to Global.</span>
        </div>`;
    }

    return `<div class="empty-state">
        <strong>No recent stories right now</strong>
        <span>NEXUS only shows the latest news, and checks for new stories every 5 minutes.</span>
    </div>`;
}

// RENDER CURRENT FEED
// quiet: used by the 5-minute refresh. If the same stories would be shown, the page is left alone (so an open comment
// box is not wiped) and only the "5m ago" labels are brought up to date.
function renderCurrentFeed({ quiet = false } = {}) {
    if (state.currentMode === "games") return;

    let stories;
    let empty;

    if (state.currentMode === "bookmarks") {
        stories = savedStories();
    } else if (state.currentMode === "trending") {
        stories = [...modeStories()].sort((a, b) => (b.score || 0) - (a.score || 0));
        empty = noRecentStories();
    } else if (state.currentMode === "search" && state.searchQuery) {
        stories = searchStories(state.searchQuery);   // (an empty search box shows the mode's own feed, below)
    } else {
        stories = modeStories();
        empty = noRecentStories();
    }

    const showTopic = state.feedMode === "personal" && state.currentMode !== "bookmarks";
    const signature = [state.currentMode, state.feedMode, state.interests.join(","), state.personalLoading, state.searchQuery, ...stories.map(story => story.id)].join("|");

    if (quiet && signature === drawn) {
        newsFeed.querySelectorAll(".news-card").forEach((card, index) => {
            const label = card.querySelector(".news-time");
            if (label && stories[index]) label.textContent = getTimeAgo(stories[index].time);
        });
        return;
    }

    drawn = signature;
    displayNews(stories, false, empty, showTopic);
    window.dispatchEvent(new Event("nexus:rendered"));   // lets js/modes.js keep its screens in step with the feed
}

window.Nexus = window.Nexus || {};
window.Nexus.feed = { loadNews, displayNews, renderCurrentFeed, refreshPersonal, modeStories, findStory };

})();
