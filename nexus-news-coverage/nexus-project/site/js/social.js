/*
 * NEXUS social actions: like, save (bookmark) and comments
 * Listens for clicks and form submits inside the news feed and saves to localStorage
 * (keys nexusLikes, nexusBookmarks, nexusComments). Moved word for word from script.js.
 * Registered as window.Nexus.social. Needs js/feed.js loaded first.
 */
(function () {

const { getData, setData, getBookmarks, saveStoryCopy, removeStoryCopy } = window.Nexus.storage; // js/storage.js
const { renderCurrentFeed, findStory } = window.Nexus.feed;                                      // js/feed.js

const newsFeed = document.getElementById("news-feed");

// SOCIAL ACTIONS
newsFeed.addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button) return;

    const id = button.dataset.id;

    if (button.classList.contains("like-btn")) {
        const likes = getData("nexusLikes", {});
        likes[id] = !likes[id];
        setData("nexusLikes", likes);
        renderCurrentFeed();
    } else if (button.classList.contains("bookmark-btn")) {
        let bookmarks = getBookmarks();

        const exists = bookmarks.some(item => String(item) === String(id));

        bookmarks = exists
            ? bookmarks.filter(item => String(item) !== String(id))
            : [...bookmarks, id];

        setData("nexusBookmarks", bookmarks);

        // keep a copy of a saved story, so it stays in Bookmarks after it has left the live feed
        if (exists) {
            removeStoryCopy(id);
        } else {
            const story = findStory(id);
            if (story) saveStoryCopy(story);
        }
        renderCurrentFeed();
    } else if (button.classList.contains("comment-toggle")) {
        const section = document.getElementById(`comments-${id}`);
        if (section) section.hidden = !section.hidden;
    }
});

// COMMENTS
newsFeed.addEventListener("submit", event => {
    if (!event.target.classList.contains("comment-form")) return;

    event.preventDefault();

    const id = event.target.dataset.id;
    const input = event.target.querySelector("input");
    const comment = input.value.trim();

    if (!comment) return;

    const comments = getData("nexusComments", {});
    if (!comments[id]) comments[id] = [];

    comments[id].push(comment);
    setData("nexusComments", comments);

    renderCurrentFeed();

    const section = document.getElementById(`comments-${id}`);
    if (section) section.hidden = false;
});

window.Nexus = window.Nexus || {};
window.Nexus.social = {};

})();
