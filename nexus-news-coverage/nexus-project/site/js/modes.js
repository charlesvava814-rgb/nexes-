/*
 * NEXUS feed modes: the PERSONAL / GLOBAL switch, the interest-selection screen, the "Following" row and "Edit interests"
 * GLOBAL shows the general feed. PERSONAL is its own feed: it collects the news of the topics the person picked (see
 * js/personal.js and js/feed.js). The first time Personal is chosen, the interest-selection screen opens in place of the
 * feed. In Personal mode the heading reads "Your Feed" and a "Following" row shows the interests, how many stories there
 * are, and the Edit button. The mode and the interests are saved (nexusFeedMode, nexusInterests) and restored on the next
 * visit. Registered as window.Nexus.modes. Needs js/feed.js and js/personal.js loaded first.
 */
(function () {

const { escapeHTML } = window.Nexus.utils;                     // js/utils.js
const state = window.Nexus.state;                              // js/state.js
const { TOPICS } = window.Nexus.newsSources;                   // js/news-sources.js
const { ICONS, setMode, setInterests } = window.Nexus.personal; // js/personal.js
const { renderCurrentFeed, refreshPersonal, modeStories } = window.Nexus.feed; // js/feed.js

const feedSection = document.querySelector(".feed");
const switchBox = document.querySelector("#mode-bar .mode-switch");
const editButton = document.getElementById("edit-interests");
const panel = document.getElementById("interest-panel");
const summary = document.getElementById("personal-summary");
const followingPills = summary.querySelector(".following-pills");
const storyCount = summary.querySelector(".personal-count");
const feedTitle = document.getElementById("feed-title");
const feedHint = document.getElementById("feed-hint");
const globalTitle = { title: feedTitle.textContent, hint: feedHint.textContent };   // what Global shows (kept as it was)

let draft = new Set();   // the topics ticked on the screen, not saved until "Save"

// KEEP EVERYTHING IN STEP WITH state.feedMode / state.interests / state.choosingInterests
function syncMode() {
    const personal = state.feedMode === "personal";

    switchBox.querySelectorAll(".mode-btn").forEach(button => {
        const active = button.dataset.mode === state.feedMode;
        button.classList.toggle("active", active);
        button.setAttribute("aria-pressed", String(active));
    });

    // Personal has its own heading and "Following" row
    feedTitle.textContent = personal ? "Your Feed" : globalTitle.title;
    feedHint.textContent = personal ? "FROM YOUR INTERESTS" : globalTitle.hint;
    summary.hidden = !(personal && state.interests.length && !state.choosingInterests);

    if (!summary.hidden) {
        followingPills.innerHTML = state.interests.map(topic =>
            `<span class="interest-pill"><span class="topic-icon" aria-hidden="true">${ICONS[topic] || ""}</span>${escapeHTML(topic)}</span>`
        ).join("");

        const count = modeStories().length;
        storyCount.textContent = state.personalLoading && count === 0
            ? "Collecting your stories..."
            : `${count} recent ${count === 1 ? "story" : "stories"} from your interests`;
    }

    // the selection screen replaces the feed, except in Games and Bookmarks (Bookmarks does not depend on the mode)
    const show = state.choosingInterests && state.currentMode !== "games" && state.currentMode !== "bookmarks";
    panel.hidden = !show;
    feedSection.classList.toggle("choosing-interests", show);
}

// THE INTEREST-SELECTION SCREEN
function buildPanel() {
    const first = state.interests.length === 0;

    panel.innerHTML = `
        <h3 id="interest-title" tabindex="-1">${first ? "Choose your interests" : "Edit your interests"}</h3>
        <p class="interest-lead">Pick one or more topics. Your Personal feed collects the latest news from just these topics
        and nothing else. You can change them any time.</p>

        <div class="interest-grid" role="group" aria-label="Interests">
            ${TOPICS.map(topic => `
                <button type="button" class="interest-option" data-topic="${escapeHTML(topic)}" aria-pressed="false">
                    <span class="topic-icon" aria-hidden="true">${ICONS[topic] || ""}</span>
                    <span class="interest-name">${escapeHTML(topic)}</span>
                    <span class="interest-check" aria-hidden="true">✓</span>
                </button>`).join("")}
        </div>

        <div class="interest-footer">
            <span class="interest-count" aria-live="polite"></span>
            <div class="interest-actions">
                <button type="button" class="interest-cancel">${first ? "Use Global instead" : "Cancel"}</button>
                <button type="button" class="interest-save">${first ? "Start my feed" : "Save interests"}</button>
            </div>
        </div>`;

    showSelection();
}

function showSelection() {
    panel.querySelectorAll(".interest-option").forEach(button => {
        const on = draft.has(button.dataset.topic);
        button.classList.toggle("selected", on);
        button.setAttribute("aria-pressed", String(on));
    });

    panel.querySelector(".interest-count").textContent =
        draft.size === 0 ? "Pick at least one topic" : `${draft.size} selected`;
    panel.querySelector(".interest-save").disabled = draft.size === 0;
}

function openPanel() {
    draft = new Set(state.interests);
    state.choosingInterests = true;
    buildPanel();
    syncMode();
    panel.querySelector("#interest-title").focus({ preventScroll: true });
}

function closePanel() {
    state.choosingInterests = false;
    syncMode();
}

// SWITCH MODE (the feed updates at once)
function switchTo(mode) {
    if (mode === "personal") {
        setMode("personal");
        if (state.interests.length === 0) {
            if (!state.choosingInterests) openPanel();   // first time: ask for interests before showing a feed
        } else {
            state.choosingInterests = false;
        }
    } else {
        setMode("global");
        state.choosingInterests = false;
    }

    if (state.feedMode === "personal" && state.interests.length) {
        refreshPersonal();        // shows what is there at once, collects the interests' news, then shows the result
    } else {
        renderCurrentFeed();
    }

    syncMode();
}

function saveInterests() {
    if (draft.size === 0) return;
    setInterests([...draft]);
    setMode("personal");
    state.choosingInterests = false;
    syncMode();
    refreshPersonal();            // the new interests are collected now; what is already loaded shows at once
    editButton.focus({ preventScroll: true });
}

function cancelPanel() {
    if (state.interests.length === 0) {
        switchTo("global");   // nothing chosen yet: leave Personal rather than show an empty feed
    } else {
        closePanel();
    }
}

// BUILD THE SWITCH AND WIRE EVERYTHING
switchBox.innerHTML = `
    <button type="button" class="mode-btn" data-mode="personal" aria-pressed="false">Personal</button>
    <button type="button" class="mode-btn" data-mode="global" aria-pressed="false">Global</button>`;

switchBox.addEventListener("click", event => {
    const button = event.target.closest(".mode-btn");
    if (button) switchTo(button.dataset.mode);
});

editButton.addEventListener("click", openPanel);

panel.addEventListener("click", event => {
    const option = event.target.closest(".interest-option");

    if (option) {
        const topic = option.dataset.topic;
        if (draft.has(topic)) draft.delete(topic); else draft.add(topic);
        showSelection();
    } else if (event.target.closest(".interest-save")) {
        saveInterests();
    } else if (event.target.closest(".interest-cancel")) {
        cancelPanel();
    }
});

panel.addEventListener("keydown", event => {
    if (event.key === "Escape") cancelPanel();
});

window.addEventListener("nexus:rendered", syncMode);   // the feed was redrawn (search, navigation, refresh, ...)

// START-UP: Personal was chosen last time but no interests were saved yet -> ask again
if (state.feedMode === "personal" && state.interests.length === 0) {
    state.choosingInterests = true;
    buildPanel();
}
syncMode();

window.Nexus = window.Nexus || {};
window.Nexus.modes = { switchTo };

})();
