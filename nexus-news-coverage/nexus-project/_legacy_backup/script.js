const newsFeed = document.getElementById("news-feed");
const searchInput = document.querySelector(".search-box input");

const HN_API = "https://hacker-news.firebaseio.com/v0";
const GDELT_API = "https://api.gdeltproject.org/api/v2/doc/doc";
const RSS_PROXY = "https://api.allorigins.win/raw?url=";

const BATCH_SIZE = 20;

let allStories = [];
let nextStoryIndex = 0;
let isLoading = false;
let currentMode = "home";
let searchQuery = "";

const RSS_SOURCES = [
    { name: "BBC News", url: "https://feeds.bbci.co.uk/news/world/rss.xml" },
    { name: "The Guardian", url: "https://www.theguardian.com/world/rss" },
    { name: "Al Jazeera", url: "https://www.aljazeera.com/xml/rss/all.xml" },
    { name: "Times of India", url: "https://timesofindia.indiatimes.com/rssfeeds/296589292.cms" },
    { name: "NDTV", url: "https://feeds.feedburner.com/ndtvnews-top-stories" }
];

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

// FETCH WITH TIMEOUT
async function fetchWithTimeout(url, timeout = 12000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);

    try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response;
    } finally {
        clearTimeout(timer);
    }
}

// STORY FORMAT
function createStory(title, url, source, time, id, author = "News Desk") {
    return {
        id: String(id),
        title,
        url,
        source,
        time: Number(time) || Math.floor(Date.now() / 1000),
        by: author,
        score: 0,
        descendants: 0
    };
}

// HACKER NEWS
async function fetchHackerNews() {
    const response = await fetchWithTimeout(`${HN_API}/topstories.json`);
    const ids = (await response.json()).slice(0, 60);
    const stories = [];

    for (let i = 0; i < ids.length; i += 10) {
        const results = await Promise.all(
            ids.slice(i, i + 10).map(async id => {
                try {
                    const response = await fetchWithTimeout(
                        `${HN_API}/item/${id}.json`, 8000
                    );

                    const item = await response.json();

                    if (!item || item.type !== "story" || !item.title) {
                        return null;
                    }

                    return {
                        ...createStory(
                            item.title,
                            item.url,
                            "Hacker News",
                            item.time,
                            `hn-${item.id}`,
                            item.by
                        ),
                        score: item.score || 0,
                        descendants: item.descendants || 0,
                        discussionURL:
                            `https://news.ycombinator.com/item?id=${item.id}`
                    };
                } catch {
                    return null;
                }
            })
        );

        stories.push(...results.filter(Boolean));
    }

    return stories;
}

// GDELT
async function fetchGDELT() {
    const params = new URLSearchParams({
        query: "world OR technology OR science OR business",
        mode: "ArtList",
        format: "json",
        maxrecords: "250",
        sort: "DateDesc"
    });

    const response = await fetchWithTimeout(
        `${GDELT_API}?${params}`, 12000
    );

    const data = await response.json();

    return (data.articles || []).map((article, index) => {
        let timestamp = Date.now() / 1000;

        if (article.seendate) {
            const date = article.seendate.replace(
                /^(\d{4})(\d{2})(\d{2})T/,
                "$1-$2-$3T"
            );

            const parsed = Date.parse(date);
            if (!Number.isNaN(parsed)) timestamp = parsed / 1000;
        }

        return createStory(
            article.title,
            article.url,
            article.domain || "GDELT News",
            timestamp,
            `gdelt-${index}-${article.url}`,
            article.source || "News Desk"
        );
    });
}

// RSS
async function fetchRSS(source) {
    try {
        const proxyURL = RSS_PROXY + encodeURIComponent(source.url);
        const response = await fetchWithTimeout(proxyURL, 12000);
        const xmlText = await response.text();

        const parser = new DOMParser();
        const xml = parser.parseFromString(xmlText, "text/xml");

        if (xml.querySelector("parsererror")) {
            throw new Error("Invalid RSS");
        }

        return [...xml.querySelectorAll("item")]
            .map((item, index) => {
                const title = item.querySelector("title")?.textContent?.trim();
                const url = item.querySelector("link")?.textContent?.trim();
                const date = item.querySelector("pubDate")?.textContent;

                if (!title || !url) return null;

                const parsed = date ? Date.parse(date) : NaN;

                return createStory(
                    title,
                    url,
                    source.name,
                    Number.isNaN(parsed) ? Date.now() / 1000 : parsed / 1000,
                    `rss-${source.name}-${index}-${url}`
                );
            })
            .filter(Boolean);

    } catch (error) {
        console.warn(source.name + " failed:", error.message);
        return [];
    }
}

// ALL SOURCES
async function fetchAllNews() {
    const tasks = [
        fetchHackerNews(),
        fetchGDELT(),
        ...RSS_SOURCES.map(fetchRSS)
    ];

    const results = await Promise.allSettled(
        tasks.map(task =>
            Promise.race([
                task,
                new Promise((_, reject) =>
                    setTimeout(() => reject(new Error("Source timeout")), 15000)
                )
            ])
        )
    );

    let stories = [];

    results.forEach(result => {
        if (result.status === "fulfilled") {
            stories.push(...result.value);
        } else {
            console.warn("News source failed:", result.reason);
        }
    });

    return removeDuplicates(stories);
}

// REMOVE DUPLICATES
function removeDuplicates(stories) {
    const seenTitles = new Set();
    const seenURLs = new Set();

    return stories.filter(story => {
        const title = story.title.toLowerCase().replace(/[^a-z0-9]/g, "");
        const url = story.url || "";

        if (seenTitles.has(title)) return false;
        if (url && seenURLs.has(url)) return false;

        seenTitles.add(title);
        if (url) seenURLs.add(url);

        return true;
    }).sort((a, b) => b.time - a.time);
}

// LOAD NEWS
async function loadNews() {
    if (isLoading) return;

    isLoading = true;
    newsFeed.innerHTML =
        "<p style='text-align:center;padding:30px'>Connecting to news sources...</p>";

    try {
        allStories = await fetchAllNews();
        nextStoryIndex = 0;

        if (!allStories.length) {
            newsFeed.innerHTML = "<p>No news sources responded. Please try again.</p>";
            return;
        }

        if (currentMode !== "games") currentMode = "home";
        displayNextBatch();

    } catch (error) {
        console.error(error);
        newsFeed.innerHTML =
            "<p>Unable to load news. Check your internet connection.</p>";
    } finally {
        isLoading = false;
        updateLoadMoreButton();
    }
}

// DISPLAY NEXT BATCH
function displayNextBatch() {
    const batch = allStories.slice(nextStoryIndex, nextStoryIndex + BATCH_SIZE);
    if (!batch.length) return;

    nextStoryIndex += batch.length;

    if (currentMode === "home") {
        displayNews(batch, true);
    } else {
        renderCurrentFeed();
    }

    updateLoadMoreButton();
}

// LOAD MORE
function updateLoadMoreButton() {
    let button = document.getElementById("load-more-news");

    if (!button) {
        button = document.createElement("button");
        button.id = "load-more-news";
        button.style.cssText =
            "display:block;margin:25px auto;padding:13px 25px;background:#3984ff;color:white;border:none;border-radius:10px;cursor:pointer;";

        button.addEventListener("click", () => {
            if (!isLoading) displayNextBatch();
        });

        newsFeed.after(button);
    }

    button.disabled = nextStoryIndex >= allStories.length;
    button.textContent = button.disabled
        ? "You've reached the end of loaded news"
        : "Load More News ↓";
}

// DISPLAY NEWS
function displayNews(stories, append = false) {
    if (!append) newsFeed.innerHTML = "";

    if (!stories.length && !append) {
        newsFeed.innerHTML = "<p>No stories found.</p>";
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
                <span>${getTimeAgo(story.time)}</span>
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

// RENDER CURRENT FEED
function renderCurrentFeed() {
    if (currentMode === "games") return;

    if (currentMode === "bookmarks") {
        const saved = getBookmarks();

        displayNews(allStories.filter(story =>
            saved.some(item => String(item) === String(story.id))
        ));
    } else if (currentMode === "trending") {
        displayNews([...allStories].sort(
            (a, b) => (b.score || 0) - (a.score || 0)
        ));
    } else if (currentMode === "search") {
        displayNews(allStories.filter(story =>
            story.title.toLowerCase().includes(searchQuery) ||
            story.source.toLowerCase().includes(searchQuery) ||
            (story.by || "").toLowerCase().includes(searchQuery)
        ));
    } else {
        displayNews(allStories.slice(0, nextStoryIndex));
    }

    updateLoadMoreButton();
}

// INFINITE SCROLL
window.addEventListener("scroll", () => {
    const nearBottom =
        window.innerHeight + window.scrollY >=
        document.documentElement.scrollHeight - 700;

    if (
        nearBottom &&
        !isLoading &&
        nextStoryIndex < allStories.length &&
        currentMode === "home"
    ) {
        displayNextBatch();
    }
});

// SEARCH
if (searchInput) {
    searchInput.addEventListener("input", event => {
        searchQuery = event.target.value.toLowerCase().trim();

        if (currentMode === "games") {
            leaveGames();
            setActiveNav(document.querySelector("nav .nav-link"));
        }

        currentMode = "search";
        renderCurrentFeed();
    });
}

// SIDEBAR
document.querySelectorAll(".nav-link").forEach(link => {
    link.addEventListener("click", event => {
        event.preventDefault();

        const label = link.textContent.trim().toLowerCase();
        const wasInGames = currentMode === "games";

        if (label.includes("game")) {
            currentMode = "games";
        } else if (label.includes("home")) {
            currentMode = "home";
            if (searchInput) searchInput.value = "";
            searchQuery = "";
        } else if (label.includes("bookmark")) {
            currentMode = "bookmarks";
        } else if (label.includes("trending")) {
            currentMode = "trending";
        } else if (label.includes("explore")) {
            currentMode = "home";
        }

        setActiveNav(link);

        if (currentMode === "games") {
            showGames();
            return;
        }

        if (wasInGames) leaveGames();
        renderCurrentFeed();
    });
});

// GAMES SECTION
function setActiveNav(activeLink) {
    document.querySelectorAll("nav .nav-link").forEach(link => {
        link.classList.toggle("active", link === activeLink);
    });
}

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

// Per-game start / stop hooks
const GAME_RUNTIMES = {
    "dog-runner": {
        api: null,
        start() {
            const root = document.getElementById("dogRunner");
            if (!root) return;

            if (!this.api) {
                try {
                    this.api = initDogRunner(root);
                } catch (error) {
                    console.error("Dog Runner failed to start:", error);
                    return;
                }
                loadDogRunnerMusic().then(music => this.api?.setMusic(music));
            } else {
                this.api.resume();
            }
        },
        stop() {
            this.api?.suspend();
        }
    }
};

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

// The 6 MB soundtrack is only downloaded the first time the game is opened
let dogRunnerMusicPromise = null;

function loadDogRunnerMusic() {
    if (!dogRunnerMusicPromise) {
        dogRunnerMusicPromise = new Promise(resolve => {
            const script = document.createElement("script");
            script.src = "games/dog-runner-music.js";
            script.onload = () => {
                dogRunnerMusic = window.DOG_RUNNER_MUSIC || null;
                delete window.DOG_RUNNER_MUSIC;
                resolve(dogRunnerMusic);
            };
            script.onerror = () => resolve(null); // the game still works, just silent
            document.head.appendChild(script);
        });
    }

    return dogRunnerMusicPromise;
}

gamesView?.addEventListener("click", event => {
    const play = event.target.closest("[data-game-play]");
    if (play) return openGame(play.dataset.gamePlay);

    if (event.target.closest("[data-game-back]")) showGames();
});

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

// SAFE URL
function getSafeURL(url) {
    try {
        const parsed = new URL(url);

        if (parsed.protocol === "https:" || parsed.protocol === "http:") {
            return escapeHTML(parsed.href);
        }
    } catch {}

    return "";
}

// TIME
function getTimeAgo(timestamp) {
    if (!timestamp) return "Recently";

    const seconds = Math.floor(Date.now() / 1000) - timestamp;

    if (seconds < 60) return "Just now";
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;

    return `${Math.floor(seconds / 86400)}d ago`;
}

// HTML SAFETY
function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, character => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;"
    })[character]);
}

// START
loadNews();

setInterval(() => {
    if (currentMode === "home" && !isLoading) {
        loadNews();
    }
}, 300000);

/* ================================================================
   DOG RUNNER 3D  —  scoped game module
   Everything below lives inside initDogRunner(): none of the game's
   variables or functions are global, its listeners only act while the
   game is on screen, and its markup/CSS are scoped to #dogRunner.
   ================================================================ */
let dogRunnerMusic = null; // filled by games/dog-runner-music.js (loaded on demand)

function initDogRunner(root) {
"use strict";
const live=()=>root.isConnected&&root.getClientRects().length>0;
const gameKeys=e=>live()&&page==="gamePage"&&!/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName||"")&&!e.target.isContentEditable;
let MUSIC=dogRunnerMusic||{};
let render3DReady=false;
const $=id=>document.getElementById(id);
const canvas=$("game");let ctx=canvas.getContext("2d");const H=420,G=355;
let W=1100,VH=420,airJumps=0;
const isTouch=window.matchMedia("(pointer:coarse)").matches;
const STORE="dogRunnerUltimate_v1";
const defaults={coins:0,unlocked:["classic"],dog:"classic",world:"forest",scores:[],stats:{runs:0,totalKills:0,totalCoins:0,totalDistance:0,best:0,playFrames:0},upgrades:{health:0,magnet:0,coinBonus:0,rapidFire:0,dash:0},achievements:[],daily:null,lastReplay:[],settings:{music:true,sfx:true,speed:5,reducedMotion:false}};
let data;
try{data={...defaults,...JSON.parse(localStorage.getItem(STORE)||"{}")};}catch{data={...defaults};}
data.stats={...defaults.stats,...data.stats};data.upgrades={...defaults.upgrades,...data.upgrades};data.settings={...defaults.settings,...data.settings};
if(typeof data.settings.easy!=="boolean")data.settings.easy=isTouch;
const easy=()=>data.settings.easy;
data.levels={unlocked:1,stars:{},...data.levels};
data.xp=data.xp||0;data.bestM=data.bestM||0;
if(data.upgrades.health>0){let l=data.upgrades.health;data.coins+=250*l*(l+1)/2;data.upgrades.health=0;}data.hats=data.hats||["none"];data.hat=data.hat||"none";data.gift=data.gift||{date:"",streak:0};
let bark=0,ring=0,pops=[];
// length is in frames (60 = 1 second). gap / enemyGap: bigger = calmer
// 1000 levels in 100 chapters. t runs from 0 (level 1) to 1 (level 1000): difficulty always rises but never past the tested limit.
const LEVELS=(()=>{
 const worldsList=["forest","beach","desert","city","snow","candy","volcano","space"];
 const place={forest:"Woods",beach:"Shore",desert:"Dunes",city:"Streets",snow:"Peaks",candy:"Kingdom",volcano:"Crater",space:"Galaxy"};
 const adj=["Green","Sunny","Golden","Neon","Frozen","Sweet","Burning","Distant","Misty","Wild","Silent","Stormy","Crystal"];
 // each kind changes the feel: length, obstacle spacing, enemy spacing (bigger = calmer), coin spacing
 const KINDS=[["Warm-up",.9,1.1,1.15,1],["Coin Feast",1,1.08,1.2,.4],["Bird Storm",1,1.15,.82,1],["Obstacle Course",1,.93,1.45,1],["Boss Fight",1,1.2,1.6,1],["Sprint",.72,1,1.05,1],["Mixed Run",1,1,1,1],["Marathon",1.25,1.05,1.1,.8],["Expert Run",1.05,.94,.9,1],["Chapter Boss",1.05,1.2,1.6,1]];
 return Array.from({length:1000},(_,i)=>{
  const t=Math.sqrt(i/999),chapter=Math.floor(i/10),n=i%10,[kind,len,og,eg,cg]=KINDS[n],boss=(i+1)%5===0,world=worldsList[chapter%8];
  const types=i===0?[]:i===1?["bird"]:i<4?["bird","bat"]:i<8?["bird","drone"]:[["bird","bat","drone"],["bat","drone","ufo"],["bird","drone","ufo"],["bird","bat","drone","ufo"]][(i*7+chapter)%4];
  const sky=chapter<2?0:(chapter+n)%7; // 3 night, 4 rain, 5 fog
  const first=["Tap or swipe up to jump","Jump level with birds, then shoot","Watch for bats","Drones need 2 hits"][i];
  return{name:`${adj[(chapter*5+Math.floor(chapter/13))%adj.length]} ${place[world]} · ${kind}`,chapterName:`${adj[(chapter*5+Math.floor(chapter/13))%adj.length]} ${place[world]}`,kind,world,types,t,
   tip:first||(boss?"Defeat the boss to win":kind==="Coin Feast"?"Extra coins on this one":"Reach the finish"),
   speed:+(5+3.5*t).toFixed(2),length:Math.round((1500+2100*t)*len),gap:+(Math.max(.68,(1.25-.55*t)*og)).toFixed(2),enemyGap:+(Math.max(.7,(1.4-.65*t)*eg)).toFixed(2),coinGap:cg,
   boss:boss?Math.round(8+14*t):0,night:sky===3&&world!=="space",weather:world==="snow"?"Snow":sky===4&&["forest","city","beach"].includes(world)?"Rain":sky===5&&world!=="space"?"Fog":null};
 });
})();
// older saves: open the level after the last finished one
while(data.levels.unlocked<LEVELS.length&&data.levels.stars[data.levels.unlocked-1])data.levels.unlocked++;
let chapterPage=null;
function renderLevels(){const g=$("levelGrid"),last=Math.ceil(LEVELS.length/10)-1,current=Math.floor((Math.min(data.levels.unlocked,LEVELS.length)-1)/10);
 if(chapterPage===null)chapterPage=current;chapterPage=Math.max(0,Math.min(last,chapterPage));g.innerHTML="";
 const from=chapterPage*10,stars=Object.values(data.levels.stars),done=stars.length;
 $("levelTotal").textContent=`${done} / ${LEVELS.length} levels finished · ★ ${stars.reduce((a,b)=>a+b,0)}`;
 $("levelBar").style.width=100*done/LEVELS.length+"%";
 $("chapterTitle").textContent=`Chapter ${chapterPage+1} / ${last+1}: ${LEVELS[from].chapterName}`;
 $("chPrev").disabled=chapterPage===0;$("chNext").disabled=chapterPage===last;$("levelJump").value="";
 LEVELS.slice(from,from+10).forEach((l,k)=>{const i=from+k,open=i<data.levels.unlocked,st=data.levels.stars[i]||0,el=document.createElement("div");el.className="item";el.innerHTML=`<div class="emoji">${open?worlds.find(w=>w.id===l.world).emoji:"🔒"}</div><b>Level ${i+1}</b><p>${l.boss?"👹 ":""}${l.kind}${l.night?" · 🌙":""}${l.weather==="Rain"?" · 🌧️":l.weather==="Fog"?" · 🌫️":""}</p><p class="stars">${"★".repeat(st)}${"☆".repeat(3-st)}</p>`;const b=document.createElement("button");b.textContent=open?"Play":"Locked";b.disabled=!open;b.onclick=()=>startLevel(i);el.appendChild(b);g.appendChild(el);});}
function turnChapter(d){chapterPage+=d;renderLevels();}
function currentChapter(){chapterPage=null;renderLevels();}
function jumpLevel(){const n=parseInt($("levelJump").value,10);if(!(n>=1&&n<=LEVELS.length))return;chapterPage=Math.floor((n-1)/10);renderLevels();}
let level=0,won=false,hits=0,bossDone=false,earned=0;
const lv=()=>mode==="level"?LEVELS[level]:null;
const worldId=()=>lv()?lv().world:runWorld||data.world;
function startLevel(n){level=n;startGame("level");}
function completeLevel(){if(gameOver)return;won=true;let share=coinsSeen?coinsGot/coinsSeen:0,st=share>=.6?3:share>=.3?2:1;lastStars=st;let first=!data.levels.stars[level];earned=first?30+Math.min(level,50)*4+(level%10===9?100:0):10;data.levels.stars[level]=Math.max(st,data.levels.stars[level]||0);data.levels.unlocked=Math.max(data.levels.unlocked,Math.min(LEVELS.length,level+2));data.coins+=earned;finishRun();checkStars();$("nextBtn").hidden=level>=LEVELS.length-1;notice("LEVEL COMPLETE! "+"★".repeat(st)+" +"+earned+" coins");playTone(990,.3);}
function killBoss(){boss=null;bossShots=[];bossDone=true;score+=350;awardCoins(50);unlockAchievement("boss");notice("BOSS DEFEATED! +50 COINS");startMusic();}
function drawProgress(){let l=lv();if(!l)return;let p=Math.min(1,frame/l.length),y=H-VH+16,x=W/2-150;ctx.fillStyle="rgba(0,0,0,.55)";ctx.fillRect(x-10,y-8,320,46);ctx.fillStyle="#445";ctx.fillRect(x,y,300,10);ctx.fillStyle="#39ff14";ctx.fillRect(x,y,300*p,10);ctx.fillStyle="white";ctx.font="bold 18px Arial";ctx.textAlign="center";ctx.fillText(`LEVEL ${level+1} · ${p>=1&&l.boss&&!bossDone?"BEAT THE BOSS":Math.floor(meters)+" m · "+Math.floor(p*100)+"% 🏁"}`,W/2,y+31);ctx.textAlign="left";}
const dogs=[
 {id:"dalmatian",pack:1,name:"Dalmatian",cost:150,color:"#f4f4f4",ability:"Combos last longer"},
 {id:"corgi",pack:1,name:"Corgi",cost:260,color:"#e8943a",ability:"Smaller hitbox"},
 {id:"poodle",pack:1,name:"Poodle",cost:380,color:"#f7b6d9",ability:"One extra air jump"},
 {id:"pirate",pack:1,name:"Pirate",cost:450,color:"#7a4a2b",ability:"Treasure chests pay double"},
 {id:"astro",pack:1,name:"Astro",cost:600,color:"#dfe6ee",ability:"Floats down slowly"},
 {id:"zombie",pack:1,name:"Zombie",cost:750,color:"#7fae5a",ability:"Finds treasure chests more often"},
 {id:"rainbow",pack:1,name:"Rainbow",cost:900,color:"#ff5fa8",ability:"Power-ups last 50% longer"},
 {id:"dragon",pack:1,name:"Dragon Pup",cost:1500,color:"#2fae8f",ability:"Shots pierce through enemies"},
 {id:"husky",name:"Husky",emoji:"🐺",cost:600,color:"#aebccb",ability:"Starts each run with a shield"},
 {id:"hero",name:"Super Dog",emoji:"🦸",cost:1200,color:"#d9362f",ability:"Super Bark charges 50% faster"},
 {id:"classic",name:"Classic",emoji:"🐶",cost:0,color:"#b87935",ability:"Balanced runner"},
 {id:"ninja",name:"Ninja",emoji:"🥷",cost:100,color:"#252525",ability:"Longer air dash"},
 {id:"robot",name:"Robot",emoji:"🤖",cost:220,color:"#8c9ba8",ability:"Faster shooting"},
 {id:"fire",name:"Fire",emoji:"🐕‍🔥",cost:350,color:"#ff5b22",ability:"Extra combo points"},
 {id:"police",name:"Police",emoji:"🚔",cost:500,color:"#2356a8",ability:"Coin magnet for the first 15 seconds"},
 {id:"gold",name:"Golden",emoji:"🐕",cost:900,color:"#ffd700",ability:"More coins"}
];
const worlds=[
 {id:"beach",name:"Beach",emoji:"🏖️",sky:"#7fe0f5",ground:"#e8cf8a",detail:"#c9a95e"},
 {id:"candy",name:"Candy Land",emoji:"🍭",sky:"#ffc6e5",ground:"#b5739d",detail:"#fff0f8"},
 {id:"forest",name:"Forest",emoji:"🌲",sky:"#8ed6ff",ground:"#4caf50",detail:"#287c32"},
 {id:"desert",name:"Desert",emoji:"🏜️",sky:"#ffc36b",ground:"#c99a46",detail:"#a87828"},
 {id:"city",name:"City",emoji:"🏙️",sky:"#8797ad",ground:"#555b65",detail:"#353b43"},
 {id:"snow",name:"Snow",emoji:"❄️",sky:"#c9eaff",ground:"#edf5ff",detail:"#a8c7dd"},
 {id:"volcano",name:"Volcano",emoji:"🌋",sky:"#593b54",ground:"#45333b",detail:"#ff6b24"},
 {id:"space",name:"Space",emoji:"🚀",sky:"#11152e",ground:"#30334d",detail:"#777cff"}
];
const upgrades=[
 {id:"magnet",name:"Coin magnet",emoji:"🧲",cost:180,desc:"Coins are attracted from farther away."},
 {id:"coinBonus",name:"Coin bonus",emoji:"💰",cost:300,desc:"Earn an extra coin for each pickup."},
 {id:"rapidFire",name:"Rapid fire",emoji:"🔫",cost:260,desc:"Shoot more frequently."},
 {id:"dash",name:"Dash training",emoji:"💨",cost:220,desc:"Make your air dash last longer."}
];
let page="home",dog,obstacles=[],enemies=[],bullets=[],coins=[],powerups=[],particles=[],boss=null,bossShots=[];
let score=0,kills=0,runCoins=0,frame=0,speed=5,paused=true,gameOver=false,shooting=false,sliding=false;
let jumpBuffer=0,coyote=0,combo=0,comboTimer=0,shield=0,rapid=0,boost=0,magnet=0,double=0,slow=0,dash=0,extraHit=0;
let nextObstacle=170,nextEnemy=100,nextCoin=180,nextPower=500,nextBoss=1400,lastShot=-99,mode="classic",modeTimer=0,bossHP=0,shake=0;
let noticeTimer=0,weather="Clear",night=false,worldIndex=0,recording=[],replay=[],ghostIndex=0;
let audioCtx=null,musicTimer=null,musicNote=0;
const today=()=>new Date().toDateString();
const HATS=[["none","No outfit","🚫",0],["cap","Red cap","🧢",80],["party","Party hat","🥳",120],["shades","Cool shades","🕶️",150],["cape","Hero cape","🦸",250],["crown","Royal crown","👑",400]];
function renderStyle(){$("styleCoins").textContent=data.coins;let g=$("styleGrid");g.innerHTML="";HATS.forEach(([id,name,emoji,cost])=>{let owned=data.hats.includes(id),el=document.createElement("div");el.className="item";el.innerHTML=`<div class="emoji">${emoji}</div><b>${name}</b><p>${owned?"Owned":cost+" coins"}</p>`;let b=document.createElement("button");b.textContent=data.hat===id?"Wearing":owned?"Wear":"Buy";b.disabled=data.hat===id||(!owned&&data.coins<cost);b.onclick=()=>{if(!owned){data.coins-=cost;data.hats.push(id);}data.hat=id;save();renderStyle();};el.appendChild(b);g.appendChild(el);});}
function drawBreed(c){let x=dog.x,y=dog.y+(sliding?22:0),id=data.dog,r=(col,a,b,w,h)=>{ctx.fillStyle=col;ctx.fillRect(x+a,y+b,w,h);},o=(col,a,b,rad)=>{ctx.fillStyle=col;ctx.beginPath();ctx.arc(x+a,y+b,rad,0,Math.PI*2);ctx.fill();};
 if(id==="dalmatian")[[22,30,5],[40,45,4],[55,30,4],[62,12,5],[30,55,3]].forEach(p=>o("#1c1c1c",...p));
 if(id==="corgi"){r("#fff",16,45,48,12);r("#fff",68,22,16,18);r("#e8943a",54,-14,9,12);r("#e8943a",72,-9,9,11);}
 if(id==="poodle")[[60,0,12],[10,18,9],[25,22,11],[42,22,11],[25,62,7],[58,62,7]].forEach(p=>o("#fff0f8",...p));
 if(id==="pirate"){r("#111",50,-6,38,9);r("#111",58,-14,22,9);r("#fff",66,-11,6,5);r("#111",70,11,12,10);}
 if(id==="astro"){ctx.strokeStyle="#4fc3ff";ctx.lineWidth=3;ctx.beginPath();ctx.arc(x+68,y+17,29,0,Math.PI*2);ctx.stroke();ctx.lineWidth=1;r("#ff7043",14,16,26,14);}
 if(id==="zombie"){r("#4d6b35",28,26,14,12);r("#222",36,24,2,16);r("#ff2d2d",73,14,6,6);r("#f1f1d0",76,32,4,7);}
 if(id==="rainbow")["#ff3b3b","#ffe600","#33d6ff"].forEach((col,i)=>r(col,-22,24+i*9,20,6));
 if(id==="dragon"){ctx.fillStyle="#ffb02e";let f=Math.sin(frame*.25)*9;ctx.beginPath();ctx.moveTo(x+45,y+27);ctx.lineTo(x+5,y-14+f);ctx.lineTo(x+25,y+24);ctx.fill();[20,32,44].forEach(a=>r("#ffe066",a,16,7,7));}}
function dogPreview(id){let cv=document.createElement("canvas");cv.width=130;cv.height=105;cv.className="preview";let keep=[ctx,dog,data.dog,shield,sliding];ctx=cv.getContext("2d");dog={x:22,y:28,w:85,h:65};data.dog=id;shield=0;sliding=false;drawDog();[ctx,dog,data.dog,shield,sliding]=keep;return cv;}
let revived=false,fever=0,streak=0,nextChest=600,seenKills=0,seenCoins=0,summary="";
function maxAir(){return(easy()?1:0)+(data.dog==="poodle"?1:0);}
const QUESTS={coins:["Collect {n} coins",25],kills:["Defeat {n} flying enemies",6],jumps:["Jump (×{n})",40],chests:["Open {n} treasure chests",2],fever:["Start Fever (×{n})",1],barks:["Use Super Bark (×{n})",2]};
function newQuest(tier,skip){let keys=Object.keys(QUESTS).filter(k=>!skip.includes(k)),type=keys[Math.floor(Math.random()*keys.length)],target=Math.round(QUESTS[type][1]*(1+Math.min(tier,10)*.4));return{type,target,progress:0,tier,reward:40+Math.min(tier,10)*15};}
function initQuests(){data.quests=data.quests||[];while(data.quests.length<3)data.quests.push(newQuest(0,data.quests.map(q=>q.type)));}
const questText=q=>QUESTS[q.type][0].replace("{n}",q.target);
function track(type,n){if(!data.quests)return;data.quests.forEach((q,i)=>{if(q.type!==type)return;q.progress+=n;if(q.progress>=q.target){data.coins+=q.reward;notice(`✅ MISSION DONE! +${q.reward} coins`);playTone(880,.2);data.quests[i]=newQuest(q.tier+1,data.quests.map(x=>x.type));save();}});}
function renderQuests(){$("questList").innerHTML=data.quests.map(q=>`<p><b>${questText(q)}</b> — ${q.progress} / ${q.target} · 🪙 ${q.reward}</p><div class="bar"><span style="width:${100*q.progress/q.target}%"></span></div>`).join("");}
const rankOf=xp=>Math.floor(Math.sqrt(xp/150))+1;
function endRewards(){let m=Math.floor(meters),record=m>data.bestM;if(record)data.bestM=m;let old=data.xp||0,gain=Math.round(score/10)+kills*5,before=rankOf(old);data.xp=old+gain;let now=rankOf(data.xp),bonus=0;for(let r=before+1;r<=now;r++)bonus+=r*40;data.coins+=bonus;let best=data.stats.best||0,sc=Math.floor(score);
 let line=now>before?`🎖️ RANK UP! Rank ${now} · +${bonus} coins`:`+${gain} XP · ${150*now*now-data.xp} XP to rank ${now+1}`;
 let goal=mode==="level"?"":sc>best?"🎉 NEW BEST SCORE!":best-sc<=best*.25?`Only ${best-sc+1} points to beat your best!`:"";summary=[line,`📏 ${m} m`+(mode==="level"?"":record?" · NEW DISTANCE RECORD!":` · record ${data.bestM} m`),goal].filter(Boolean);}
function startFever(){fever=360;streak=0;track("fever",1);notice("🔥 FEVER! Unstoppable + double coins");playTone(1100,.3);}
function updateHooks(){if(fever>0){fever--;if(fever%80===0)spawnCoinLine();if(!fever)dog.hit=90;}if(frame>=nextChest){powerups.push({lane:rndLane(),x:far()+20,y:G-34,w:38,h:34,type:"chest"});nextChest=frame+random(900,1500)*(data.dog==="zombie"?.6:1);}if(kills>seenKills)track("kills",kills-seenKills);seenKills=kills;}
function openChest(){let n=Math.floor(random(10,41))*(data.dog==="pirate"?2:1);awardCoins(n);track("chests",1);popText(`+${n} 🪙`,dog.x+60,dog.y-20);notice(`🎁 TREASURE! +${n} coins`);playTone(980,.2);}
function drawHooks(){if(fever>0){ctx.strokeStyle=`hsl(${(frame*12)%360},100%,55%)`;ctx.lineWidth=12;ctx.strokeRect(6,H-VH+6,W-12,VH-12);ctx.lineWidth=1;}ctx.font="bold 18px Arial";ctx.fillStyle="rgba(0,0,0,.6)";ctx.fillRect(14,G+24,190,28);ctx.fillStyle=fever>0?"#ffe600":"#fff";ctx.fillText(fever>0?`🔥 FEVER ${Math.ceil(fever/60)}s`:`🔥 Fever ${streak}/15 coins`,24,G+44);}
function drawHat(){let x=dog.x,y=dog.y+(sliding?22:0),r=(c,a,b,w,h)=>{ctx.fillStyle=c;ctx.fillRect(x+a,y+b,w,h);},tri=(c,p)=>{ctx.fillStyle=c;ctx.beginPath();p.forEach((q,i)=>ctx[i?"lineTo":"moveTo"](x+q[0],y+q[1]));ctx.fill();};
 if(data.hat==="cap"){r("#e53935",54,-9,28,13);r("#e53935",78,0,16,5);}
 if(data.hat==="party"){tri("#ff4fa3",[[55,3],[69,-30],[83,3]]);r("#ffe600",65,-34,8,8);}
 if(data.hat==="shades"){r("#111",62,12,26,9);r("#fff",65,14,5,3);}
 if(data.hat==="cape"){tri("#c62828",[[52,22],[-18,14+Math.sin(frame*.3)*7],[8,50]]);}
 if(data.hat==="crown"){tri("#ffd700",[[54,3],[54,-18],[61,-8],[68,-22],[75,-8],[82,-18],[82,3]]);}}
function addBark(n){bark=Math.min(100,bark+n*(data.dog==="hero"?1.5:1));}
function superBark(){if(paused||gameOver||bark<100)return;bark=0;ring=30;dog.hit=Math.max(dog.hit,60);kills+=enemies.length;enemies.forEach(e=>burst(e.x,e.y));obstacles.forEach(o=>burst(o.x,o.y));enemies=[];obstacles=[];bossShots=[];if(boss){boss.hp-=4;if(boss.hp<=0)killBoss();}unlockAchievement("bark");track("barks",1);notice("📣 SUPER BARK!");playTone(160,.35);updateBark();startMusic();}
function updateBark(){let b=$("barkBtn");b.textContent=bark>=100?"📣 BARK":"📣 "+Math.floor(bark)+"%";b.classList.toggle("ready",bark>=100);}
function popText(t,x,y){if(!data.settings.reducedMotion)pops.push({t,x,y,life:40});}
function drawEffects(){if(ring>0){ctx.strokeStyle=`rgba(255,230,0,${ring/30})`;ctx.lineWidth=10;ctx.beginPath();ctx.arc(dog.x+45,dog.y+30,(31-ring)*38,0,Math.PI*2);ctx.stroke();ctx.lineWidth=1;}ctx.font="bold 20px Arial";ctx.fillStyle="#fff";ctx.strokeStyle="#000";ctx.lineWidth=3;pops.forEach(p=>{ctx.strokeText(p.t,p.x,p.y);ctx.fillText(p.t,p.x,p.y);});ctx.lineWidth=1;}
function drawClouds(){if(worldId()==="space")return;ctx.fillStyle="rgba(255,255,255,.55)";for(let i=0;i<6;i++){let x=(((i*230-frame*.12)%(W+200))+W+200)%(W+200)-100,y=45+(i%3)*34;ctx.beginPath();ctx.arc(x,y,18,0,Math.PI*2);ctx.arc(x+22,y-8,24,0,Math.PI*2);ctx.arc(x+47,y,17,0,Math.PI*2);ctx.fill();}}
function giftAmount(streak){return 50+10*Math.min(streak-1,6);}
function nextStreak(){return data.gift.date===new Date(Date.now()-864e5).toDateString()?data.gift.streak+1:1;}
function refreshGift(){let b=$("giftBtn"),done=data.gift.date===today();b.disabled=done;b.textContent=done?`🎁 Gift claimed · ${data.gift.streak}-day streak`:`🎁 Claim daily gift: +${giftAmount(nextStreak())} coins`;}
function claimGift(){if(data.gift.date===today())return;let n=nextStreak();data.coins+=giftAmount(n);data.gift={date:today(),streak:n};save();refreshGift();playTone(990,.25);}
function checkStars(){let v=Object.values(data.levels.stars);if(v.reduce((a,b)=>a+b,0)>=15)unlockAchievement("stars15");if(v.length>=100)unlockAchievement("lv100");if(v.length>=500)unlockAchievement("lv500");if(v.length>=LEVELS.length)unlockAchievement("champion");}

function save(){localStorage.setItem(STORE,JSON.stringify(data));refreshHeader();}
function openPage(id){document.querySelectorAll(".page").forEach(p=>p.classList.remove("active"));$(id).classList.add("active");page=id;root.classList.toggle("playing",id==="gamePage");document.body.classList.toggle("dr-lock",isTouch&&id==="gamePage"&&live());if(id==="levels")currentChapter();if(id==="style")renderStyle();if(id==="home"){refreshGift();setTimeout(refreshHero,0);}setTimeout(startMusic,0);if(id==="scores")renderScores();if(id==="dogs")renderDogs();if(id==="worlds")renderWorlds();if(id==="shop")renderShop();if(id==="missions")renderMissions();if(id==="stats")renderStats();}
function refreshHeader(){$("homeCoins").textContent=data.coins;$("homeLevel").textContent=rankOf(data.xp||0);$("homeBest").textContent=data.stats.best||0;}
function goHome(){paused=true;shooting=false;stopMusic();openPage("home");}
function notice(t){$("notice").textContent=t;noticeTimer=170;}
function refreshScoreUI(){$("score").textContent=Math.floor(score);$("kills").textContent=kills;$("runCoins").textContent=runCoins;$("combo").textContent="x"+Math.min(6,1+Math.floor(combo/3));$("hearts").textContent="📏 "+Math.floor(meters)+" m";}
function renderScores(){let l=$("scoreList");l.innerHTML="";if(!data.scores.length){l.innerHTML="<li>No scores yet — play your first run!</li>";return;}data.scores.slice(0,10).forEach((s,i)=>{let li=document.createElement("li");li.textContent=`#${i+1}  ${s.score} points — ${s.mode} — ${s.date}`;l.appendChild(li);});}
function renderDogs(){$("dogCoins").textContent=data.coins;let g=$("dogGrid");g.innerHTML="";[...dogs].sort((a,b)=>(b.pack||0)-(a.pack||0)||a.cost-b.cost).forEach(d=>{let owned=data.unlocked.includes(d.id),selected=data.dog===d.id;let el=document.createElement("div");el.className="item";el.innerHTML=`${d.pack?'<span class="new">NEW PACK</span><br>':""}<b>${d.name}</b><p>${d.ability}</p><p>${d.cost} coins</p>`;let b=document.createElement("button");b.textContent=selected?"Selected":owned?"Select":"Unlock";b.disabled=selected;b.onclick=()=>{if(owned)data.dog=d.id;else if(data.coins>=d.cost){data.coins-=d.cost;data.unlocked.push(d.id);data.dog=d.id;}else{alert("Not enough coins yet.");return;}save();renderDogs();};el.prepend(dogPreview(d.id));el.appendChild(b);g.appendChild(el);});}
function renderWorlds(){let g=$("worldGrid");g.innerHTML="";worlds.forEach(w=>{let el=document.createElement("div");el.className="item";el.innerHTML=`<div class="emoji">${w.emoji}</div><b>${w.name}</b><p>${data.world===w.id?"Currently selected":"Choose this world"}</p>`;let b=document.createElement("button");b.textContent=data.world===w.id?"Selected":"Select";b.disabled=data.world===w.id;b.onclick=()=>{data.world=w.id;save();renderWorlds();};el.appendChild(b);g.appendChild(el);});}
function renderShop(){$("shopCoins").textContent=data.coins;let g=$("upgradeGrid");g.innerHTML="";upgrades.forEach(u=>{let level=data.upgrades[u.id]||0,el=document.createElement("div");el.className="item";el.innerHTML=`<div class="emoji">${u.emoji}</div><b>${u.name}</b><p>${u.desc}</p><p>Level ${level} · ${u.cost*(level+1)} coins</p>`;let b=document.createElement("button");b.textContent="Upgrade";b.disabled=data.coins<u.cost*(level+1);b.onclick=()=>{let cost=u.cost*(level+1);if(data.coins>=cost){data.coins-=cost;data.upgrades[u.id]++;save();renderShop();}};el.appendChild(b);g.appendChild(el);});}
const achievements=[["firstRun","First steps","Play your first game",1],["score1000","Rising star","Reach 1,000 score in one run",1000],["killer","Bird hunter","Defeat 25 enemies total",25],["collector","Treasure hunter","Collect 100 coins total",100],["boss","Boss breaker","Defeat a boss",1],["marathon","Marathon runner","Travel 10,000 distance",10000],["bark","Big voice","Use Super Bark",1],["stars15","Star collector","Earn 15 level stars",15],["champion","Champion","Complete all 1000 levels",1000],["lv100","Century","Finish 100 levels",100],["lv500","Halfway hero","Finish 500 levels",500]];
function renderMissions(){renderQuests();let c=getDaily();$("dailyLabel").textContent=c.label;$("dailyBar").style.width=Math.min(100,c.progress/c.target*100)+"%";$("dailyStatus").textContent=c.done?"Completed! Reward claimed.":`${Math.min(c.progress,c.target)} / ${c.target} — reward: 100 coins`;let l=$("achievementList");l.innerHTML="";achievements.forEach(a=>{let done=data.achievements.includes(a[0]);let li=document.createElement("p");li.textContent=(done?"✅ ":"🔒 ")+a[1]+" — "+a[2];l.appendChild(li);});}
function renderStats(){let s=data.stats;$("statsPanel").innerHTML=`<p>Longest run: <b>${data.bestM} m</b></p><p>Runs played: <b>${s.runs}</b></p><p>Best score: <b>${s.best}</b></p><p>Total kills: <b>${s.totalKills}</b></p><p>Total coins collected: <b>${s.totalCoins}</b></p><p>Total distance: <b>${Math.floor(s.totalDistance)}</b></p><p>Total play time: <b>${Math.floor(s.playFrames/60)} seconds</b></p>`;}
function getDaily(){let d=data.daily;if(!d||d.date!==today()){let choices=[{type:"score",target:600,label:"Reach 600 score"},{type:"kills",target:12,label:"Defeat 12 enemies"},{type:"coins",target:20,label:"Collect 20 coins"},{type:"survive",target:900,label:"Survive 900 frames"}];let c=choices[Math.floor(Math.random()*choices.length)];d={date:today(),...c,progress:0,done:false};data.daily=d;save();}return d;}
function checkDaily(){let d=getDaily();d.progress=d.type==="score"?score:d.type==="kills"?kills:d.type==="coins"?runCoins:frame;if(!d.done&&d.progress>=d.target){d.done=true;data.coins+=100;notice("DAILY CHALLENGE COMPLETE! +100 COINS");save();}if(frame%30===0)save();}
function unlockAchievement(id){if(!data.achievements.includes(id)){data.achievements.push(id);notice("🏆 ACHIEVEMENT UNLOCKED!");save();}}
function awardCoins(n){track("coins",n);runCoins+=n;data.coins+=n;data.stats.totalCoins+=n;save();}
function startGame(m){mode=m;openPage("gamePage");resetRun();music();}
function resetRun(){stopMusic();dog={x:110,y:G-65,w:85,h:65,vy:0,ground:true,slide:0,dash:0,hit:0};obstacles=[];enemies=[];bullets=[];coins=[];powerups=[];particles=[];boss=null;bossShots=[];score=0;kills=0;runCoins=0;frame=0;lastShot=-99;speed=Number($("speed").value||data.settings.speed||5);nextObstacle=170;nextEnemy=100;nextCoin=180;nextPower=500;nextBoss=mode==="boss"?200:1400;combo=0;comboTimer=0;shield=0;rapid=0;boost=0;double=0;slow=0;dash=0;extraHit=0;meters=0;bossAt=800;bossCount=0;zone=0;coinsSeen=0;coinsGot=0;funReset();if(data.dog==="police")magnet=900;else magnet=0;airJumps=maxAir();back=wantsBack();dog.lane=0;dog.lx=0;slideT=0;safeLane=0;root.classList.toggle("back3d",back);revived=false;fever=0;streak=0;nextChest=600;patternBag=[];plan=null;seenKills=0;seenCoins=0;bark=0;ring=0;pops=[];if(data.dog==="husky")shield=600;updateBark();won=false;hits=0;bossDone=false;$("nextBtn").hidden=true;setHint();if(lv()){let l=lv();speed=l.speed;weather=l.weather||"Clear";night=l.night;nextEnemy=l.types.length?150:1e9;nextBoss=l.boss?Math.floor(l.length*.45):1e9;}else{weather="Clear";night=false;}paused=false;gameOver=false;shooting=false;sliding=false;modeTimer=mode==="time"?3600:0;recording=[];replay=(data.lastReplay||[]).slice();ghostIndex=0;$("endControls").hidden=true;$("pauseBtn").textContent="Ⅱ";$("modeLabel").textContent=mode.toUpperCase();root.classList.remove("over");if(back){nextObstacle=40;if(nextEnemy<1e8)nextEnemy=90;nextCoin=20;}fitView();notice(lv()?lv().name+" — "+lv().tip:"GO!");refreshScoreUI();startMusic();}
function togglePause(){if(gameOver)return;paused=!paused;shooting=false;$("pauseBtn").textContent=paused?"▶":"Ⅱ";if(paused)stopMusic();else startMusic();}
function jump(){if(paused||gameOver||jet>0)return;if(!dog.ground&&coyote===0&&airJumps>0){airJumps--;track("jumps",1);dog.vy=-15;playTone(520,.06);return;}if(slideT){slideT=0;sliding=false;}jumpBuffer=9;tryJump();}
function tryJump(){if(jumpBuffer>0&&coyote>0){track("jumps",1);dog.vy=-18;dog.ground=false;jumpBuffer=0;coyote=0;playTone(420,.06);}}
function slide(v){sliding=v;if(v&&!paused&&!gameOver)dog.slide=22;}
function airDash(){if(paused||gameOver||dog.ground||dash>0)return;dash=(data.dog==="ninja"?24:16)+(data.upgrades.dash||0)*3;dog.vy=0;playTone(600,.08);}
function shootStart(e){if(e)e.preventDefault();if(paused||gameOver)return;shooting=true;shoot();}
function shootStop(){shooting=false;}
function shoot(){let delay=rapid>0?2:Math.max(2,(data.dog==="robot"?3:5)-(data.upgrades.rapidFire||0));if(frame-lastShot<delay||paused||gameOver)return;bullets.push({lane:back?Math.round(dog.lx):0,x:dog.x+75,y:dog.y+27,w:20,h:7});lastShot=frame;playTone(750,.025);}
document.addEventListener("keydown",e=>{if(!gameKeys(e))return;if(["Space","ArrowUp","ArrowDown"].includes(e.code))e.preventDefault();if((e.code==="Space"||e.code==="ArrowUp")&&!e.repeat)jump();if(e.code==="ArrowDown"&&!back)slide(true);if(e.code==="KeyW"&&!e.repeat)shootStart(e);if(e.code==="ShiftLeft"&&!e.repeat)airDash();if(e.code==="KeyE"&&!e.repeat)superBark();if(e.code==="KeyP")togglePause();if(e.code==="Enter"&&gameOver)resetRun();});
document.addEventListener("keydown",e=>{if(!back||!gameKeys(e))return;if(e.code==="ArrowLeft"||e.code==="KeyA"){e.preventDefault();moveLane(-1);}if(e.code==="ArrowRight"||e.code==="KeyD"){e.preventDefault();moveLane(1);}if((e.code==="ArrowDown"||e.code==="KeyS")&&!e.repeat)duck();});
document.addEventListener("keyup",e=>{if(e.code==="ArrowDown"&&!back)slide(false);if(e.code==="KeyW")shootStop();});
window.addEventListener("blur",()=>autoPause());
$("speed").addEventListener("input",e=>{$("speedValue").textContent=e.target.value;speed=Number(e.target.value);});
function saveSettings(){data.settings={view:data.settings.view,flat:data.settings.flat,easy:data.settings.easy,music:$("setMusic").checked,sfx:$("setSfx").checked,speed:Number($("setSpeed").value),reducedMotion:$("reducedMotion").checked};$("musicToggle").checked=data.settings.music;$("sfxToggle").checked=data.settings.sfx;$("speed").value=data.settings.speed;$("speedValue").textContent=data.settings.speed;save();startMusic();notice("Settings saved");}
function playTone(freq,duration){if(!$("sfxToggle").checked||!data.settings.sfx)return;try{audioCtx=audioCtx||new(window.AudioContext||window.webkitAudioContext)();let o=audioCtx.createOscillator(),g=audioCtx.createGain();o.frequency.value=freq;o.connect(g);g.connect(audioCtx.destination);g.gain.setValueAtTime(.045,audioCtx.currentTime);g.gain.exponentialRampToValueAtTime(.001,audioCtx.currentTime+duration);o.start();o.stop(audioCtx.currentTime+duration);}catch{}}
let musicSrc=null,musicName=null,audioReady=false;const buffers={};
/* ---- behind view: three lanes. In the side view every lane stays 0. ---- */
let back=false,slideT=0,safeLane=0;
const FAR=1150;
const wantsBack=()=>!!render3DReady&&data.settings.flat!==true&&data.settings.view!=="side";
const far=()=>back?FAR:W;
const rndLane=()=>back?Math.floor(Math.random()*3)-1:0;
const laneOf=o=>o.lane||0;
const sameLane=(a,b)=>!back||Math.abs(a-b)<.5;
function moveLane(d){if(!back||paused||gameOver)return;let to=Math.max(-1,Math.min(1,dog.lane+d));if(to===dog.lane)return;const from=dog.lane;
 // a truck alongside blocks the move instead of costing a heart
 if(jet<=0&&obstacles.some(o=>o.type==="wall"&&laneOf(o)===to&&o.x<dog.x+90&&o.x+o.w>dog.x+5))return;dog.lane=to;playTone(330,.04);if(jet<=0&&obstacles.some(o=>laneOf(o)===from&&eta(o.x,speed*(easy()?.72:1))>0&&eta(o.x,speed*(easy()?.72:1))<17))closeCall();}
function duck(){if(paused||gameOver||jet>0)return;slideT=48;sliding=true;if(!dog.ground)dog.vy=Math.max(dog.vy,13);playTone(260,.05);}
function laneStep(){if(slideT>0&&--slideT===0)sliding=false;dog.lx+=Math.max(-.14,Math.min(.14,dog.lane-dog.lx));
 if(!back)return;
 if(magnet>0||data.upgrades.magnet>0)coins.forEach(c=>{if(Math.abs(c.x-dog.x)<(magnet>0?300:170))c.lane=laneOf(c)+Math.max(-.08,Math.min(.08,dog.lx-laneOf(c)));});
 if(boss){if(frame%170===0)boss.lane=rndLane();boss.lx+=Math.max(-.04,Math.min(.04,boss.lane-boss.lx));}}
// Each row keeps one "safe" lane (never a truck) that moves at most one lane from the last row.
function spawnRows(dxs,type){const tier=tierNow(),first=lv()&&level===0;
 dxs.forEach(dx=>{safeLane=Math.max(-1,Math.min(1,safeLane+Math.floor(Math.random()*3)-1));let placed=0;
  const bars=lv()?level>=2:meters>=150,walls=lv()?!first:meters>=300;
  [-1,0,1].forEach(l=>{const safe=l===safeLane;if(Math.random()>(safe?.45:.4+.4*tier))return;
   let t=!safe&&walls&&Math.random()<.55?"wall":bars&&Math.random()<.25?"bar":type;spawnObstacle(dx,t,l);placed++;});
  if(!placed)spawnObstacle(dx,type,safeLane);});}
let meters=0,bossAt=800,bossCount=0,zone=0,coinsSeen=0,coinsGot=0,lastStars=1;
// 0 at the start, about 0.5 at 800 m, 0.9 at 2750 m. It levels off, so speed never runs away.
const ramp=()=>1-Math.exp(-meters*(mode==="survival"?1.5:1)/1200);
const tierNow=()=>lv()?lv().t:Math.min(1,meters*(mode==="survival"?1.5:1)/2500);
const ZONES=[[150,"Striped barriers ahead"],[200,"Birds incoming"],[300,"Trucks on the road"],[600,"Bats join in"],[1000,"Drones: 2 hits"],[1500,"UFO territory: 3 hits"],[2500,"Expert distance"],[4000,"Legend distance"]];
function distanceStep(){if(lv()){let l=lv();speed=l.speed*(.9+.18*Math.min(1,frame/l.length));}else speed=5+4*ramp();
 meters+=speed*(slow>0?.55:1)*(easy()?.72:1)/30;
 if(!lv()&&zone<ZONES.length&&meters>=ZONES[zone][0]){let[at,t]=ZONES[zone++];if(back||!/Truck|barrier/.test(t)){notice(`📏 ${at} m — ${t}`);playTone(700,.12);}}
 if(frame%6===0)$("hearts").textContent="📏 "+Math.floor(meters)+" m";}
const enemyPool=()=>mode==="boss"?["bird","drone","bat"]:meters<200?[]:meters<600?["bird"]:meters<1000?["bird","bat"]:meters<1500?["bird","bat","drone"]:["bird","bat","drone","ufo"];
/* ---- fun pack: jetpack, close calls, zone changes, banners, crash tumble, home hero ---- */
let jet=0,jetLane=0,runWorld=null,nextZone=500,zoneNo=1,banners=[],crashAt=-1e9,closeAt=-999;
const SKY_Y=100,TOUR=["forest","desert","city","snow","beach","volcano","candy","space"];
const crashing=()=>performance.now()-crashAt<950;
function banner(text,sub,color="#ffe600"){banners=[{text,sub,color,start:frame}];}
function funReset(){jet=0;runWorld=null;nextZone=500;zoneNo=1;banners=[];crashAt=-1e9;closeAt=-999;root.classList.remove("crashing");}
function startJet(){jet=420;jetLane=Math.round(dog.lx);slideT=0;sliding=false;banner("🚀 JETPACK!","Fly high and grab the sky coins","#ffb02e");playTone(520,.4);
 for(let x=360;x<far();x+=55)skyCoin(x);}
function skyCoin(x){if(back&&Math.random()<.08)jetLane=Math.max(-1,Math.min(1,jetLane+(Math.random()<.5?-1:1)));coins.push({lane:back?jetLane:0,x,y:SKY_Y+20,w:19,h:19,sky:true});}
function closeCall(){if(frame-closeAt<40)return;closeAt=frame;addCombo(40);popText("CLOSE CALL! +40",dog.x+70,dog.y-30);playTone(1250,.09);}
function funStep(){
 if(jet>0){jet--;dog.y+=(SKY_Y-dog.y)*.12;dog.vy=0;dog.ground=false;coyote=0;if(jet%15===0&&jet>130)skyCoin(far());
  if(!jet){dog.hit=150;coins=coins.filter(c=>!c.sky);banner("LANDING","Safe for a moment","#8affff");}}
 if(!lv()&&meters>=nextZone){nextZone+=500;zoneNo++;const start=Math.max(0,TOUR.indexOf(data.world));runWorld=TOUR[(start+zoneNo-1)%TOUR.length];const bonus=Math.min(100,zoneNo*10);data.coins+=bonus;runCoins+=bonus;
  banner(`ZONE ${zoneNo}: ${worlds.find(w=>w.id===runWorld).name.toUpperCase()}`,`+${bonus} bonus coins`,"#39ff14");playTone(880,.25);startMusic();}
 if(combo>0&&combo%10===0&&combo!==funStep.last){banner(combo>=30?"UNSTOPPABLE!":combo>=20?"AMAZING!":"GREAT RUN!",`${combo} combo`,"#ff6fae");}funStep.last=combo;}
function crash(){crashAt=performance.now();shake=40;burst(dog.x+50,dog.y+20);playTone(110,.45);root.classList.add("crashing");setTimeout(()=>{if(!crashing())root.classList.remove("crashing");},1000);}
function drawFun(){
 const fast=jet>0||speed>=7;
 if(fast&&!paused&&!gameOver&&!data.settings.reducedMotion){ctx.strokeStyle=`rgba(255,255,255,${jet>0?.55:.1+(speed-7)*.13})`;ctx.lineWidth=2;for(let i=0;i<16;i++){const a=i*2.399+frame*.01,r=((frame*17+i*97)%260)+W*.36,cx=W/2,cy=VH*.45,c=Math.cos(a),s=Math.sin(a)*(VH/W);ctx.beginPath();ctx.moveTo(cx+c*r,cy+s*r);ctx.lineTo(cx+c*(r+55),cy+s*(r+55));ctx.stroke();}ctx.lineWidth=1;}
 if(jet>0){ctx.fillStyle="rgba(0,0,0,.55)";ctx.fillRect(W/2-102,VH-72,204,14);ctx.fillStyle="#ffb02e";ctx.fillRect(W/2-100,VH-70,200*jet/420,10);}
 const b=banners[0];if(b&&!gameOver){const t=frame-b.start;if(t>110)banners=[];else{const k=data.settings.reducedMotion?1:Math.min(1,.5+t/16);ctx.save();ctx.globalAlpha=Math.min(1,(110-t)/25);ctx.translate(W/2,VH*.27);ctx.scale(k,k);ctx.textAlign="center";ctx.lineWidth=7;ctx.strokeStyle="rgba(0,0,0,.8)";ctx.font="bold 40px Arial";ctx.strokeText(b.text,0,0);ctx.fillStyle=b.color;ctx.fillText(b.text,0,0);ctx.font="bold 20px Arial";ctx.lineWidth=5;ctx.strokeText(b.sub,0,32);ctx.fillStyle="#fff";ctx.fillText(b.sub,0,32);ctx.restore();ctx.lineWidth=1;}}}
let heroTimer=null;
function paintHero(){const box=$("heroDog");if(!box||page!=="home"||document.hidden||!live())return;const t=data.settings.reducedMotion?0:performance.now()/1000;const cv=dogPreview(data.dog,{frame:Math.floor(t*30),yaw:-.75+Math.sin(t*.7)*.55});box.replaceChildren(cv);}
function refreshHero(){const n=Math.min(data.levels.unlocked,LEVELS.length);$("heroName").textContent=dogs.find(d=>d.id===data.dog).name;$("bigLevel").textContent=`🗺️ LEVEL ${n}`;$("heroBest").textContent=data.bestM?`Longest run: ${data.bestM} m. Can you beat it?`:"How far can you run?";paintHero();clearInterval(heroTimer);heroTimer=setInterval(paintHero,70);}
function wantedTrack(){if(!data.settings.music||!$("musicToggle").checked||document.hidden||!live())return null;if(page!=="gamePage")return"menu";if(paused||gameOver)return null;if(boss)return lv()&&level>=19?"boss2":"boss";return lv()?"level"+(level%30):mode==="boss"?"rush":mode;}
function startMusic(){if(!audioReady)return;const name=wantedTrack();if(name===musicName)return;stopMusic();if(!name)return;musicName=name;
 try{audioCtx=audioCtx||new(window.AudioContext||window.webkitAudioContext)();if(audioCtx.state==="suspended")audioCtx.resume();
 const play=buf=>{if(musicName!==name||musicSrc)return;const src=audioCtx.createBufferSource(),g=audioCtx.createGain();src.buffer=buf;src.loop=true;g.gain.value=.22;src.connect(g);g.connect(audioCtx.destination);src.start();musicSrc=src;};
 if(buffers[name])play(buffers[name]);else{const b64=MUSIC[name];if(!b64){musicName=null;return;}const bin=atob(b64),bytes=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);audioCtx.decodeAudioData(bytes.buffer,buf=>{buffers[name]=buf;play(buf);},()=>{});}
 }catch{}}
function stopMusic(){if(musicSrc){try{musicSrc.stop();}catch{}musicSrc=null;}musicName=null;}
function music(){startMusic();}
$("musicToggle").addEventListener("change",()=>{if($("musicToggle").checked){data.settings.music=true;startMusic();}else{data.settings.music=false;stopMusic();}save();});
$("sfxToggle").addEventListener("change",()=>{data.settings.sfx=$("sfxToggle").checked;save();});
function rectHit(a,b){return a.x<b.x+b.w&&a.x+a.w>b.x&&a.y<b.y+b.h&&a.y+a.h>b.y;}
function playerBox(){if(data.dog==="corgi")return{x:dog.x+22,y:dog.y+(sliding?33:20),w:dog.w-38,h:sliding?28:42};return{x:dog.x+13,y:dog.y+(sliding?27:9),w:dog.w-22,h:sliding?34:53};}
function spawnObstacle(dx=0,only,lane){let types=["crate","rock","cactus","barrier","moving","low","falling"];let t=only||types[Math.floor(Math.random()*types.length)];let w=t==="barrier"?54:t==="wall"?95:t==="bar"?34:50,h=t==="cactus"?65:t==="low"?28:48,y=G-h;if(t==="wall"){h=500;y=G-h;}if(t==="bar"){h=62;y=G-105;}obstacles.push({lane:lane??rndLane(),x:far()+20+dx,y,w,h,type:t,phase:Math.random()*6,warning:t==="falling",hit:false});}
const PATTERNS=[
 {at:[0]},{at:[0,66]},{at:[0,105]},
 {at:[0,70,140],type:"rock"},
 {at:[0,64,170]},
 {at:[0,106,170]},
 {at:[0,68,136,204],type:"crate"},
 {at:[0,62,124,230]}
];
let patternBag=[],plan=null;
function nextPattern(){let tier=tierNow(),open=3+Math.round(tier*5);if(!patternBag.length)patternBag=PATTERNS.slice(0,open).sort(()=>Math.random()-.5);return patternBag.pop();}
function spawnEnemy(){let types=lv()?lv().types:enemyPool();if(!types.length)return;let t=types[Math.floor(Math.random()*types.length)];enemies.push({lane:rndLane(),x:far()+20,y:random(90,235),w:t==="drone"?48:43,h:32,type:t,phase:Math.random()*6,hp:t==="ufo"?3:t==="drone"?2:1});}
function spawnCoinLine(){let n=Math.floor(random(5,9)),baseY=random(200,315);let lane=rndLane();for(let i=0;i<n;i++)coins.push({lane,x:far()+20+i*39,y:baseY+Math.sin(i*.7)*28,w:19,h:19});}
function spawnPower(){let types=["shield","rapid","boost","magnet","double","slow","bomb"].concat("jet").filter(x=>x!=="boost"&&x!=="slow");let t=types[Math.floor(Math.random()*types.length)];powerups.push({lane:rndLane(),x:far()+20,y:random(190,290),w:30,h:30,type:t});}
function spawnBoss(){boss={lane:0,lx:0,x:far()+30,y:110,w:135,h:105,phase:0,fire:0};boss.hp=lv()?lv().boss:mode==="boss"?20:15;boss.max=boss.hp;bossShots=[];notice("⚠ BOSS INCOMING! SHOOT IT!");startMusic();}
function addCombo(points){if(points===20){addBark(12);popText("+20",dog.x+250,dog.y);}if(points===5){addBark(3);popText("+1 🪙",dog.x+50,dog.y-10);}combo++;comboTimer=data.dog==="dalmatian"?300:180;let mult=Math.min(6,1+Math.floor(combo/3));score+=points*mult*(double>0?2:1)*(data.dog==="fire"?1.2:1);}
function burst(x,y){if(data.settings.reducedMotion)return;for(let i=0;i<9;i++)particles.push({lane:dog?dog.lx:0,x,y,vx:random(-3,3),vy:random(-4,1),life:28});}
function power(t){if(t==="jet"){startJet();return;}if(t==="chest"){openChest();return;}if(t==="heart")extraHit=Math.min(5,extraHit+1);if(t==="bomb"){enemies.forEach(e=>burst(e.x,e.y));kills+=enemies.length;enemies=[];obstacles=[];bossShots=[];if(boss){boss.hp-=3;if(boss.hp<=0)killBoss();}}if(t==="shield")shield=600;if(t==="rapid")rapid=600;if(t==="boost")boost=300;if(t==="magnet")magnet=650;if(t==="double")double=600;if(t==="slow")slow=240;if(data.dog==="rainbow"){if(t==="shield")shield*=1.5;if(t==="rapid")rapid*=1.5;if(t==="boost")boost*=1.5;if(t==="magnet")magnet*=1.5;if(t==="double")double*=1.5;if(t==="slow")slow*=1.5;}notice(t.toUpperCase()+" POWER-UP!");playTone(900,.15);}
function collidePlayer(obj){if(jet>0)return;if(!sameLane(obj.lane||0,dog.lx))return;if(fever>0||dog.hit>0||!rectHit(playerBox(),["crate","rock","cactus","barrier","moving","low","falling"].includes(obj.type)?{x:obj.x+7,y:obj.y+6,w:obj.w-14,h:obj.h-6}:obj))return;if(shield>0){shield=0;dog.hit=90;obj.x=-300;burst(obj.x,obj.y);return;}hits++;streak=0;if(extraHit>0){extraHit--;dog.hit=100;obj.x=-300;notice("OUCH! HEART USED");refreshScoreUI();return;}finishRun();}
function finishRun(){if(gameOver)return;gameOver=true;paused=true;jet=0;if(!won)crash();endRewards();root.classList.add("over");shooting=false;stopMusic();data.stats.runs++;data.stats.totalKills+=kills;data.stats.totalDistance+=frame*speed;data.stats.playFrames+=frame;data.stats.best=Math.max(data.stats.best,Math.floor(score));data.scores.push({score:Math.floor(score),mode:(lv()?"level "+(level+1):mode)+(easy()?" (easy)":""),date:new Date().toLocaleDateString()});data.scores.sort((a,b)=>b.score-a.score);data.scores=data.scores.slice(0,10);data.lastReplay=recording.slice(0,1200);if(score>=1000)unlockAchievement("score1000");if(data.stats.runs===1)unlockAchievement("firstRun");if(data.stats.totalKills>=25)unlockAchievement("killer");if(data.stats.totalCoins>=100)unlockAchievement("collector");save();$("endControls").hidden=false;notice("RUN OVER — SCORE "+Math.floor(score));}
function drawDog(){let c=data.dog==="rainbow"?`hsl(${(frame*4)%360},85%,60%)`:dogs.find(d=>d.id===data.dog).color;let y=dog.y+(sliding?22:0);ctx.fillStyle=c;ctx.fillRect(dog.x+12,y+22,55,35);ctx.fillRect(dog.x+52,y+5,32,35);ctx.fillRect(dog.x+55,y-5,12,20);ctx.fillRect(dog.x+73,y+1,10,15);ctx.fillStyle="#171717";ctx.fillRect(dog.x+73,y+15,5,5);ctx.fillRect(dog.x+82,y+27,5,5);ctx.fillStyle=c;ctx.fillRect(dog.x+20,y+48,10,17);ctx.fillRect(dog.x+53,y+48,10,17);ctx.fillRect(dog.x,y+20,15,7);drawBreed(c);if(data.dog==="robot"){ctx.fillStyle="#00e5ff";ctx.fillRect(dog.x+65,y+8,7,7);}if(data.dog==="police"){ctx.fillStyle="#2356a8";ctx.fillRect(dog.x+55,y-8,24,7);}if(data.dog==="fire"){ctx.fillStyle="#ffdd00";ctx.fillRect(dog.x+5,y+12,8,8);}if(shield>0){ctx.strokeStyle="#00e5ff";ctx.lineWidth=4;ctx.beginPath();ctx.ellipse(dog.x+45,y+30,55,45,0,0,Math.PI*2);ctx.stroke();}}
function drawBackground(){let w=worlds.find(x=>x.id===worldId())||worlds.find(x=>x.id==="forest");ctx.fillStyle=w.sky;ctx.fillRect(0,H-VH,W,VH);if(night){ctx.fillStyle="rgba(10,15,40,.48)";ctx.fillRect(0,H-VH,W,G+VH-H);}drawClouds();if(worldId()==="beach"){ctx.fillStyle="#ffe45c";ctx.beginPath();ctx.arc(W-120,90,42,0,Math.PI*2);ctx.fill();ctx.fillStyle="#2b9fd6";ctx.fillRect(0,280,W,G-280);ctx.fillStyle="white";for(let i=0;i<10;i++)ctx.fillRect((i*140-frame*.4)%(W+140)+40,300+(i%3)*14,40,3);}else if(worldId()==="candy"){for(let i=0;i<9;i++){let x=(i*140-frame*.25)%(W+140)+30;ctx.fillStyle="#fff";ctx.fillRect(x-3,230,6,125);ctx.fillStyle=i%2?"#ff5c9d":"#7ad7ff";ctx.beginPath();ctx.arc(x,215,28,0,Math.PI*2);ctx.fill();}}else if(worldId()==="city"){for(let i=0;i<12;i++){let x=(i*110-frame*.25)%(W+110);ctx.fillStyle="#46515f";ctx.fillRect(x,170,65,185);ctx.fillStyle="#ffe066";for(let j=0;j<3;j++)ctx.fillRect(x+12,190+j*40,10,14);}}else if(worldId()==="forest"){for(let i=0;i<12;i++){let x=(i*110-frame*.25)%(W+110);ctx.fillStyle="#27713a";ctx.beginPath();ctx.moveTo(x,240);ctx.lineTo(x+35,130);ctx.lineTo(x+70,240);ctx.fill();}}else if(worldId()==="space"){ctx.fillStyle="white";for(let i=0;i<70;i++)ctx.fillRect((i*79)%W,(i*41)%G,2,2);}else if(worldId()==="volcano"){ctx.fillStyle="#ff6b24";for(let i=0;i<5;i++)ctx.fillRect((i*230-frame*.2)%(W+200),270,70,8);}
ctx.fillStyle=w.ground;ctx.fillRect(0,G,W,H-G);ctx.fillStyle=w.detail;ctx.fillRect(0,G,W,8);for(let i=0;i<W;i+=70){ctx.fillStyle="rgba(255,255,255,.2)";ctx.fillRect((i-frame*speed%70),G+34,25,4);}
if(weather==="Rain"){ctx.strokeStyle="rgba(30,70,120,.5)";for(let i=0;i<80;i++){let x=(i*97+frame*7)%W,y=(i*53+frame*11)%G;ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x-5,y+15);ctx.stroke();}}if(weather==="Snow"){ctx.fillStyle="white";for(let i=0;i<65;i++)ctx.fillRect((i*79+frame)%W,(i*47+frame*2)%G,3,3);}if(weather==="Fog"){ctx.fillStyle="rgba(220,230,240,.35)";ctx.fillRect(0,H-VH,W,G+VH-H);}}
function drawObstacle(o){if(o.warning&&o.x>dog.x+230){ctx.fillStyle="#ff3333";ctx.font="bold 18px Arial";ctx.fillText("!",o.x+15,70);}ctx.fillStyle=o.type==="rock"?"#777":o.type==="cactus"?"#168b38":o.type==="barrier"?"#ff3030":o.type==="moving"?"#8e44ad":o.type==="falling"?"#a65a25":"#965b27";ctx.fillRect(o.x,o.y,o.w,o.h);if(o.type==="barrier"){ctx.fillStyle="white";ctx.fillRect(o.x+5,o.y+12,o.w-10,8);}}
function drawEnemy(e){if(e.type==="ufo"){ctx.fillStyle="#9ff6ff";ctx.beginPath();ctx.arc(e.x+22,e.y+13,12,Math.PI,0);ctx.fill();ctx.fillStyle="#7b4dff";ctx.beginPath();ctx.ellipse(e.x+22,e.y+19,24,9,0,0,Math.PI*2);ctx.fill();ctx.fillStyle="#ffe600";for(let i=0;i<e.hp;i++)ctx.fillRect(e.x+11+i*9,e.y+17,5,5);return;}ctx.fillStyle=e.type==="drone"?"#596b83":e.type==="bat"?"#50205f":"#d62828";ctx.beginPath();ctx.ellipse(e.x+22,e.y+16,22,13,0,0,Math.PI*2);ctx.fill();ctx.fillStyle="white";ctx.fillRect(e.x+27,e.y+9,7,7);}
function drawCoin(c){ctx.fillStyle="#ffd700";ctx.beginPath();ctx.arc(c.x+9,c.y+9,9,0,Math.PI*2);ctx.fill();ctx.fillStyle="#fff4a3";ctx.font="bold 12px Arial";ctx.fillText("$",c.x+5,c.y+13);}
function drawPower(p){if(p.type==="chest"){ctx.fillStyle="#8d5524";ctx.fillRect(p.x,p.y+8,38,26);ctx.fillStyle="#b5732f";ctx.fillRect(p.x,p.y,38,12);ctx.fillStyle="#ffd700";ctx.fillRect(p.x,p.y+11,38,4);ctx.fillRect(p.x+15,p.y+9,8,12);return;}ctx.fillStyle=({shield:"#00d9ff",rapid:"#ff4444",boost:"#ff9900",magnet:"#cc66ff",double:"#ffe600",slow:"#8affff",heart:"#ff6fae",bomb:"#b8b8c8",jet:"#ff8c00"})[p.type];ctx.beginPath();ctx.arc(p.x+15,p.y+15,15,0,Math.PI*2);ctx.fill();ctx.fillStyle="#111";ctx.font="bold 15px Arial";ctx.fillText(p.type==="heart"?"♥":p.type==="bomb"?"💣":p.type[0].toUpperCase(),p.x+(p.type==="bomb"?6:10),p.y+21);}
function drawBoss(){if(!boss)return;ctx.fillStyle="#702090";ctx.fillRect(boss.x,boss.y,boss.w,boss.h);ctx.fillStyle="#ff3333";ctx.fillRect(boss.x+20,boss.y+25,25,20);ctx.fillRect(boss.x+85,boss.y+25,25,20);ctx.fillStyle="#222";ctx.fillRect(W/2-200,22,400,16);ctx.fillStyle="#ff3333";ctx.fillRect(W/2-200,22,400*boss.hp/boss.max,16);ctx.strokeStyle="white";ctx.strokeRect(W/2-200,22,400,16);}
function eta(x,v){return(x-(dog.x+76))/v;}
function crowded(t,list,v){return list.some(o=>{let d=eta(o.x,v);return d>-40&&Math.abs(d-t)<75;});}
function update(){if(page!=="gamePage"||paused||gameOver)return;frame++;distanceStep();laneStep();let slowFactor=slow>0?.55:1;let velocity=(speed+(boost>0?3:0))*slowFactor*(easy()?.72:1);if(jumpBuffer>0)jumpBuffer--;tryJump();if(dog.dash>0){dog.x=110+dog.dash*5;dog.dash--;}else dog.x=110;dog.y+=dog.vy;dog.vy+=data.dog==="astro"&&dog.vy>0?.5:.78;if(dog.y+dog.h>=G){dog.y=G-dog.h;dog.vy=0;dog.ground=true;coyote=8;airJumps=maxAir();}else{dog.ground=false;if(coyote>0)coyote--;}if(dog.slide>0)dog.slide--;if(dog.hit>0)dog.hit--;if(shooting)shoot();
let ending=lv()&&frame>lv().length-150;let shotV=7*(easy()?.65:1),ot=eta(far()+20,velocity);if(frame>=nextObstacle&&!ending){plan=plan||nextPattern();let ref=speed*(easy()?.72:1),dxs=plan.at.map(f=>f*ref);
 if(dxs.map(d=>d*(back?1.25:1)).every(dx=>{let t=eta(far()+20+dx,velocity);return!crowded(t,enemies,velocity+1)&&!crowded(t,bossShots,shotV);})){if(back){dxs=dxs.map(d=>d*1.25);spawnRows(dxs,plan.type);}else dxs.forEach(dx=>spawnObstacle(dx,plan.type));nextObstacle=frame+plan.at[plan.at.length-1]*(back?1.25:1)*ref/velocity+random(190,300)*(easy()?1.2:1)*(lv()?Math.max(.85,lv().gap)*(1.1-.2*frame/lv().length):1.25-.55*ramp());plan=null;}}
let et=eta(far()+20,velocity+1);if(frame>=nextEnemy&&!ending&&!crowded(et,obstacles,velocity)&&!crowded(et,bossShots,shotV)){spawnEnemy();nextEnemy=frame+random(150,290)*(easy()?1.6:1)*(lv()?(lv().enemyGap||1)*(1.1-.2*frame/lv().length):1.5-.75*ramp());}
if(frame>=nextCoin){spawnCoinLine();nextCoin=frame+random(350,620)*(lv()?lv().coinGap:1);}
if(frame>=nextPower){spawnPower();nextPower=frame+random(600,900);}
if(!boss&&(lv()||mode==="boss"?frame>=nextBoss:meters>=bossAt)){spawnBoss();nextBoss=lv()?1e9:frame+2200;if(!lv()&&mode!=="boss"){boss.hp=boss.max=Math.min(24,10+3*bossCount++);bossAt=meters+1000;}}
if(!lv()&&frame%850===0){weather=["Clear","Rain","Snow","Fog"][Math.floor(Math.random()*4)];night=!night;}
if(!lv()&&frame%1500===0){spawnCoinLine();notice("🪙 COIN SHOWER!");}
obstacles.forEach(o=>{o.x-=velocity;if(o.type==="moving")o.y+=Math.sin(frame*.09)*.8;if(o.type==="falling"&&o.x<dog.x+300)o.y=Math.min(G-o.h,o.y+5);if(!o.passed&&o.x+o.w<dog.x){o.passed=true;addCombo(10);}collidePlayer(o);});
obstacles=obstacles.filter(o=>o.x+o.w>0);
enemies.forEach(e=>{e.x-=velocity+1;e.y+=Math.sin(frame*.08)*1.4;collidePlayer(e);});enemies=enemies.filter(e=>e.x+e.w>0);
bullets.forEach(b=>b.x+=22);bullets=bullets.filter(b=>b.x<far());
for(let i=enemies.length-1;i>=0;i--){for(let j=bullets.length-1;j>=0;j--){if(sameLane(enemies[i].lane||0,bullets[j].lane||0)&&rectHit(enemies[i],bullets[j])&&!(bullets[j].done||[]).includes(enemies[i])){enemies[i].hp--;if(data.dog==="dragon")(bullets[j].done=bullets[j].done||[]).push(enemies[i]);else bullets.splice(j,1);if(enemies[i].hp<=0){burst(enemies[i].x,enemies[i].y);enemies.splice(i,1);kills++;addCombo(20);}break;}}}
if(boss){boss.x=Math.max(back?600:W-270,boss.x-(back?5:1.7));boss.y=100+Math.sin(frame*.04)*32;boss.fire++;if(boss.fire>=(easy()?130:82)*(lv()?1.65-.23*lv().t:1)*1.3&&!crowded(eta(boss.x,shotV),obstacles,velocity)){boss.fire=0;bossShots.push({lane:back?dog.lane:0,x:boss.x,y:back?302:boss.y+55,w:24,h:16,vx:-7});}collidePlayer(boss);for(let j=bullets.length-1;j>=0;j--)if(sameLane(boss.lx,bullets[j].lane||0)&&rectHit(boss,bullets[j])){boss.hp--;bullets.splice(j,1);if(boss.hp<=0){killBoss();break;}}}
bossShots.forEach(b=>{b.x+=b.vx*(easy()?.65:1);collidePlayer(b);});bossShots=bossShots.filter(b=>b.x+b.w>0);
coins.forEach(c=>{c.x-=velocity;if(magnet>0||data.upgrades.magnet>0){let reach=magnet>0?240:110;if(Math.abs(c.x-dog.x)<reach)c.y+=(dog.y+28-c.y)*.08;}if(!c.seen&&c.x<dog.x+20){c.seen=1;coinsSeen++;}if(sameLane(c.lane||0,dog.lx)&&rectHit(playerBox(),c)){if(!c.seen){c.seen=1;coinsSeen++;}coinsGot++;playTone(660+Math.min(streak,15)*45,.05);c.x=-100;awardCoins((1+(data.upgrades.coinBonus||0)+(data.dog==="gold"?1:0))*(fever>0?2:1));if(!fever&&++streak>=15)startFever();addCombo(5);burst(c.x,c.y);}});coins=coins.filter(c=>c.x>0);
powerups.forEach(p=>{p.x-=velocity;if(sameLane(p.lane||0,dog.lx)&&rectHit(playerBox(),p)){power(p.type);p.x=-100;}});powerups=powerups.filter(p=>p.x>0);
particles.forEach(p=>{p.x+=p.vx;p.y+=p.vy;p.life--;});particles=particles.filter(p=>p.life>0);
if(comboTimer>0)comboTimer--;else combo=0;if(shield>0)shield--;if(rapid>0)rapid--;if(boost>0)boost--;if(magnet>0)magnet--;if(double>0)double--;if(slow>0)slow--;
score+=mode==="coin"?0.15:mode==="time"?0.45:mode==="survival"?0.35:0.2;
if(mode==="time"){modeTimer--;if(modeTimer<=0)finishRun();}
if(mode==="boss"&&!boss&&frame>nextBoss-2100)score+=.2;

if(frame%5===0)recording.push({y:dog.y,slide:dog.slide>0});
data.stats.totalDistance+=velocity;
if(frame%60===0)data.stats.playFrames+=60;
if(data.stats.totalKills+kills>=25)unlockAchievement("killer");if(data.stats.totalCoins>=100)unlockAchievement("collector");if(data.stats.totalDistance>=10000)unlockAchievement("marathon");
if(ring>0)ring--;pops.forEach(p=>{p.y-=1;p.life--;});pops=pops.filter(p=>p.life>0);updateBark();updateHooks();funStep();checkDaily();if(lv()&&!gameOver&&frame>=lv().length&&(!lv().boss||bossDone))completeLevel();refreshScoreUI();if(noticeTimer>0)noticeTimer--;else $("notice").textContent="";if(shake>0)shake--;}
function draw(){ctx.save();ctx.translate(0,VH-H);if(shake&&!data.settings.reducedMotion)ctx.translate(random(-3,3),random(-3,3));drawBackground();obstacles.forEach(drawObstacle);coins.forEach(drawCoin);powerups.forEach(drawPower);enemies.forEach(drawEnemy);bullets.forEach(b=>{ctx.fillStyle="#ffdd00";ctx.fillRect(b.x,b.y,b.w,b.h);});drawBoss();drawProgress();bossShots.forEach(b=>{ctx.fillStyle="#ff5a36";ctx.beginPath();ctx.arc(b.x+10,b.y+8,9,0,Math.PI*2);ctx.fill();});if(replay.length&&ghostIndex<replay.length){let g=replay[ghostIndex++];ctx.globalAlpha=.25;ctx.fillStyle="#fff";ctx.fillRect(110,g.y+20,65,30);ctx.globalAlpha=1;}if(!(dog.hit>0&&Math.floor(dog.hit/6)%2)){drawDog();drawHat();}drawEffects();drawHooks();drawFun();particles.forEach(p=>{ctx.fillStyle="#ffd700";ctx.fillRect(p.x,p.y,4,4);});if(paused||gameOver){ctx.fillStyle="rgba(0,0,0,.65)";ctx.fillRect(0,H-VH,W,VH);ctx.fillStyle="white";ctx.textAlign="center";ctx.font="bold 54px Arial";ctx.fillText(gameOver?(won?"LEVEL COMPLETE!":"GAME OVER"):"PAUSED",W/2,180);ctx.font="24px Arial";ctx.fillText(gameOver?`Score: ${Math.floor(score)}  ·  Coins: ${runCoins}`:isTouch?"Tap to continue":"Press ▶ or P to continue",W/2,230);if(gameOver)ctx.fillText(won?"★".repeat(lastStars)+"  +"+earned+" coins":"Choose PLAY AGAIN or HOME below",W/2,275);if(gameOver)summary.forEach((t,i)=>{ctx.fillStyle="#ffe066";ctx.fillText(t,W/2,312+i*30);});ctx.textAlign="left";}ctx.restore();}
function random(a,b){return a+Math.random()*(b-a);}
let last=0,acc=0;
function loop(now=0){acc+=Math.min(100,now-last);last=now;let steps=0;while(acc>=1000/60-1){acc-=1000/60;steps++;}if(page==="gamePage"&&steps&&live()){for(let i=0;i<steps;i++)update();draw();}requestAnimationFrame(loop);}
$("musicToggle").checked=data.settings.music;$("sfxToggle").checked=data.settings.sfx;$("speed").value=data.settings.speed;$("speedValue").textContent=data.settings.speed;$("setMusic").checked=data.settings.music;$("setSfx").checked=data.settings.sfx;$("setSpeed").value=data.settings.speed;$("reducedMotion").checked=data.settings.reducedMotion;

function fitView(){
 let w=1100,h=420;
 const box=root.querySelector(".game-wrap");
 if(isTouch&&page==="gamePage"){
  const bw=box.clientWidth,bh=box.clientHeight;
  if(bw&&bh){const r=bw/bh;
   if(back){w=r<1?640:Math.round(420*r);h=r<1?Math.round(640/r):420;}else if(r<1.2){w=640;h=Math.round(w/Math.max(r,.9));}
   else{w=Math.round(Math.min(1100,Math.max(760,420*r)));h=Math.round(Math.max(420,w/r));}
   const k=Math.min((bw-4)/w,(bh-4)/h);canvas.style.width=(w*k+4)+"px";canvas.style.height=(h*k+4)+"px";}
 }
 if(w!==W||h!==VH){W=w;VH=h;canvas.width=w;canvas.height=h;}
}
function setHint(){let v=data.settings.easy,b=wantsBack();$("touchHint").textContent=b?"Swipe ◀ ▶ change lane · swipe ▲ or tap to jump · swipe ▼ slide":(v?"Tap to jump (twice = double jump)":"Tap to jump")+" · hold SHOOT to fire";}
function setEasy(v){data.settings.easy=v;root.classList.toggle("easy",v);$("easyHome").checked=v;
 setHint();save();}
if(isTouch){
 root.classList.add("touch");
 $("gamePage").appendChild($("shootBtn"));$("gamePage").appendChild($("barkBtn"));$("barkBtn").removeAttribute("data-dr-click");$("barkBtn").addEventListener("pointerdown",e=>{e.preventDefault();superBark();});
 $("gamePage").addEventListener("pointerdown",e=>{if(e.target.closest("button,input,label")||gameOver)return;e.preventDefault();if(paused)togglePause();else if(!back)jump();else swipe={id:e.pointerId,x:e.clientX,y:e.clientY};});
 let swipe=null;
 $("gamePage").addEventListener("pointermove",e=>{if(!swipe||e.pointerId!==swipe.id)return;let dx=e.clientX-swipe.x,dy=e.clientY-swipe.y;if(Math.max(Math.abs(dx),Math.abs(dy))<26)return;swipe=null;if(Math.abs(dx)>Math.abs(dy))moveLane(Math.sign(dx));else if(dy<0)jump();else duck();});
 $("gamePage").addEventListener("pointerup",e=>{if(swipe&&e.pointerId===swipe.id){swipe=null;jump();}});
 $("gamePage").addEventListener("pointercancel",()=>{swipe=null;});
 $("gamePage").addEventListener("contextmenu",e=>e.preventDefault());
 const s=$("shootBtn");s.removeAttribute("data-dr-pointerleave");
 s.addEventListener("pointerdown",e=>s.setPointerCapture(e.pointerId));
 s.addEventListener("lostpointercapture",shootStop);
}
window.addEventListener("resize",fitView);
new ResizeObserver(()=>fitView()).observe(root.querySelector(".game-wrap"));
document.addEventListener("pointerdown",()=>{if(!live())return;audioReady=true;startMusic();},true);document.addEventListener("keydown",()=>{if(!live())return;audioReady=true;startMusic();},true);
document.addEventListener("visibilitychange",()=>setTimeout(startMusic,0));
function autoPause(){shootStop();if(page==="gamePage"&&!paused&&!gameOver)togglePause();}
document.addEventListener("visibilitychange",()=>{if(document.hidden)autoPause();});
setEasy(data.settings.easy);
initQuests();refreshGift();refreshHeader();renderScores();renderDogs();renderWorlds();renderShop();renderMissions();renderStats();loop();
/* 3D renderer: draws the same game state with WebGL. Game rules are untouched. */
(()=>{
const hud=$("game"),glc=document.createElement("canvas");glc.id="gl3d";
const gl=glc.getContext("webgl",{antialias:true,alpha:false});
if(!gl)return; // no WebGL: the flat 2D drawing stays in use
const draw2D=draw;
hud.parentElement.insertBefore(glc,hud);
const VS=`attribute vec3 p,n;uniform mat4 VP,M;uniform vec3 S;varying vec3 vN;varying float vD;
void main(){vec4 w=M*vec4(p,1.);vN=mat3(M[0].xyz,M[1].xyz,M[2].xyz)*(n/(S*S));gl_Position=VP*w;vD=gl_Position.w;}`;
const FS=`precision mediump float;uniform vec3 C,F;uniform float A,E,L,FN,FF;varying vec3 vN;varying float vD;
void main(){vec3 N=normalize(vN);float d=max(dot(N,normalize(vec3(-.35,.8,.55))),0.);
vec3 c=C*mix((.52+.58*d)*L,1.,E);float f=clamp((vD-FN)/(FF-FN),0.,1.)*(1.-E*.7);gl_FragColor=vec4(mix(c,F,f),A);}`;
const sh=(t,src)=>{const o=gl.createShader(t);gl.shaderSource(o,src);gl.compileShader(o);if(!gl.getShaderParameter(o,gl.COMPILE_STATUS))throw gl.getShaderInfoLog(o);return o;};
const prog=gl.createProgram();gl.attachShader(prog,sh(gl.VERTEX_SHADER,VS));gl.attachShader(prog,sh(gl.FRAGMENT_SHADER,FS));gl.linkProgram(prog);gl.useProgram(prog);
const ap=gl.getAttribLocation(prog,"p"),an=gl.getAttribLocation(prog,"n"),U={};["VP","M","S","C","F","A","E","L","FN","FF"].forEach(k=>U[k]=gl.getUniformLocation(prog,k));
gl.enableVertexAttribArray(ap);gl.enableVertexAttribArray(an);

/* meshes, all about one unit across */
function mesh(tris){const a=[];tris.forEach(t=>{const[p,q,r]=t.p,u=[q[0]-p[0],q[1]-p[1],q[2]-p[2]],v=[r[0]-p[0],r[1]-p[1],r[2]-p[2]],f=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];t.p.forEach((x,i)=>a.push(...x,...(t.n?t.n[i]:f)));});const b=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,b);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(a),gl.STATIC_DRAW);return{b,n:a.length/6};}
const quad=(a,b,c,d,n)=>[{p:[a,b,c],n:n&&[n[0],n[1],n[2]]},{p:[a,c,d],n:n&&[n[0],n[2],n[3]]}];
const BOX=mesh([[0,1,2],[1,2,0],[2,0,1]].flatMap(([i,j,k])=>[-.5,.5].flatMap(s=>{const v=(u,w)=>{const r=[0,0,0];r[i]=s;r[j]=u;r[k]=w;return r;},nn=[0,0,0];nn[i]=s;return quad(v(-.5,-.5),v(.5,-.5),v(.5,.5),v(-.5,.5),[nn,nn,nn,nn]);})));
function sphere(seg,ring,smooth){const t=[],v=(i,j)=>{const a=i/seg*2*Math.PI,b=j/ring*Math.PI;return[.5*Math.sin(b)*Math.cos(a),.5*Math.cos(b),.5*Math.sin(b)*Math.sin(a)];};for(let i=0;i<seg;i++)for(let j=0;j<ring;j++){const q=[v(i,j),v(i+1,j),v(i+1,j+1),v(i,j+1)];t.push(...quad(...q,smooth?q:null));}return mesh(t);}
const BALL=sphere(14,10,true),ROCK=sphere(7,5,false);
function tube(seg,top){const t=[];for(let i=0;i<seg;i++){const a=i/seg*2*Math.PI,b=(i+1)/seg*2*Math.PI,P=(g,y,r)=>[Math.cos(g)*r,y,Math.sin(g)*r];const q=[P(a,-.5,.5),P(b,-.5,.5),P(b,.5,top),P(a,.5,top)],nn=[a,b,b,a].map(g=>[Math.cos(g),top?0:.5,Math.sin(g)]);t.push(...quad(...q,nn));const d=[0,-1,0],u=[0,1,0];t.push({p:[[0,-.5,0],q[0],q[1]],n:[d,d,d]});if(top)t.push({p:[[0,.5,0],q[3],q[2]],n:[u,u,u]});}return mesh(t);}
const CYL=tube(16,.5),CONE=tube(12,0),PYR=tube(4,0);

/* matrices (column major) */
const mul=(a,b)=>{const o=new Float32Array(16);for(let c=0;c<4;c++)for(let r=0;r<4;r++)o[c*4+r]=a[r]*b[c*4]+a[4+r]*b[c*4+1]+a[8+r]*b[c*4+2]+a[12+r]*b[c*4+3];return o;};
function trs(x,y,z,sx,sy,sz,rx=0,ry=0,rz=0){const a=Math.cos(rx),b=Math.sin(rx),c=Math.cos(ry),d=Math.sin(ry),e=Math.cos(rz),f=Math.sin(rz);
 return new Float32Array([e*c*sx,f*c*sx,-d*sx,0,(e*d*b-f*a)*sy,(f*d*b+e*a)*sy,c*b*sy,0,(e*d*a+f*b)*sz,(f*d*a-e*b)*sz,c*a*sz,0,x,y,z,1]);}
const rgbCache={};
function rgb(c){if(rgbCache[c])return rgbCache[c];let v;if(c[0]==="#"){let h=c.slice(1);if(h.length===3)h=[...h].map(x=>x+x).join("");v=[0,2,4].map(i=>parseInt(h.substr(i,2),16)/255);}else{const[h,s,l]=c.match(/[\d.]+/g).map(Number),f=n=>{const k=(n+h/30)%12;return l/100-s/100*Math.min(l/100,1-l/100)*Math.max(-1,Math.min(k-3,9-k,1));};v=[f(0),f(8),f(4)];}return rgbCache[c]=v;}

let parent=null,later=[],light=1;
function put(m,x,y,z,sx,sy,sz,color,o={}){let M=trs(x,y,z,sx,sy,sz,o.rx,o.ry,o.rz),S=[sx,sy,sz];if(parent)M=mul(parent,M);const item=[m,M,S,rgb(color),o.a??1,o.e??0];if(item[4]<1)later.push(item);else emit(item);}
function emit([m,M,S,c,a,e]){gl.bindBuffer(gl.ARRAY_BUFFER,m.b);gl.vertexAttribPointer(ap,3,gl.FLOAT,false,24,0);gl.vertexAttribPointer(an,3,gl.FLOAT,false,24,12);gl.uniformMatrix4fv(U.M,false,M);gl.uniform3fv(U.S,S);gl.uniform3fv(U.C,c);gl.uniform1f(U.A,a);gl.uniform1f(U.E,e);gl.drawArrays(gl.TRIANGLES,0,m.n);}
function flush(){gl.enable(gl.BLEND);gl.depthMask(false);later.forEach(emit);later=[];gl.depthMask(true);gl.disable(gl.BLEND);}

/* camera */
const K=1/40,wx=x=>x*K,wy=y=>(G-y)*K;
let VP=null,camKey="",camDist=0;
function camera(aspect,yaw,pitch,target,pts){
 const fov=34*Math.PI/180,fy=1/Math.tan(fov/2),dir=[-Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch),Math.cos(yaw)*Math.cos(pitch)];
 const right=[Math.cos(yaw),0,Math.sin(yaw)],up=[dir[1]*right[2]-dir[2]*right[1],dir[2]*right[0]-dir[0]*right[2],dir[0]*right[1]-dir[1]*right[0]];
 const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
 // closest distance and aim point that keep the whole play area on screen
 let t=[...target],dist=0;
 for(let it=0;it<4;it++){dist=0;const q=pts.map(p=>{const r=[p[0]-t[0],p[1]-t[1],p[2]-t[2]];return[dot(r,right),dot(r,up),dot(r,dir)];});
  q.forEach(([x,y,z])=>dist=Math.max(dist,z+Math.abs(x)*fy/aspect/.97,z+Math.abs(y)*fy/.94));
  const xs=q.map(([x,y,z])=>x/(dist-z)),ys=q.map(([x,y,z])=>y/(dist-z)),mx=(Math.max(...xs)+Math.min(...xs))/2*dist,my=(Math.max(...ys)+Math.min(...ys))/2*dist;
  t=t.map((v,i)=>v+right[i]*mx+up[i]*my*.8);}
 const eye=t.map((v,i)=>v+dir[i]*dist),V=new Float32Array([right[0],up[0],dir[0],0,right[1],up[1],dir[1],0,right[2],up[2],dir[2],0,-dot(right,eye),-dot(up,eye),-dot(dir,eye),1]);
 const near=.5,far=400,P=new Float32Array([fy/aspect,0,0,0,0,fy,0,0,0,0,(far+near)/(near-far),-1,0,0,2*far*near/(near-far),0]);
 camDist=dist;const M=mul(P,V),ny=p=>(M[1]*p[0]+M[5]*p[1]+M[9]*p[2]+M[13])/(M[3]*p[0]+M[7]*p[1]+M[11]*p[2]+M[15]);
 // on tall screens, sit the road lower so there is more sky than empty ground
 const off=Math.min(0,Math.max(-.48-ny([target[0],0,0]),.92-Math.max(...pts.map(ny))))*(aspect<1.4?1:0);
 for(let c=0;c<4;c++)M[c*4+1]+=off*M[c*4+3];return M;
}
function project(x,y,z=0){const X=wx(x),Y=wy(y),m=VP,w=m[3]*X+m[7]*Y+m[11]*z+m[15];return[((m[0]*X+m[4]*Y+m[8]*z+m[12])/w+1)/2*W,(1-(m[1]*X+m[5]*Y+m[9]*z+m[13])/w)/2*VH];}

/* dog */
function dogModel(id,run,air){
 const c=id==="rainbow"?`hsl(${(frame*4)%360},85%,60%)`:dogs.find(d=>d.id===id).color;
 const B=(x,y,z,sx,sy,sz,col,o)=>put(BOX,x,y,z,sx,sy,sz,col,o),S=(x,y,z,sx,sy,sz,col,o)=>put(BALL,x,y,z,sx,sy,sz,col,o);
 const sw=air?0:Math.sin(run)*.7;
 B(-.12,.68,0,1.35,.68,.72,c);S(.5,.72,0,.62,.74,.74,c);S(-.75,.7,0,.55,.66,.7,c);
 [[.4,.25,sw],[.4,-.25,-sw],[-.6,.25,-sw],[-.6,-.25,sw]].forEach(([x,z,a])=>{const r=air?(x>0?.8:-.8):a;B(x+Math.sin(r)*.2,.24,z,.22,.52,.22,c,{rz:r});S(x+Math.sin(r)*.42+.04,.06+(air?.12:0),z,.3,.18,.26,id==="corgi"?"#ffffff":c);});
 B(-1.07,1.0,0,.55,.15,.15,c,{rz:-.7+Math.sin(run*1.3)*.25});
 B(.72,1.25,0,.7,.62,.66,c);B(1.14,1.12,0,.42,.3,.4,id==="corgi"?"#ffffff":c);S(1.38,1.2,0,.17,.15,.2,"#151515");
 [-.34,.34].forEach(z=>{S(1.0,1.38,z*.99,.15,.17,.08,"#ffffff");S(1.04,1.38,z*1.09,.08,.1,.05,id==="zombie"?"#ff2020":"#151515");});
 const tall=id==="corgi"?.55:.4;[-.26,.26].forEach(z=>put(PYR,.55,1.56+tall/2,z,.3,tall,.22,c));
 B(1.18,.95,0,.16,.07,.2,"#ff6b81");B(.52,1.0,0,.12,.14,.72,"#d32f2f");S(.6,.9,.38,.14,.14,.08,"#ffd700");
 if(id==="dalmatian")[[-.5,.85],[0,.55],[.3,.9],[-.15,.9],[.75,1.45],[-.8,.55]].forEach(([x,y])=>[-.37,.37].forEach(z=>S(x,y,z,.2,.2,.04,"#1c1c1c")));
 if(id==="corgi")B(.1,.42,0,1.2,.2,.74,"#ffffff");
 if(id==="poodle")[[.7,1.72,0,.6],[-1.3,1.15,0,.34],[-.45,1.08,0,.5],[0,1.1,0,.55],[.4,1.05,0,.45]].forEach(([x,y,z,d])=>S(x,y,z,d,d,d,"#fff0f8"));
 if(id==="pirate"){B(.7,1.65,0,.85,.14,.9,"#111111");put(CYL,.7,1.82,0,.55,.28,.55,"#111111");S(.7,1.83,.28,.14,.14,.04,"#ffffff");S(1.03,1.4,.37,.24,.24,.06,"#111111");}
 if(id==="astro"){S(.82,1.3,0,1.25,1.25,1.25,"#7fd8ff",{a:.28,e:.4});B(-.2,1.15,0,.6,.35,.55,"#ff7043");}
 if(id==="zombie"){S(-.2,.75,.38,.4,.3,.04,"#4d6b35");B(.1,.72,.39,.05,.35,.02,"#222222");B(1.3,.92,.1,.06,.16,.06,"#f1f1d0");}
 if(id==="rainbow")["#ff3b3b","#ffe600","#33d6ff"].forEach((col,i)=>B(-1.8,.95-i*.18,0,.9,.14,.3,col,{a:.65,e:.8}));
 if(id==="dragon"){const f=Math.sin(frame*.25)*.5;[-1,1].forEach(s=>put(PYR,-.2,1.3,s*.65,.9,1.0,.1,"#ffb02e",{rx:s*(.8+f),rz:.35}));[-.7,-.35,0].forEach(x=>put(PYR,x,1.15,0,.25,.3,.15,"#ffe066"));}
 if(id==="robot"){B(.75,1.68,0,.06,.3,.06,"#444444");S(.75,1.86,0,.16,.16,.16,"#00e5ff",{e:1});B(1.08,1.38,0,.04,.14,.7,"#00e5ff",{e:1});}
 if(id==="ninja"){B(.72,1.45,0,.74,.16,.7,"#c62828");B(.25,1.4,.1,.5,.08,.1,"#c62828",{rz:.3});}
 if(id==="police"){put(CYL,.7,1.65,0,.65,.22,.65,"#2356a8");S(.7,1.82,0,.2,.16,.2,frame%20<10?"#ff2020":"#2060ff",{e:1});}
 if(id==="fire")for(let i=0;i<3;i++)put(CONE,-1.15-i*.22,1.15+Math.sin(frame*.4+i)*.12,0,.28,.5,.28,i%2?"#ffdd00":"#ff5b22",{e:.9,rz:.5});
 if(id==="hero")put(PYR,-.45,.95,0,.9,1.5,.7,"#1e50c8",{rz:1.35+Math.sin(frame*.3)*.12});
 if(id==="husky"){B(1.05,1.15,0,.3,.34,.68,"#ffffff");B(.2,.4,0,1.0,.16,.74,"#ffffff");}
 if(id==="gold")S(.3,1.35+Math.sin(frame*.1)*.1,.45,.1,.1,.1,"#fff6b0",{e:1});
}
function hatModel(){const h=data.hat;
 if(h==="cap"){put(BALL,.68,1.58,0,.72,.45,.72,"#e53935");put(BOX,1.12,1.58,0,.45,.07,.5,"#e53935");}
 if(h==="party"){put(CONE,.68,1.95,0,.5,.8,.5,"#ff4fa3");put(BALL,.68,2.38,0,.18,.18,.18,"#ffe600");}
 if(h==="shades"){put(BOX,1.09,1.4,0,.08,.2,.78,"#111111");[-.37,.37].forEach(z=>put(BOX,.95,1.4,z,.34,.22,.07,"#111111"));}
 if(h==="cape")put(PYR,-.45,.95,0,.9,1.5,.7,"#c62828",{rz:1.35+Math.sin(frame*.3)*.12});
 if(h==="crown"){put(CYL,.68,1.65,0,.55,.18,.55,"#ffd700",{e:.35});for(let i=0;i<5;i++){const a=i*1.256;put(CONE,.68+Math.cos(a)*.22,1.86,Math.sin(a)*.22,.16,.28,.16,"#ffd700",{e:.35});}}
}
function shadow(x,width,alpha=.28){put(CYL,x,.03,0,width,.02,width*.6,"#000000",{a:alpha,e:1});}

/* scenery */
let travel=0,lastFrame=0;
const hash=n=>{const v=Math.sin(n*127.1)*43758.5453;return v-Math.floor(v);};
function layer(spacing,z,factor,left,right,fn){const off=travel*K*factor,first=Math.floor((left+off)/spacing),last=Math.ceil((right+off)/spacing);for(let i=first;i<=last;i++)fn(i*spacing-off+hash(i+z)*spacing*.4,z-hash(i*3+z)*2,hash(i*7+z),i);}
const SKINS={forest:["#4caf50","#a9825a"],desert:["#d9ab55","#c69443"],city:["#6b717c","#454a53"],snow:["#f2f7ff","#cfe0ee"],volcano:["#4a353d","#6b4a45"],space:["#2b2e4a","#454a72"],beach:["#ecd48f","#d9bb70"],candy:["#d98fc0","#fff0f8"]};
function scenery(id){
 const L=-30,R=W*K+45,P=put,cone=(x,y,z,w,h,c)=>P(CONE,x,y+h/2,z,w,h,w,c),box=(x,y,z,sx,sy,sz,c,o)=>P(BOX,x,y+sy/2,z,sx,sy,sz,c,o),ball=(x,y,z,sx,sy,sz,c,o)=>P(BALL,x,y,z,sx,sy,sz,c,o);
 const[grass,path]=SKINS[id]||SKINS.forest;
 box(W*K/2,-1.2,-20,260,1,120,grass);box(W*K/2,-.3,0,260,.3,4.2,path);
 [-2.15,2.15].forEach(z=>box(W*K/2,-.28,z,260,.34,.14,id==="space"?"#777cff":"#ffffff",{e:id==="space"?1:0}));
 layer(2.8,0,1,L,R,x=>box(x,-.01,0,1.1,.03,.16,id==="snow"||id==="candy"?"#8aa9c4":"#ffffff",{a:.55}));
 layer(1.7,4.6,1,L,R,(x,z,h)=>{if(h<.55)return;const c={forest:"#2e8b3c",desert:"#b9893c",city:"#8a9099",snow:"#dbeaf7",volcano:"#ff6b24",space:"#777cff",beach:"#ff9e7a",candy:"#7ad7ff"}[id];P(ROCK,x,.05,z+h*2,.5,.3+h*.2,.5,c,{e:id==="volcano"?.7:0});});
 if(id==="forest"||id==="snow"){const green=id==="snow"?["#5e8f86","#78a8a0"]:["#27713a","#348a45"];
  [[4.2,-6,1],[5.5,-12,1.35]].forEach(([s,z,k],n)=>layer(s,z,n?.6:.9,L,R,(x,Z,h)=>{const H_=(2.4+h*2)*k;box(x,0,Z,.4*k,1,.4*k,"#6d4c2f");cone(x,.7,Z,2*k,H_*.75,green[n]);cone(x,.7+H_*.4,Z,1.5*k,H_*.65,green[n]);if(id==="snow")cone(x,.7+H_*.75,Z,.7*k,H_*.32,"#ffffff");}));
  layer(19,-22,.25,L-20,R+20,(x,z,h)=>{cone(x,-1,z-8,18,9+h*6,id==="snow"?"#b9cfe2":"#4f8f6a");if(id==="snow")cone(x,4+h*4,z-7.9,7,4+h*2,"#ffffff");});
  if(id==="snow")layer(17,-4.5,1,L,R,(x,z)=>{ball(x,.6,z,1.3,1.2,1.3,"#ffffff");ball(x,1.5,z,.85,.85,.85,"#ffffff");cone(x,1.55,z+.5,.18,.4,"#ff8c1a");});}
 if(id==="desert"){layer(16,-20,.3,L-20,R+20,(x,z,h)=>P(PYR,x,2+h,z-6,13,7+h*4,13,"#c8923f",{ry:.6}));layer(9,-9,.6,L,R,(x,z,h)=>ball(x,-.2,z,8,2+h*2,4,"#e0b060"));
  layer(7,-5,.95,L,R,(x,z,h)=>{const c="#2e8b57";P(CYL,x,1.2+h*.5,z,.55,2.4+h,.55,c);P(CYL,x-.55,1.4,z,.8,.3,.3,c);P(CYL,x-.9,1.85,z,.3,1,.3,c);P(CYL,x+.55,1.1,z,.8,.3,.3,c);P(CYL,x+.9,1.5,z,.3,.9,.3,c);});}
 if(id==="city"){[[3.6,-7,.85,"#56657a"],[5,-15,.45,"#414c60"]].forEach(([s,z,f,c],n)=>layer(s,z,f,L,R,(x,Z,h,i)=>{const H_=3+h*6+n*3,w=s*.7;box(x,0,Z,w,H_,2,i%3?c:"#6d5f73");for(let y=1;y<H_-.5;y+=1.2)for(let k=-1;k<=1;k+=2)box(x+k*w*.22,y,Z+1.02,.38,.5,.05,hash(i*31+y*9+k)<.65?"#ffe066":"#2a303c",{e:.8});}));
  layer(11,-3.4,1,L,R,(x,z)=>{P(CYL,x,1.4,z,.14,2.8,.14,"#333a44");ball(x,2.9,z,.45,.45,.45,"#fff2a8",{e:1});});}
 if(id==="volcano"){layer(15,-18,.3,L-20,R+20,(x,z,h)=>{const H_=8+h*5;cone(x,-1,z,13,H_,"#3b2832");ball(x,H_-1.4,z+.4,2.2,1.2,2,"#ff6b24",{e:1});for(let k=0;k<4;k++)ball(x+Math.sin(frame*.03+k)*.5,H_+((frame*.03+k*1.2)%5),z,.9+k*.2,.9,.9,"#7a6670",{a:.5});});
  layer(8,-5,1,L,R,(x,z,h)=>{P(CYL,x,.02,z,2+h*2,.06,1.5,"#ff6b24",{e:1});P(ROCK,x+2.5,.5,z-1,1.4,1.2+h,1.4,"#2d2026");});}
 if(id==="space"){for(let i=0;i<110;i++){const x=((hash(i)*90-travel*K*.05)%90+90)%90-30;ball(x,hash(i+200)*34-2,-35,.18,.18,.18,"#ffffff",{e:1,a:.4+.6*hash(i+5)});}
  layer(30,-26,.12,L-20,R+20,(x,z,h,i)=>{const c=["#ff9f6b","#8f7bff","#62d6c4"][Math.abs(i)%3];ball(x,9+h*5,z,5+h*3,5+h*3,5,c);P(CYL,x,9+h*5,z,10+h*5,.12,10,c,{a:.6,rx:.35,rz:.2});});
  layer(6,-6,.9,L,R,(x,z,h)=>{P(ROCK,x,.4+h,z,1+h,1+h*1.5,1,"#4a4e75");ball(x,2.4+h*2,z,.3,.3,.3,"#9be8ff",{e:1});});}
 if(id==="beach"){box(W*K/2,-.45,-30,260,.3,44,"#2b9fd6");layer(7,-12,.5,L,R,(x,z)=>box(x,-.14,z-Math.sin(frame*.03+x)*.5,2.6,.04,.25,"#ffffff",{e:.5}));ball(W*K*.8,11,-40,6,6,6,"#ffe45c",{e:1});
  layer(8,-5,.95,L,R,(x,z,h)=>{const H_=3+h*1.5;P(CYL,x,H_/2,z,.38,H_,.38,"#9c6b3a",{rz:-.1});for(let k=0;k<6;k++){const a=k*1.047;P(BALL,x+.15+Math.cos(a)*.9,H_-.1,z+Math.sin(a)*.9,1.9,.18,.55,"#2f9e44",{ry:-a,rz:-.25});}});}
 if(id==="candy"){[[5,-5.5,1],[7,-12,1.5]].forEach(([s,z,k],n)=>layer(s,z,n?.6:.95,L,R,(x,Z,h,i)=>{const H_=(2+h*2)*k;P(CYL,x,H_/2,Z,.22*k,H_,.22*k,"#ffffff");P(CYL,x,H_,Z,1.9*k,.35,1.9*k,["#ff5c9d","#7ad7ff","#ffd54a","#9b7bff"][Math.abs(i)%4],{rx:1.5708});ball(x,H_,Z+.25,.7*k,.7*k,.2,"#ffffff");}));
  layer(14,-22,.3,L-20,R+20,(x,z,h)=>ball(x,-1,z,14,10+h*5,8,h>.5?"#ffb3d9":"#c9a7ff"));}
 if(id!=="space")layer(13,-17,.15,L-20,R+20,(x,z,h)=>{const y=9+h*3.5,c=id==="volcano"?"#8a6f80":"#ffffff";ball(x,y,z,3,1.4,1.4,c,{e:.75});ball(x+1.2,y+.4,z,2.2,1.6,1.4,c,{e:.75});ball(x-1.3,y-.1,z,1.8,1,1.2,c,{e:.75});});
}

/* things in play */
function obstacleModel(o){const x=wx(o.x+o.w/2),y=wy(o.y+o.h),w=o.w*K,h=o.h*K,cy=y+h/2;shadow(x,w*1.4);
 if(o.type==="crate"){put(BOX,x,cy,0,w,h,w,"#a8682f");[-1,1].forEach(s=>{put(BOX,x,cy+s*h*.43,0,w*1.05,h*.14,w*1.05,"#6e4119");put(BOX,x+s*w*.43,cy,0,w*.14,h*1.02,w*1.05,"#6e4119");});put(BOX,x,cy,w*.52,w*1.1,h*.1,.05,"#6e4119",{rz:.75});}
 else if(o.type==="rock"){put(ROCK,x,cy-.05,0,w*1.15,h*1.12,w*1.15,"#84878c");put(ROCK,x+w*.35,y+h*.22,.45,w*.5,h*.45,w*.5,"#6c6f75");}
 else if(o.type==="cactus"){const c="#1c9c43";put(CYL,x,cy,0,w*.46,h,w*.46,c);put(BALL,x,y+h,0,w*.46,w*.35,w*.46,c);[-1,1].forEach(s=>{const ay=y+h*(s<0?.45:.6);put(BOX,x+s*w*.28,ay,0,w*.4,.2,.25,c);put(CYL,x+s*w*.42,ay+h*.15,0,.25,h*.34,.25,c);});}
 else if(o.type==="barrier"){[-1,1].forEach(s=>put(BOX,x+s*w*.38,cy,0,.18,h,1.5,"#555555"));put(BOX,x,y+h*.75,0,w,h*.34,1.7,"#ff3030");put(BOX,x,y+h*.75,0,w*1.02,h*.1,1.72,"#ffffff");put(BOX,x,y+h*.3,0,w*.95,h*.2,1.6,"#ff3030");}
 else if(o.type==="moving"){put(BOX,x,cy,0,w*.85,h*.85,w*.85,"#8e44ad",{ry:frame*.05});put(BALL,x,cy,0,w*.55,h*.55,w*1.05,"#d9a6ff",{e:.5});}
 else if(o.type==="low"){put(BOX,x,cy,0,w,h,1.6,"#965b27");for(let i=-1;i<=1;i++)put(CONE,x+i*w*.3,y+h+.1,0,.25,.25,.25,"#cfd3d8");}
 else{put(CYL,x,cy,0,w,h,w,"#a65a25");[.2,.8].forEach(k=>put(CYL,x,y+h*k,0,w*1.06,h*.1,w*1.06,"#3f444a"));}
}
function enemyModel(e){const x=wx(e.x+e.w/2),y=wy(e.y+e.h/2),f=Math.sin(frame*.35+e.phase);shadow(x,1,.18);
 if(e.type==="ufo"){put(BALL,x,y-.05,0,1.5,.45,1.5,"#7b4dff");put(BALL,x,y+.18,0,.75,.65,.75,"#9ff6ff",{a:.75,e:.3});for(let i=0;i<e.hp;i++){const a=frame*.07+i*2.09;put(BALL,x+Math.cos(a)*.65,y-.12,Math.sin(a)*.65,.18,.18,.18,"#ffe600",{e:1});}put(CONE,x,y-.75,0,.9,1,.9,"#b8f6ff",{a:.22,e:1});}
 else if(e.type==="drone"){put(BOX,x,y,0,.75,.42,.6,"#596b83");put(BALL,x-.38,y,0,.25,.25,.25,"#ff3b30",{e:1});[[-.5,-.5],[.5,-.5],[-.5,.5],[.5,.5]].forEach(([a,b])=>{put(BOX,x+a*.7,y+.2,b*.7,.08,.18,.08,"#2b323d");put(BOX,x+a*.7,y+.32,b*.7,.65,.03,.09,"#dfe8f2",{ry:frame*.9});});}
 else{const bat=e.type==="bat",c=bat?"#5b2a70":"#d62828";put(BALL,x,y,0,.95,.6,.55,c);put(BALL,x-.45,y+.14,0,.5,.48,.48,c);
  [-1,1].forEach(s=>{put(bat?PYR:BALL,x+.08,y+.12+f*.28,s*.62,bat?.7:.6,bat?.14:.1,.9,bat?"#3c1850":"#a61b1b",{rx:-s*f*.7});put(BALL,x-.65,y+.22,s*.13,.14,.14,.1,"#ffffff",{e:.7});put(BALL,x-.71,y+.22,s*.14,.07,.07,.06,bat?"#ff2020":"#111111",{e:1});});
  if(bat)[-.15,.15].forEach(z=>put(CONE,x-.4,y+.45,z,.16,.3,.16,c));else{put(CONE,x-.78,y+.08,0,.2,.35,.2,"#ffb300",{rz:1.5708});put(PYR,x+.58,y+.05,0,.18,.5,.4,"#a61b1b",{rz:-1.5708});}}
}
function bossModel(){const x=wx(boss.x+boss.w/2),y=wy(boss.y+boss.h/2),w=boss.w*K,h=boss.h*K,flash=boss.fire<6;shadow(x,w,.22);
 const c=flash?"#a83ac8":"#702090";put(BALL,x,y,0,w*1.05,h*1.1,2.6,c);[-1,1].forEach(s=>{put(CONE,x+s*w*.28,y+h*.62,0,.65,1.2,.65,"#e8e0c8",{rz:-s*.45});
  put(BALL,x-w*.4,y+h*.14,s*.62,.6,.55,.55,"#ffffff",{e:.4});put(BALL,x-w*.5,y+h*.13,s*.62,.3,.3,.3,"#ff1f1f",{e:1});put(BOX,x-w*.49,y+h*.34,s*.62,.18,.16,.8,"#250833",{rx:s*.45});
  put(BALL,x+.2,y-.1+Math.sin(frame*.15)*.3*s,s*1.55,1.2,.9,.5,c);});
 put(BOX,x-w*.45,y-h*.22,0,.5,.4,1.3,"#1a0420");for(let i=-2;i<=2;i++)put(CONE,x-w*.55,y-h*.14,i*.26,.18,.3,.18,"#ffffff",{rx:3.1416});
}
function powerModel(p){if(p.type==="chest"){const x=wx(p.x+19),y=wy(p.y+34);shadow(x,1.3);put(BOX,x,y+.3,0,.95,.55,.75,"#8d5524");put(CYL,x,y+.58,0,.62,.95,.75,"#b5732f",{rz:1.5708});[-.3,.3].forEach(k=>put(BOX,x+k,y+.42,0,.12,.85,.8,"#ffd700",{e:.35}));put(BALL,x-.5,y+.45,0,.2,.25,.2,"#ffd700",{e:.8});return;}
 const c={shield:"#00d9ff",rapid:"#ff4444",boost:"#ff9900",magnet:"#cc66ff",double:"#ffe600",slow:"#8affff",heart:"#ff6fae",bomb:"#444455",jet:"#ff8c00"}[p.type],x=wx(p.x+15),y=wy(p.y+15)+Math.sin(frame*.1)*.12;shadow(x,.7,.18);
 put(BALL,x,y,0,.75,.75,.75,c,{e:.55});put(BALL,x,y,0,1.15,1.15,1.15,c,{a:.25,e:1});put(CYL,x,y,0,1.3,.07,1.3,"#ffffff",{a:.7,e:1,rx:frame*.05,rz:.4});}
function weatherModel(){if(weather!=="Rain"&&weather!=="Snow")return;const snow=weather==="Snow";for(let i=0;i<(snow?90:70);i++){const sp=snow?.05:.45,x=((hash(i)*40-travel*K*.3-(snow?Math.sin(frame*.02+i):frame*.08))%40+40)%40-6,y=12-((hash(i+99)*13+frame*sp)%13),z=hash(i+7)*10-5;put(snow?BALL:BOX,x,y,z,snow?.09:.025,snow?.09:.6,snow?.09:.025,snow?"#ffffff":"#8fb4e8",{a:.75,e:1,rz:snow?0:-.2});}}
const SKY={forest:"#8ed6ff",beach:"#7fe0f5",desert:"#ffc36b",city:"#8797ad",snow:"#c9eaff",volcano:"#593b54",space:"#11152e",candy:"#ffc6e5"};

function sync(){const x=hud.offsetLeft+hud.clientLeft,y=hud.offsetTop+hud.clientTop,w=hud.clientWidth,h=hud.clientHeight,d=Math.min(2,window.devicePixelRatio||1);
 Object.assign(glc.style,{left:x+"px",top:y+"px",width:w+"px",height:h+"px"});const pw=Math.max(1,Math.round(w*d)),ph=Math.max(1,Math.round(h*d));if(glc.width!==pw||glc.height!==ph){glc.width=pw;glc.height=ph;}return[w||W,h||VH];}
function begin(w,h,sky,fn,ff){gl.viewport(0,0,w,h);gl.enable(gl.DEPTH_TEST);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);gl.clearColor(...sky,1);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);gl.uniformMatrix4fv(U.VP,false,VP);gl.uniform3fv(U.F,sky);gl.uniform1f(U.L,light);gl.uniform1f(U.FN,fn);gl.uniform1f(U.FF,ff);}

function render3D(){
 const[cw,ch]=sync(),aspect=cw/ch;
 if(frame<lastFrame)travel=0;const step=Math.max(0,frame-lastFrame);lastFrame=frame;travel+=step*(speed+(boost>0?3:0))*(slow>0?.55:1)*(easy()?.72:1);
 const tall=aspect<1.4,key=W+"/"+aspect.toFixed(3);
 const R=W*K,pts=[];[.5,R].forEach(x=>[-.4,10.4].forEach(y=>[-1.2,1.2].forEach(z=>pts.push([x,y,z]))));
 if(key!==camKey){camKey=key;VP=null;}
 const base=VP||camera(aspect,tall?.27:.28,tall?.22:.2,[R*.5,3,0],pts);VP=base;
 let view=base;if(shake&&!data.settings.reducedMotion){view=new Float32Array(base);view[12]+=random(-.2,.2);view[13]+=random(-.2,.2);}
 const id=worldId(),sky=rgb(SKY[id]||SKY.forest).map(v=>night&&id!=="space"?v*.42:v);light=night?.68:1;
 const keep=VP;VP=view;const foggy=weather==="Fog";begin(glc.width,glc.height,sky,foggy?camDist*.7:camDist+9,foggy?camDist+16:camDist+75);VP=keep;
 parent=null;scenery(id);
 // faint guide showing the height your shot will travel
 if(!gameOver){const gy=wy(dog.y+30);for(let i=0;i<9;i++)put(BALL,wx(dog.x+135+i*42),gy,0,.11,.11,.11,"#ffffff",{a:.55-i*.05,e:1});}
 obstacles.forEach(obstacleModel);enemies.forEach(enemyModel);
 coins.forEach(c=>{const x=wx(c.x+9),y=wy(c.y+9);put(CYL,x,y,0,.58,.12,.58,"#ffd000",{rx:1.5708,ry:frame*.09+c.x*.01,e:.35});put(CYL,x,y,0,.32,.15,.32,"#fff3a0",{rx:1.5708,ry:frame*.09+c.x*.01,e:.6});shadow(x,.45,.14);});
 powerups.forEach(powerModel);
 bullets.forEach(b=>{const x=wx(b.x+10),y=wy(b.y+3.5);put(BALL,x,y,0,.65,.24,.24,"#ffe000",{e:1});put(BALL,x-.45,y,0,.8,.16,.16,"#ff9100",{a:.6,e:1});});
 if(boss)bossModel();
 bossShots.forEach(b=>{const x=wx(b.x+10),y=wy(b.y+8);put(BALL,x,y,0,.55,.55,.55,"#ff3a1a",{e:1});put(BALL,x+.2,y,0,.95,.75,.75,"#ffb020",{a:.4,e:1});shadow(x,.6,.2);});
 const lift=Math.max(0,wy(dog.y+dog.h)),dx=wx(dog.x+44),low=sliding?.62:1;
 shadow(dx,2.2-Math.min(1.2,lift*.25),.35);
 if(!(dog.hit>0&&!gameOver&&Math.floor(dog.hit/6)%2)){const c=gameOver&&!won?Math.min(1,(performance.now()-crashAt)/600):0;parent=trs(dx-c,lift+Math.sin(c*3.1416)*1.8,0,1.05,1.05*low,1.05,0,0,c*3.1416+(dog.ground?0:Math.max(-.35,Math.min(.35,-dog.vy*.02))));if(jet>0){put(CYL,-.2,1.35,.3,.4,1,.4,"#9aa4b2",{rz:1.5708});put(CONE,-1.2,1.35,.3,.35,1,.35,"#ffb02e",{rz:1.5708,e:1});}dogModel(data.dog,frame*.45,!dog.ground);hatModel();parent=null;}
 if(replay.length&&ghostIndex<replay.length){const g=replay[ghostIndex++];put(BOX,dx,wy(g.y+dog.h)+.7,-1.4,1.6,.8,.7,"#ffffff",{a:.18,e:1});}
 if(shield>0)put(BALL,dx+.1,lift+.95,0,3.4,2.7,2.4,"#00e5ff",{a:.25,e:.6});
 if(fever>0)for(let i=0;i<10;i++){const a=frame*.15+i*.628;put(BALL,dx+Math.cos(a)*1.8,lift+1+Math.sin(a)*1.4,Math.sin(a*2)*.6,.25,.25,.25,`hsl(${(i*36+frame*8)%360},100%,55%)`,{e:1});}
 if(ring>0){const r=(31-ring)*.75;for(let i=0;i<30;i++){const a=i*.2094;put(BALL,dx+Math.cos(a)*r,lift+1+Math.sin(a)*r,0,.5,.5,.5,"#ffe600",{a:ring/30,e:1});}}
 particles.forEach((p,i)=>put(BOX,wx(p.x),wy(p.y),(i%3-1)*.4,.16,.16,.16,"#ffd700",{e:1,rz:p.life*.3}));
 if(lv()){const fx=dx+(lv().length-frame)*(speed*(easy()?.72:1))*K;if(fx<R+25){[-2.1,2.1].forEach(z=>put(CYL,fx,2.5,z,.22,5,.22,"#eeeeee"));for(let i=0;i<10;i++)for(let j=0;j<2;j++)put(BOX,fx,4.5+j*.45,-1.89+i*.42,.12,.45,.42,(i+j)%2?"#111111":"#ffffff");}}
 weatherModel();flush();
}

function hud2D(){
 ctx.clearRect(0,0,W,VH);ctx.save();ctx.translate(0,VH-H);
 if(weather==="Fog"){ctx.fillStyle="rgba(220,230,240,.12)";ctx.fillRect(0,H-VH,W,VH);}
 drawProgress();
 if(boss){const y=H-VH+(lv()?68:22);ctx.fillStyle="#222";ctx.fillRect(W/2-200,y,400,16);ctx.fillStyle="#ff3333";ctx.fillRect(W/2-200,y,400*boss.hp/boss.max,16);ctx.strokeStyle="white";ctx.lineWidth=2;ctx.strokeRect(W/2-200,y,400,16);}
 ctx.restore();ctx.textAlign="center";
 const label=(t,x,y,size,col,lane=0)=>{if(back&&x>FAR)return;const[a,b]=back?projectAt(laneX(lane),wy(y),zOf(x)):project(x,y);ctx.font=`bold ${size}px Arial`;ctx.lineWidth=4;ctx.strokeStyle="rgba(0,0,0,.75)";ctx.strokeText(t,a,b);ctx.fillStyle=col;ctx.fillText(t,a,b);};
 powerups.forEach(p=>{if(p.type!=="chest")label(p.type.toUpperCase(),p.x+15,p.y-18,16,"#fff",p.lane);});
 obstacles.forEach(o=>{if(o.warning&&o.x>dog.x+230&&o.x<far())label("!",o.x+o.w/2,o.y-35,34,"#ff3333",o.lane);});
 pops.forEach(p=>label(p.t,back?dog.x+60:p.x,p.y,22,"#fff",dog.lx));
 if(fever>0){ctx.strokeStyle=`hsl(${(frame*12)%360},100%,55%)`;ctx.lineWidth=12;ctx.strokeRect(6,6,W-12,VH-12);}
 ctx.textAlign="left";ctx.font="bold 18px Arial";ctx.fillStyle="rgba(0,0,0,.6)";ctx.fillRect(14,VH-42,190,28);ctx.fillStyle=fever>0?"#ffe600":"#fff";ctx.fillText(fever>0?`🔥 FEVER ${Math.ceil(fever/60)}s`:`🔥 Fever ${streak}/15 coins`,24,VH-22);
 drawFun();if((paused||gameOver)&&!crashing()){const m=VH/2;ctx.fillStyle="rgba(0,0,0,.65)";ctx.fillRect(0,0,W,VH);ctx.fillStyle="white";ctx.textAlign="center";ctx.font="bold 52px Arial";ctx.fillText(gameOver?(won?"LEVEL COMPLETE!":"GAME OVER"):"PAUSED",W/2,m-70);ctx.font="24px Arial";ctx.fillText(gameOver?`Score: ${Math.floor(score)}  ·  Coins: ${runCoins}`:isTouch?"Tap to continue":"Press ▶ or P to continue",W/2,m-22);
  if(gameOver){if(won)ctx.fillText("★".repeat(lastStars)+"  +"+earned+" coins",W/2,m+20);ctx.fillStyle="#ffe066";summary.forEach((t,i)=>ctx.fillText(t,W/2,m+62+i*32));}ctx.textAlign="left";}
}

/* ---- behind-the-dog camera ---- */
const KZ=1/30,LANE=2.4,zOf=x=>-(x-154)*KZ,laneX=l=>l*LANE,TURN=Math.PI/2;
function lookCam(aspect){
 const tv=Math.max(.46,.43/aspect),lift=Math.max(0,wy(dog.y+dog.h)),eye=[dog.lx*LANE*.55,8.4+lift*.8,10.2],at=[dog.lx*LANE*.4,.7+lift*.75,-6.5];
 const norm=v=>{const l=Math.hypot(...v);return v.map(a=>a/l);},cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]],dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
 const d=norm(eye.map((v,i)=>v-at[i])),r=norm(cross([0,1,0],d)),u=cross(d,r),fy=1/tv,n=.5,f=400;
 const V=new Float32Array([r[0],u[0],d[0],0,r[1],u[1],d[1],0,r[2],u[2],d[2],0,-dot(r,eye),-dot(u,eye),-dot(d,eye),1]);
 return mul(new Float32Array([fy/aspect,0,0,0,0,fy,0,0,0,0,(f+n)/(n-f),-1,0,0,2*f*n/(n-f),0]),V);}
function projectAt(X,Y,Z){const m=VP,w=m[3]*X+m[7]*Y+m[11]*Z+m[15];return[((m[0]*X+m[4]*Y+m[8]*Z+m[12])/w+1)/2*W,(1-(m[1]*X+m[5]*Y+m[9]*Z+m[13])/w)/2*VH];}
// place a side-view model into a lane, facing along the road
function inLane(lane,x,fn,scale=1){parent=trs(laneX(lane),0,zOf(x),scale,scale,scale,0,TURN);fn();parent=null;}
function roadside(id){
 const P=put,box=(x,y,z,sx,sy,sz,c,o)=>P(BOX,x,y+sy/2,z,sx,sy,sz,c,o),cone=(x,y,z,w,h,c)=>P(CONE,x,y+h/2,z,w,h,w,c),ball=(x,y,z,sx,sy,sz,c,o)=>P(BALL,x,y,z,sx,sy,sz,c,o);
 const[grass,path]=SKINS[id]||SKINS.forest,line=id==="space"?"#777cff":"#ffffff";
 box(0,-1.2,-60,200,1,170,grass);box(0,-.3,-60,7.6,.3,170,path);
 [-3.75,3.75].forEach(x=>box(x,-.28,-60,.22,.36,170,line,{e:id==="space"?1:0}));
 const along=(spacing,factor,len,fn)=>{const off=travel*KZ*factor,first=Math.floor(off/spacing)-3;for(let i=first;i<first+len/spacing+4;i++)fn(-(i*spacing-off),i);};
 along(3,1,75,z=>[-1.2,1.2].forEach(x=>box(x,-.01,z,.12,.03,1.4,line,{a:.7})));
 [-1,1].forEach(s=>{
  along(5.5,1,85,(z,i)=>{const h=hash(i*7+s*13),k=hash(i*3+s),x=s*(5.6+k*2.5),X2=s*(11+h*5);
   if(id==="forest"||id==="snow"){const g=id==="snow"?"#6a9a92":"#2c7d3e";[[x,1],[X2,1.5]].forEach(([px,m])=>{const H_=(2.2+h*2)*m;box(px,0,z,.4,1,.4,"#6d4c2f");cone(px,.7,z,1.9*m,H_*.75,g);cone(px,.7+H_*.4,z,1.4*m,H_*.6,g);if(id==="snow")cone(px,.7+H_*.72,z,.65*m,H_*.3,"#ffffff");});}
   else if(id==="desert"){const c="#2e8b57";P(CYL,x,1.2+h*.4,z,.5,2.4+h,.5,c);P(CYL,x-.5,1.4,z,.7,.28,.28,c);P(CYL,x-.82,1.85,z,.28,.9,.28,c);P(CYL,x+.5,1.1,z,.7,.28,.28,c);P(CYL,x+.82,1.5,z,.28,.9,.28,c);ball(X2+s*3,-.2,z,7,2+h*2.5,5,"#e0b060");}
   else if(id==="city"){const H_=4+h*8,X=s*(7.4+k);box(X,0,z,3.2,H_,4.6,["#56657a","#6d5f73","#4a6a72"][Math.abs(i)%3]);for(let y=1;y<H_-.6;y+=1.4)for(let j=-1;j<=1;j+=2)box(X-s*1.63,y,z+j*1.1,.05,.65,.8,hash(i*31+y*9+j+s)<.65?"#ffe066":"#2a303c",{e:.8});P(CYL,s*4.5,1.4,z-2.6,.12,2.8,.12,"#333a44");ball(s*4.5,2.9,z-2.6,.4,.4,.4,"#fff2a8",{e:1});}
   else if(id==="volcano"){P(ROCK,x+s,.5+h*.4,z,1.6+h,1.4+h*2,1.6,"#2d2026");P(CYL,s*(5+h),.02,z-2.5,2.2,.06,2,"#ff6b24",{e:1});cone(X2+s*5,-1,z,7,5+h*6,"#3b2832");if(h>.6)ball(X2+s*5,4+h*6,z,1.3,.9,1.3,"#ff6b24",{e:1});}
   else if(id==="space"){P(ROCK,x,.4+h,z,1+h,1+h*1.8,1,"#4a4e75");ball(x,2.5+h*2,z,.3,.3,.3,"#9be8ff",{e:1});if(h>.75)ball(X2+s*6,6+k*6,z,3,3,3,k>.5?"#ff9f6b":"#8f7bff");}
   else if(id==="beach"){if(s<0){const H_=3+h*1.5;P(CYL,x,H_/2,z,.36,H_,.36,"#9c6b3a");for(let j=0;j<6;j++){const a=j*1.047;P(BALL,x+Math.cos(a)*.85,H_,z+Math.sin(a)*.85,1.8,.18,.55,"#2f9e44",{ry:-a,rz:-.25});}}else{box(32,-.4,z,50,.3,5.6,"#2b9fd6");box(7.4+Math.sin(frame*.03+i),-.09,z,.3,.03,3,"#ffffff",{e:.5});if(h>.55){P(CYL,5.2,.8,z,.1,1.6,.1,"#eeeeee");cone(5.2,1.5,z,2,.7,h>.8?"#ff5c5c":"#ffb02e");}}}
   else{const H_=2+h*2;P(CYL,x,H_/2,z,.22,H_,.22,"#ffffff");P(CYL,x,H_,z,1.8,.35,1.8,["#ff5c9d","#7ad7ff","#ffd54a","#9b7bff"][Math.abs(i+s)%4],{rx:TURN});ball(x,H_,z+.24,.65,.65,.2,"#ffffff");ball(X2+s*3,-.5,z,6,4+h*3,5,h>.5?"#ffb3d9":"#c9a7ff");}
  });
 });
 // horizon
 const far_={forest:"#4f8f6a",snow:"#b9cfe2",desert:"#c8923f",volcano:"#3b2832",beach:"#4fb8c9",candy:"#c9a7ff",city:"#6d7c94"}[id];
 if(far_)for(let i=-4;i<=4;i++)cone(i*17+hash(i)*7,-2,-92-hash(i+4)*8,24,9+hash(i+9)*9,far_);
 if(id==="space")for(let i=0;i<110;i++)ball((hash(i)-.5)*120,hash(i+200)*40-1,-80,.25,.25,.25,"#ffffff",{e:1,a:.4+.6*hash(i+5)});
}
function wallModel(o){const d=o.w*KZ,x=0;shadow(0,2.4);
 put(BOX,x,1.75,0,d,3.1,2.05,"#e8542f");put(BOX,x,3.4,0,d*1.02,.22,2.1,"#ffffff");put(BOX,-d/2-.03,2.3,0,.06,1,1.7,"#9fe3ff",{e:.35});
 [-.62,.62].forEach(z=>put(BALL,-d/2-.05,.85,z,.14,.34,.34,"#fff3a0",{e:1}));for(let i=-2;i<=2;i++)put(BOX,-d/2-.07,1.38,i*.36,.05,.28,.18,i%2?"#111111":"#ffd21f",{rx:.5});
 [-.9,.9].forEach(z=>[-.3,.3].forEach(k=>put(CYL,k*d,.3,z,.6,.3,.6,"#1c1c1c",{rx:TURN})));put(BOX,0,6,0,.1,4.6,2,"#ff2a2a",{a:.16,e:1});}
function barModel(){shadow(0,1.4,.16);[-1.08,1.08].forEach(z=>put(BOX,0,1.3,z,.18,2.6,.14,"#555a66"));put(BOX,0,1.95,0,.34,1.15,2.15,"#ffd21f");for(let i=-2;i<=2;i++)put(BOX,-.19,1.95,i*.42,.05,1.1,.17,"#222222",{rx:.55});put(BALL,-.2,2.65,0,.25,.25,.25,frame%30<15?"#ff3030":"#ffffff",{e:1});}

function renderBack(){
 const[cw,ch]=sync();if(frame<lastFrame)travel=0;const step=Math.max(0,frame-lastFrame);lastFrame=frame;travel+=step*(speed+(boost>0?3:0))*(slow>0?.55:1)*(easy()?.72:1);
 VP=lookCam(cw/ch);if(shake&&!data.settings.reducedMotion){VP[12]+=random(-.2,.2);VP[13]+=random(-.2,.2);}
 const id=worldId(),sky=rgb(SKY[id]||SKY.forest).map(v=>night&&id!=="space"?v*.42:v);light=night?.68:1;const foggy=weather==="Fog";begin(glc.width,glc.height,sky,foggy?14:34,foggy?44:115);
 parent=null;roadside(id);
 const dx=laneX(dog.lx),lift=Math.max(0,wy(dog.y+dog.h)),visible=o=>o.x<FAR+80&&o.x>-60;
 if(!gameOver){const gy=wy(dog.y+30);for(let i=0;i<9;i++)put(BALL,dx,gy,zOf(dog.x+150+i*45),.13,.13,.13,"#ffffff",{a:.65-i*.06,e:1});}
 obstacles.filter(visible).forEach(o=>inLane(laneOf(o),o.x+o.w/2,()=>o.type==="wall"?wallModel(o):o.type==="bar"?barModel():obstacleModel({...o,x:-o.w/2})));
 enemies.filter(visible).forEach(e=>inLane(laneOf(e),e.x+e.w/2,()=>enemyModel({...e,x:-e.w/2}),1.2));
 coins.filter(visible).forEach(c=>{const x=laneX(laneOf(c)),y=wy(c.y+9),z=zOf(c.x+9);put(CYL,x,y,z,.7,.13,.7,"#ffd000",{rx:TURN,ry:frame*.09+c.x*.01,e:.35});put(CYL,x,y,z,.38,.16,.38,"#fff3a0",{rx:TURN,ry:frame*.09+c.x*.01,e:.6});put(CYL,x,.03,z,.5,.02,.35,"#000000",{a:.14,e:1});});
 powerups.filter(visible).forEach(p=>inLane(laneOf(p),p.x+p.w/2,()=>powerModel({...p,x:p.type==="chest"?-19:-15}),1.15));
 bullets.forEach(b=>{const x=laneX(laneOf(b)),y=wy(b.y+3.5),z=zOf(b.x+10);put(BALL,x,y,z,.28,.28,.75,"#ffe000",{e:1});put(BALL,x,y,z+.5,.18,.18,.9,"#ff9100",{a:.6,e:1});});
 if(boss)inLane(boss.lx,boss.x+30,()=>{const keep=boss.x;boss.x=-boss.w/2;bossModel();boss.x=keep;},.8);
 bossShots.forEach(b=>inLane(laneOf(b),b.x+10,()=>{const y=wy(b.y+8);put(BALL,0,y,0,.8,.8,.8,"#ff3a1a",{e:1});put(BALL,.3,y,0,1.4,1.1,1.1,"#ffb020",{a:.4,e:1});shadow(0,1,.25);}));
 shadow(dx,1.7-Math.min(1,lift*.2),.35);
 if(!(dog.hit>0&&!gameOver&&Math.floor(dog.hit/6)%2)){const low=sliding?.55:1,c=gameOver&&!won?Math.min(1,(performance.now()-crashAt)/600):0;parent=trs(dx+c*.7,lift+Math.sin(c*3.1416)*1.8,c*.8,1.12,1.12*low,1.55,c*1.5708,TURN+(dog.lane-dog.lx)*-.35+c*5,dog.ground?0:Math.max(-.3,Math.min(.3,-dog.vy*.018)));dogModel(data.dog,frame*.45,!dog.ground);hatModel();const wag=Math.sin(frame*.3)*.55,fur=data.dog==="rainbow"?`hsl(${(frame*4)%360},85%,60%)`:dogs.find(d=>d.id===data.dog).color;put(BOX,-1.12,1.42,wag*.22,.17,.75,.13,fur,{rx:wag,rz:.35});put(BALL,-1.25,1.76,wag*.45,.22,.24,.18,"#ffffff");parent=null;}
 if(jet>0){[-.42,.42].forEach(z=>{put(CYL,dx+z,lift+2.05,.35,.46,1.2,.46,"#9aa4b2",{rx:1.35});put(BALL,dx+z,lift+2.2,-.28,.46,.46,.46,"#e53935");put(CONE,dx+z,lift+1.75,1.25+Math.sin(frame*.8+z)*.15,.4,1.1,.4,"#ffb02e",{rx:1.75,e:1,a:.9});});}
 if(shield>0)put(BALL,dx,lift+1,0,2.5,2.6,3.4,"#00e5ff",{a:.22,e:.6});
 if(fever>0)for(let i=0;i<10;i++){const a=frame*.15+i*.628;put(BALL,dx+Math.cos(a)*1.5,lift+1.1+Math.sin(a)*1.4,Math.sin(a*2)*.7,.22,.22,.22,`hsl(${(i*36+frame*8)%360},100%,55%)`,{e:1});}
 if(ring>0){const r=(31-ring)*.7;for(let i=0;i<30;i++){const a=i*.2094;put(BALL,dx+Math.cos(a)*r,.6,Math.sin(a)*r,.5,.5,.5,"#ffe600",{a:ring/30,e:1});}}
 particles.forEach((p,i)=>put(BOX,laneX(p.lane||0)+p.vx*.1,wy(p.y),zOf(p.x),.18,.18,.18,"#ffd700",{e:1,rz:p.life*.3}));
 if(lv()){const fx=154+(lv().length-frame)*(speed*(easy()?.72:1));if(fx<FAR){const z=zOf(fx);[-3.9,3.9].forEach(x=>put(CYL,x,2.8,z,.25,5.6,.25,"#eeeeee"));for(let i=0;i<16;i++)for(let j=0;j<2;j++)put(BOX,-3.6+i*.48,5+j*.45,z,.48,.45,.14,(i+j)%2?"#111111":"#ffffff");}}
 if(weather==="Rain"||weather==="Snow"){parent=trs(0,0,-6,1,1,1);const k=travel;travel=0;weatherModelBack();travel=k;parent=null;}
 flush();
}
function weatherModelBack(){const snow=weather==="Snow";for(let i=0;i<(snow?90:70);i++){const sp=snow?.05:.45,x=hash(i)*24-12+(snow?Math.sin(frame*.02+i):0),y=12-((hash(i+99)*13+frame*sp)%13),z=hash(i+7)*22-11;put(snow?BALL:BOX,x,y,z,snow?.1:.025,snow?.1:.6,snow?.1:.025,snow?"#ffffff":"#8fb4e8",{a:.75,e:1});}}
const flat=()=>data.settings.flat===true;
draw=function(){const off=flat();hud.classList.toggle("three",!off);glc.style.display=off?"none":"block";if(off)return draw2D();if(back)renderBack();else render3D();hud2D();};

/* 3D pictures for the dog collection */
const preview2D=dogPreview;
dogPreview=function(id,view){if(flat())return preview2D(id);const cv=document.createElement("canvas");cv.width=260;cv.height=210;cv.className="preview";
 const oldW=glc.width,oldH=glc.height,keep=[VP,camDist,light,frame];glc.width=260;glc.height=210;light=1.05;frame=view?view.frame:8;
 VP=camera(260/210,view?view.yaw:-.75,.2,[0,1,0],[[-1.5,0,-.6],[1.6,0,.6],[-1.5,2,-.6],[1.6,2,.6]]);begin(260,210,rgb("#8ed6ff"),900,999);
 put(CYL,0,-.12,0,3.6,.2,2.4,"#4caf50");parent=null;dogModel(id,view?frame*.3:0,false);if(view)hatModel();flush();cv.getContext("2d").drawImage(glc,0,0);
 glc.width=oldW;glc.height=oldH;[VP,camDist,light,frame]=keep;camKey="";return cv;};

const view=$("setView");view.value=data.settings.view==="side"?"side":"back";view.addEventListener("change",()=>{data.settings.view=view.value;save();setHint();});
const box=$("set3d");box.checked=!flat();box.addEventListener("change",()=>{data.settings.flat=!box.checked;save();});
render3DReady=true;setHint();
})();
refreshHero();

/* ---- replaces the old inline onclick="..." attributes (data-dr-* in the markup) ---- */
const ACTIONS={
 airDash:()=>airDash(),claimGift:()=>claimGift(),goHome:()=>goHome(),togglePause:()=>togglePause(),resetRun:()=>resetRun(),
 duck:()=>duck(),jump:()=>jump(),superBark:()=>superBark(),currentChapter:()=>currentChapter(),jumpLevel:()=>jumpLevel(),
 saveSettings:()=>saveSettings(),shootStop:()=>shootStop(),
 startGame:m=>startGame(m),openPage:id=>openPage(id),moveLane:d=>moveLane(d),turnChapter:d=>turnChapter(d),slide:v=>slide(v),
 shootStart:(a,e)=>shootStart(e),
 startLevelCurrent:()=>startLevel(Math.min(data.levels.unlocked,LEVELS.length)-1),
 startNextLevel:()=>startLevel(level+1),
 setEasyFromEl:(a,e,el)=>setEasy(el.checked),
 jumpLevelEnter:(a,e)=>{if(e.key==="Enter")jumpLevel();}
};
function runAction(spec,e,el){
 const k=spec.indexOf(":"),name=k<0?spec:spec.slice(0,k),raw=k<0?undefined:spec.slice(k+1);
 const arg=raw===undefined?undefined:raw==="true"?true:raw==="false"?false:raw!==""&&!isNaN(raw)?Number(raw):raw;
 if(ACTIONS[name])ACTIONS[name](arg,e,el);
}
["click","change","keydown","pointerdown","pointerup","pointercancel"].forEach(type=>root.addEventListener(type,e=>{
 const el=e.target.closest&&e.target.closest("[data-dr-"+type+"]");
 if(el&&root.contains(el))runAction(el.getAttribute("data-dr-"+type),e,el);
}));
root.addEventListener("pointerleave",e=>{ // does not bubble, so listen in the capture phase
 const el=e.target.closest&&e.target.closest("[data-dr-pointerleave]");
 if(el)runAction(el.getAttribute("data-dr-pointerleave"),e,el);
},true);

/* ---- controls used by NEXUS ---- */
return{
 setMusic(m){MUSIC=m||{};startMusic();},
 suspend(){shootStop();if(page==="gamePage"&&!paused&&!gameOver)togglePause();stopMusic();document.body.classList.remove("dr-lock");},
 resume(){fitView();refreshHero();document.body.classList.toggle("dr-lock",isTouch&&page==="gamePage");startMusic();}
};
}
