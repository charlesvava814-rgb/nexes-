/*
 * NEXUS saved data: thin wrappers around localStorage
 * getData / setData read and write JSON; getBookmarks returns the saved-story list.
 * getBookmarks uses the key nexusBookmarks; script.js passes the keys nexusLikes and nexusComments to getData / setData.
 * Moved word for word from script.js. Registered as window.Nexus.storage.
 */
(function () {

// LOCAL STORAGE
function getData(key, fallback = {}) {
    try {
        return JSON.parse(localStorage.getItem(key)) ?? fallback;
    } catch {
        return fallback;
    }
}

function setData(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
}

function getBookmarks() {
    return getData("nexusBookmarks", []);
}

// SAVED COPIES OF BOOKMARKED STORIES
// nexusBookmarks holds only ids, and a story leaves the live feed once it is old. So when a story is saved, a copy of
// it is kept under nexusSavedStories, and the Bookmarks view can show it long after the feed has moved on.
function getSavedStories() {
    const saved = getData("nexusSavedStories", {});
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
}

function saveStoryCopy(story) {
    try {
        const saved = getSavedStories();
        saved[String(story.id)] = story;
        setData("nexusSavedStories", saved);
    } catch { /* storage full or blocked: the bookmark itself is still saved */ }
}

function removeStoryCopy(id) {
    try {
        const saved = getSavedStories();
        if (!(String(id) in saved)) return;
        delete saved[String(id)];
        setData("nexusSavedStories", saved);
    } catch { /* ignore */ }
}

// Refreshes the saved copies from the live pool and drops copies of stories that are no longer bookmarked.
function syncSavedCopies(liveStories) {
    try {
        const ids = getBookmarks().map(String);
        const before = getSavedStories();
        const live = new Map(liveStories.map(story => [String(story.id), story]));
        const after = {};

        ids.forEach(id => {
            const story = live.get(id) || before[id];
            if (story) after[id] = story;
        });

        if (JSON.stringify(after) !== JSON.stringify(before)) setData("nexusSavedStories", after);
    } catch { /* ignore */ }
}

// STORY IDS
// RSS and GDELT story ids used to contain the story's position in its feed (rss-BBC-3-<url>), so the same article got a
// new id whenever newer stories pushed it down, and its like, save and comments were lost. Ids are now rss-<source>-<url>
// and gdelt-<url>. This rewrites ids already saved by older versions, once, keeping everything the person saved.
function migrateStoryIds() {
    const fix = id => String(id)
        .replace(/^rss-(.*?)-\d+-(https?:\/\/.+)$/, "rss-$1-$2")
        .replace(/^gdelt-\d+-(https?:\/\/.+)$/, "gdelt-$1");

    try {
        const bookmarks = getData("nexusBookmarks", []);
        if (Array.isArray(bookmarks)) {
            const fixed = [...new Set(bookmarks.map(fix))];
            if (JSON.stringify(fixed) !== JSON.stringify(bookmarks)) setData("nexusBookmarks", fixed);
        }

        const likes = getData("nexusLikes", {});
        const newLikes = {};
        Object.keys(likes).forEach(id => { newLikes[fix(id)] = newLikes[fix(id)] || likes[id] === true; });
        if (JSON.stringify(newLikes) !== JSON.stringify(likes)) setData("nexusLikes", newLikes);

        const comments = getData("nexusComments", {});
        const newComments = {};
        Object.keys(comments).forEach(id => {
            const key = fix(id);
            newComments[key] = [...(newComments[key] || []), ...(Array.isArray(comments[id]) ? comments[id] : [])];
        });
        if (JSON.stringify(newComments) !== JSON.stringify(comments)) setData("nexusComments", newComments);
    } catch { /* leave the saved data as it is */ }
}

window.Nexus = window.Nexus || {};
window.Nexus.storage = { getData, setData, getBookmarks, getSavedStories, saveStoryCopy, removeStoryCopy, syncSavedCopies, migrateStoryIds };

})();
