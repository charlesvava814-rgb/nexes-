/*
 * NEXUS sidebar navigation: Home, Explore, Trending, Bookmarks, Games
 * Sets the current mode, highlights the active link and shows or leaves the Games section.
 * Moved word for word from script.js (edit: shared values are read as state.<name>).
 * Registered as window.Nexus.navigation. Needs js/feed.js and js/games-hub.js loaded first.
 */
(function () {

const state = window.Nexus.state;                               // js/state.js
const { renderCurrentFeed } = window.Nexus.feed;               // js/feed.js
const { showGames, leaveGames } = window.Nexus.games;          // js/games-hub.js

const searchInput = document.querySelector(".search-box input");

// SIDEBAR
document.querySelectorAll(".nav-link").forEach(link => {
    link.addEventListener("click", event => {
        event.preventDefault();

        const label = link.textContent.trim().toLowerCase();
        const wasInGames = state.currentMode === "games";

        if (label.includes("game")) {
            state.currentMode = "games";
        } else if (label.includes("home")) {
            state.currentMode = "home";
            if (searchInput) searchInput.value = "";
            state.searchQuery = "";
        } else if (label.includes("bookmark")) {
            state.currentMode = "bookmarks";
        } else if (label.includes("trending")) {
            state.currentMode = "trending";
        } else if (label.includes("explore")) {
            state.currentMode = "home";
        }

        setActiveNav(link);

        if (state.currentMode === "games") {
            showGames();
            return;
        }

        if (wasInGames) leaveGames();
        renderCurrentFeed();
    });
});

// ACTIVE LINK
function setActiveNav(activeLink) {
    document.querySelectorAll("nav .nav-link").forEach(link => {
        link.classList.toggle("active", link === activeLink);
    });
}

window.Nexus = window.Nexus || {};
window.Nexus.navigation = { setActiveNav };

})();
