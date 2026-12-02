/*
 * NEXUS start-up
 * Loads the news once everything else is ready, then refreshes it every 5 minutes while the
 * Home view is showing. This file must load last.
 */
(function () {

const { loadNews } = window.Nexus.feed; // js/feed.js
const state = window.Nexus.state; // js/state.js

// START
loadNews();

setInterval(() => {
    if (state.currentMode === "home" && !state.isLoading) {
        loadNews();
    }
}, 300000);

})();
