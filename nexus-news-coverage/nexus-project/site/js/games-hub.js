/*
 * NEXUS Games hub: the game list, the hub screen, and opening / closing a game
 * To add a game: add an entry to GAMES below, add its markup/CSS/code in games/<name>/, and make its script
 * register { start(), stop() } as window.NexusGames["<id>"]. Load that script before this file.
 * Moved word for word from script.js. Registered as window.Nexus.games.
 */
(function () {

const { escapeHTML } = window.Nexus.utils; // js/utils.js

// GAMES CONFIG (add more games here)
const GAMES = [
    {
        id: "dog-runner",
        name: "Dog Runner 3D",
        icon: "🐶",
        description: "Run, jump, shoot and survive. 1000 levels, bosses, unlockable dogs, outfits and worlds.",
        tags: ["3D", "Endless runner", "1000 levels", "Mobile friendly"]
    }
];

const feedColumn = document.querySelector(".feed");
const gamesView = document.getElementById("games-view");
const gamesHub = document.getElementById("games-hub");
const topbarTitle = document.querySelector(".topbar h2");
const topbarSubtitle = document.querySelector(".topbar p");
const topbarDefaults = {
    title: topbarTitle ? topbarTitle.textContent : "",
    subtitle: topbarSubtitle ? topbarSubtitle.textContent : ""
};
let openGameId = null;

// GAMES SECTION
function showGames() {
    if (!gamesView) return;

    closeGame();
    feedColumn?.classList.add("in-games");

    if (topbarTitle) topbarTitle.textContent = "Games";
    if (topbarSubtitle) topbarSubtitle.textContent = "Take a break between headlines.";

    renderGamesHub();
    window.scrollTo({ top: 0 });
}

function leaveGames() {
    if (!gamesView) return;

    closeGame(); // pauses the game and stops its music
    feedColumn?.classList.remove("in-games");

    if (topbarTitle) topbarTitle.textContent = topbarDefaults.title;
    if (topbarSubtitle) topbarSubtitle.textContent = topbarDefaults.subtitle;
}

function renderGamesHub() {
    if (!gamesHub) return;

    gamesHub.hidden = false;
    gamesHub.innerHTML = `
        <div class="games-heading">
            <h2>Play</h2>
            <span>${GAMES.length} GAME${GAMES.length === 1 ? "" : "S"}</span>
        </div>

        <div class="games-grid">
            ${GAMES.map(game => `
                <article class="game-tile">
                    <div class="game-thumb" aria-hidden="true">${escapeHTML(game.icon)}</div>
                    <div class="game-info">
                        <h3>${escapeHTML(game.name)}</h3>
                        <p>${escapeHTML(game.description)}</p>
                        <div class="game-tags">
                            ${game.tags.map(tag => `<span>${escapeHTML(tag)}</span>`).join("")}
                        </div>
                        <button class="game-btn primary" data-game-play="${escapeHTML(game.id)}">▶ Play</button>
                    </div>
                </article>
            `).join("")}
        </div>
    `;
}

// Game modules register themselves here (see games/dog-runner/game.js)
const GAME_RUNTIMES = window.NexusGames || {};

function openGame(gameId) {
    const stage = document.getElementById(`game-stage-${gameId}`);
    const runtime = GAME_RUNTIMES[gameId];
    if (!stage || !runtime) return;

    closeGame();
    openGameId = gameId;

    gamesHub.hidden = true;
    stage.hidden = false;
    runtime.start(); // after un-hiding, so the game can measure its layout
}

function closeGame() {
    if (openGameId) {
        GAME_RUNTIMES[openGameId]?.stop();
        const stage = document.getElementById(`game-stage-${openGameId}`);
        if (stage) stage.hidden = true;
        openGameId = null;
    }

    if (gamesHub) gamesHub.hidden = false;
}

gamesView?.addEventListener("click", event => {
    const play = event.target.closest("[data-game-play]");
    if (play) return openGame(play.dataset.gamePlay);

    if (event.target.closest("[data-game-back]")) showGames();
});

window.Nexus = window.Nexus || {};
window.Nexus.games = { GAMES, showGames, leaveGames, renderGamesHub, openGame, closeGame };

})();
