/*
 * NEXUS shared page state
 * The eight values the feed, search, navigation and refresh timer all read and write.
 * Any module can use them as Nexus.state.<name>. Registered as window.Nexus.state.
 */
(function () {

const state = {
    allStories: [],       // the pool of recent stories (last 7 days, no duplicates, newest first); views show up to 50 of it
    isLoading: false,     // true while a refresh is in progress
    currentMode: "home",  // "home" | "bookmarks" | "trending" | "search" | "games"
    searchQuery: "",      // lower-cased text in the search box
    feedMode: "global",   // "global" (the general feed) or "personal" (built around the person's interests); see js/personal.js
    interests: [],        // the topics the person picked for Personal mode (empty until they choose)
    personalStories: [],  // the Personal collection: recent stories of the chosen interests, collected on their own (js/personal.js)
    personalLoading: false, // true while the Personal collection is running and has nothing to show yet
    choosingInterests: false // true while the interest-selection screen is open (js/modes.js)
};

window.Nexus = window.Nexus || {};
window.Nexus.state = state;

})();
