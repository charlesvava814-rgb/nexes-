/*
 * NEXUS search: filters the loaded stories as you type
 * Moved word for word from script.js (edit: shared values are read as state.<name>).
 * Registered as window.Nexus.search. Needs js/navigation.js loaded first.
 */
(function () {

const state = window.Nexus.state;                               // js/state.js
const { renderCurrentFeed } = window.Nexus.feed;               // js/feed.js
const { leaveGames } = window.Nexus.games;                     // js/games-hub.js
const { setActiveNav } = window.Nexus.navigation;              // js/navigation.js

const searchInput = document.querySelector(".search-box input");

// SEARCH
if (searchInput) {
    searchInput.addEventListener("input", event => {
        state.searchQuery = event.target.value.toLowerCase().trim();

        if (state.currentMode === "games") {
            leaveGames();
            setActiveNav(document.querySelector("nav .nav-link"));
        }

        state.currentMode = "search";
        renderCurrentFeed();
    });
}

window.Nexus = window.Nexus || {};
window.Nexus.search = {  };

})();
