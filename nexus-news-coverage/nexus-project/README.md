# NEXUS: Milestone 4 + news sources + latest news only + Global / Personal feeds

The site lives in `site/`, which is what you deploy. Nothing about how the site looks or behaves has changed.

```
nexus-project/
  site/                              <-- deploy THIS folder
    index.html                         page structure, stylesheet links and script tags
    rss-check.html                     feed diagnostic page (open it on your live site if feeds do not appear)
    js/
      utils.js                         escapeHTML, getSafeURL, getTimeAgo, fetchWithTimeout
      storage.js                       getData, setData, getBookmarks, saved copies of bookmarked stories (localStorage)
      news-sources.js                  Hacker News, GDELT, RSS feeds, merging and de-duplication
      state.js                         the shared page state (Nexus.state)
      personal.js                      Personal feed: saved mode + interests, its own store, limits and fair-share list
      feed.js                          the pool of recent stories, the 50-story lists, rendering, headline clicks
      navigation.js                    sidebar links, active link, entering and leaving Games
      games-hub.js                     the game list, the hub screen, opening / closing a game
      search.js                        the search box
      modes.js                         the PERSONAL / GLOBAL switch, the interest-selection screen, "Edit interests"
      social.js                        like, save and comments
      app.js                           start-up and the 5-minute refresh (loads last)
    css/
      site.css                         layout, sidebar, news, comments, search
      games-hub.css                    the Games section: hub cards, game toolbar and frame
      responsive.css                   all @media rules
    games/dog-runner/
      markup.js                        the game's screens (HTML)
      dog-runner.css                   every game style, all scoped to #dogRunner
      game.js                          the game's code, start/stop hooks and music loader
      dog-runner-music.js              the soundtrack, unchanged, loaded on first Play
  proxy/                             optional own RSS proxy (Cloudflare Worker) + setup steps
  _legacy_backup/                    your ORIGINAL 4 files + SHA256SUMS.txt (untouched, read-only)
  tests/                             the 31-check suite, source / RSS / topic / latest / modes suites, fixtures and baseline
  package.json, .gitignore, README.md
```

### How the pieces talk to each other

* **Shared data** lives in one object, `Nexus.state` (`allStories`, `nextStoryIndex`, `isLoading`, `currentMode`,
  `searchQuery`). The code that used to say `currentMode` now says `state.currentMode`. That is the only text change
  inside the moved functions.
* **Calls between files** go through `window.Nexus`. Each file registers what it offers (for example
  `Nexus.feed.renderCurrentFeed`) and the files that need it pick it up by name at their top. Nothing calls back in a circle.
* **Games** register themselves as `window.NexusGames["<id>"]` with `start()` and `stop()`.
* Page globals are now just two names: `Nexus` and `NexusGames`.

### Script order (in `index.html`, top to bottom)

`utils` > `storage` > `news-sources` > `state` > `personal` > `feed` > game `markup` > game `game` > `games-hub` >
`navigation` > `search` > `modes` > `social` > `app`. A file only uses files above it. Put any new file before `app.js`.

### What changed in Milestone 4

* `script.js` is gone. Its contents moved, word for word, into `state.js`, `feed.js`, `games-hub.js`,
  `navigation.js`, `search.js`, `social.js` and `app.js`. Every one of your original lines is accounted for.
* Saved-data keys are unchanged: `nexusLikes`, `nexusBookmarks`, `nexusComments`, `dogRunnerUltimate_v1`. Three keys were
  added later: `nexusSavedStories` (see "Latest news only"), `nexusFeedMode` and `nexusInterests` (see "Personal and Global modes").
* Known quirks listed below are still present on purpose. Fix them as separate changes.

### RSS loading fix (read this if feeds do not appear)

If only Hacker News shows, the feeds are failing to load through the proxy. The site's console (F12, Console) prints
one line per failed feed, naming each proxy and why (for example `allorigins: Failed to fetch; codetabs: HTTP 429`),
and a summary line `NEXUS RSS: N of 60 feeds loaded`. **Open `rss-check.html` on your live site** (for example
`https://your-site.netlify.app/rss-check.html`) and press Run check: it tests every feed through every proxy from your
own browser and shows exactly which ones fail and how.

What the loader does now: tries your own proxy (if `CUSTOM_PROXY` is set), then allorigins, then codetabs, for each
feed; loads 6 feeds at a time instead of all 60 at once (the free proxies rate-limit bursts, one published figure
for allorigins is about 20 requests a minute); gives up on a proxy that keeps failing instead of waiting 8 seconds
per feed; treats an HTML error page as a failure and moves on; and shows whatever has arrived after 22 seconds.
For the most reliable setup, run your own proxy: see `proxy/README.md`.
One fix made while testing the topic filter: a single feed failing at once (for example a publisher 404) while five
others were still on their way was read as "the proxy is hanging", and every later feed then skipped allorigins. A
proxy is now only written off after 3 failures, or after a failure while the other requests to it have all been
waiting several seconds. There is a test for exactly this case.
Tests: `npm run test:rss` (real Chromium, 14 checks).

### News sources (60 RSS feeds + Hacker News + GDELT)

Edit `RSS_SOURCES` at the top of `site/js/news-sources.js` to add or remove a feed. Only **RSS 2.0** feeds work (the
reader looks for `<item>` entries; Atom and RDF feeds would show nothing). Use **English-language** feeds: titles with
no Latin letters or digits (for example Hindi or Arabic script) are treated as the same headline by the duplicate
remover, so only one of them would be kept (an existing behaviour, see Known quirks).

| Region | Source | Feed |
|---|---|---|
| Original | BBC News, The Guardian, Al Jazeera, Times of India, NDTV | unchanged |
| Europe | Euronews | euronews.com/rss |
| Europe | Kyiv Independent | kyivindependent.com/news-archive/rss/ |
| North America | NPR (World) | feeds.npr.org/1004/rss.xml |
| South America | MercoPress (Uruguay) | en.mercopress.com/rss/ |
| Africa | Africanews | africanews.com/feed/rss |
| Middle East | The Jerusalem Post (World News) | jpost.com/rss/rssfeedsinternational |
| Middle East | Arab News | arabnews.com/rss |
| Asia | Dawn (Pakistan) | dawn.com/feeds/home/ |
| Oceania | RNZ Pacific | rnz.co.nz/rss/pacific.xml |
| Oceania | RNZ New Zealand | rnz.co.nz/rss/national.xml |

Checked on 30 Nov 2026: each feed above answered with valid RSS 2.0, items with title, link and date, and
news from the previous 1 to 3 days.

**Considered and not added:** ABC Australia (ABC says its RSS feeds are no longer updated); The Star Malaysia and the
SCMP feed I could reach (months-old items); RNZ World (only 1 item); Arab News `rss.xml` (returns a web page, so the
working address is `/rss`); France 24, Japan Times, DW, CBC, News24, Straits Times, CNA, Bangkok Post, Rappler (I could
not check them live, so they were left out rather than guessed). Several are good candidates to try later.

**Limits to know about**

* The site reads feeds through free public proxies (allorigins, then codetabs). 60 feeds means up to 60 proxy requests per
  refresh (and again every 5 minutes while the page is open). If that proxy is slow, rate-limits you, or a publisher blocks it, that feed shows nothing and the others
  still load. If this becomes a problem, the fix is your own tiny proxy (for example a Netlify function).
* A feed that returns a web page instead of RSS (an "access denied" page, say) is skipped silently. Other failures
  also print a console warning.
* Headlines that differ even slightly are not treated as duplicates (the same wire story with different wording shows
  twice). Identical headlines and identical links are removed.
* Dawn's feed is large (hundreds of KB), so it is the slowest to arrive.
* Asia, Africa, North America and South America each have one feed. More can be added in one line each.

**Testing the sources:** `npm run test:sources` runs 52 checks (configuration, topic coverage, requests, parsing of every
date format and link style, links preserved, merge, sort, duplicates, every new feed's cards appearing in the page,
like/save, desktop and phone layout, and each of the 39 new feeds failing in a different way). It uses made-up feed
data shaped like the real feeds, so it proves the code, not that a publisher's feed is up today. The 31 baseline
checks are unchanged except one number: the feed-request count went from 5 to 15 (international expansion) and then
to 44 (topic expansion) and then to 60 (coverage pass). The previous baselines are in `tests/baseline/history/`.

#### Coverage pass (16 feeds added for the interests with the least news)
Added one line each in `RSS_SOURCES`, chosen for publisher diversity (different publishers, not more BBC / Guardian):
Technology & AI: BBC Technology. Startups: Crunchbase News, EU-Startups, Sifted, Inc42 (Startups had one publisher, TechCrunch).
Business & Finance: NYT Business. Science & Space: NASA, Nature. Gaming: Eurogamer, Rock Paper Shotgun, Polygon.
Entertainment & Music: The Guardian Music, NYT Movies. Health: NYT Health. Culture & Society: NYT Arts, The Guardian Culture.
**These 16 URLs come from the publishers' own feed lists or feed directories (BBC, Guardian, NASA, NYT, Nature, Eurogamer,
Rock Paper Shotgun, Polygon, Crunchbase News, EU-Startups, Sifted, Inc42). None was fetched live from the real publisher
here, so none is "verified": check them with `rss-check.html` on your live site.** A feed that fails only drops itself.
If you use the optional own proxy, **redeploy `proxy/cloudflare-worker.js`**: the new hosts were added to its allow-list.
Not added for lack of a documented feed URL: WHO news (Health), Kotaku/GameSpot were left out to avoid more Gaming volume.
Remaining gaps: Sports (3 feeds, all high volume), Health (4 feeds, no research/medical-journal source), Technology & AI
(no dedicated AI publisher). Personal keeps 40 stories per interest, so these interests are now deeper but still bounded
by their feeds.

#### Topic coverage (29 feeds added in the topics expansion)

The names are what appears on each card, and the search box matches them, so typing "NPR Health" or "ESPN" finds
that source's stories.

| Topic | Feeds | How each was checked |
|---|---|---|
| Technology and AI | NPR Technology, CBS News Technology, Ars Technica | NPR and CBS: fetched 30 Nov. Ars Technica: structure checked from a saved copy (Oct 2026) |
| Startups | TechCrunch, TechCrunch Startups, Crunchbase News, EU-Startups, Sifted, Inc42 | TechCrunch: structure checked from a saved copy (Dec 2025). Startups feed: address from the publisher's feed list |
| Business and finance | CBS MoneyWatch, BBC Business, The Guardian Business, NYT Business | MoneyWatch: fetched 30 Nov. BBC and Guardian: same feed families as your existing BBC and Guardian feeds, addresses from their feed lists |
| Science and space | ScienceDaily, Space.com, NPR Science, NASA, Nature | all three fetched 30 Nov |
| World politics | NPR Politics, BBC Politics, The Guardian Politics | NPR: fetched 30 Nov. BBC and Guardian: as above |
| Gaming | GamesRadar+, PC Gamer, IGN, Eurogamer, Rock Paper Shotgun, Polygon | GamesRadar+ and PC Gamer use the same publisher platform as Space.com (a GamesRadar tag feed was fetched 27 Nov); addresses from feed lists. IGN: listed by its feed directory and seen in a saved copy |
| Entertainment and music | NPR Music, Variety, BBC Entertainment, The Guardian Music, NYT Movies | NPR Music: fetched 30 Nov. Variety and BBC: addresses from feed lists |
| Sports | ESPN, Sky Sports, BBC Sport | ESPN and Sky Sports: fetched 30 Nov. BBC Sport: address from the BBC feed list |
| Health | NPR Health, CBS News Health, BBC Health, NYT Health | NPR and CBS: fetched 30 Nov. BBC: as above |
| Culture and society | NPR Culture, The Week Culture & Life, CS Monitor Culture, NYT Arts, The Guardian Culture | all three fetched 30 Nov |

"Fetched 30 Nov" means the feed was opened and read: RSS 2.0, a title, link and date on each item, newest item within
the last few days. The others are the best available evidence short of opening them (see the limits below). Any feed that
fails simply shows nothing.

**Considered and not used (topics):** Smithsonian culture (2 items, last updated August); VentureBeat (newest items
months old); The Next Web (cached copies stopped in spring); Neowin entrepreneurs (2023); CS Monitor technology (months
old); Phys.org and TechXplore (newest items weeks old); Tom's Hardware PC gaming (newest item October); The Verge
(Atom, which this reader cannot parse); Rolling Stone, Hollywood Reporter, Pitchfork, Billboard, Wired, Crunchbase
News (could not be checked at all).

**Extra limits from the topic feeds**

* Some feeds are big (Space.com, GamesRadar+, PC Gamer are hundreds of KB to over 1 MB), so they arrive last and may
  time out on a slow connection. That only drops that feed.
* Space.com also publishes shopping-deal posts, and Sky Sports publishes live-match pages. They are real items from the
  feed and are shown as they are.
* The home page shows everything newest-first, and Personal mode (next section) is where topics matter.

### Global and Personal feeds

A switch at the top of the news feed chooses how Home is built. The choice and the interests are remembered
(localStorage keys `nexusFeedMode` and `nexusInterests`); nothing is saved until the person makes a choice.
The topic chips and the sidebar CATEGORIES section were removed: topics now live only in Personal.

* **GLOBAL** (default): one general feed across all topics, no filters: the 50 newest stories of the last 7 days, newest
  first, from every feed including the general-news feeds and GDELT.
* **PERSONAL:** its **own** collection, not a filter of Global's.
  * The first time Personal is chosen, an **interest-selection screen** replaces the feed (pick one or more of the 10
    topics, "Start my feed" or "Use Global instead" / Escape). **Edit interests** reopens it.
  * Personal asks only the feeds whose topic is one of your interests (and Hacker News for Technology & AI), so it shows
    recent stories that are not among Global's 50. It never adds other topics, general news or GDELT, and has no
    "discovery" stories. Nothing older than 7 days is shown (`MAX_AGE` in `js/personal.js`).
  * **Its own limits** (`js/personal.js`): keep the 40 newest stories per interest (`COLLECT_PER_INTEREST`), show up to 60
    (`DISPLAY_LIMIT`). Interests take turns (fair share: three interests with plenty of news show 20 each), then the list
    is shown newest first. A quiet interest simply contributes fewer stories; no recent stories at all shows
    "No recent stories in your interests right now".
  * **Look:** heading "Your Feed" ("FROM YOUR INTERESTS"), a **Following** row with your interests as pills, a story count
    and the Edit interests button, and a small topic tag on every card.
* **Search** uses the current mode's own collection (Global: the 50 newest matches among all recent stories; Personal: the
  newest matches in its own stories). Clearing it shows the mode's feed.
* **Trending and Explore** follow the mode. **Bookmarks**, likes and comments do not depend on the mode.
* **Topic classification is unchanged**: every story still carries the topic of its feed (see "How an article gets its
  topic" below); Personal uses it.

**How the two feeds share data and requests**
* `state.allStories` is Global's pool; `state.personalStories` is Personal's store. Each refresh cycle creates one
  *request share* (`createShare()` in `js/news-sources.js`): a feed URL is fetched once per cycle even if both collections
  need it, and a share younger than 60 seconds is reused, so switching modes or saving interests sends no requests.
* With Personal saved, a refresh asks the interest feeds first and shows Personal before the other feeds finish.
* The existing 5-minute refresh (unchanged timer) refreshes both collections. Saved copies (`nexusSavedStories`) are kept
  for stories from either collection, so bookmarks, likes and comments work the same for Personal stories.

**Honest limit:** how many stories Personal can show depends on the feeds NEXUS already reads: about 2-3 per topic.
Adding more feeds for a topic (one line each in `RSS_SOURCES`) is what gives more depth. All tests use simulated feeds;
live publishers and proxies are not verified by them.

**How to try it yourself** (serve over http, e.g. `npm run serve`, or your Netlify site):
1. Open NEXUS (Global, no chips, no CATEGORIES in the sidebar). Click **PERSONAL**, pick Gaming, Technology & AI and
   Music, then **Start my feed**.
2. You should see only those topics, tagged on each card, with the Following row. Switch to **GLOBAL** and back: instant.
3. Reload: same mode and interests. To start over, clear `nexusFeedMode` and `nexusInterests` in local storage.

**Tests:** `npm run test:modes` (29 checks, real Chromium, simulated feeds): no chips / categories, the interest screen,
independence from Global's 50, only chosen topics, limits (40 per interest, 60 shown, fair share), 7-day rule, quiet and
empty interests, personal-first request order, no duplicate requests, no requests when switching, refresh in both modes,
search scope, Trending / Explore / Games, bookmarks / likes / comments (also after the feeds forget the story and a reload),
persistence and damaged data, desktop and phone layout. Five deliberate breakages of the app (all feeds fetched for
Personal, display limit 30, no request sharing, no age limit, per-interest cap 100) were each caught.
`npm run test:topics` (4 checks): feed-to-topic classification.

### Latest news only

NEXUS is for discovering **recent** news, so nothing can be scrolled back through endlessly:

* **Home** shows up to **50** of the latest stories across all topics. Personal has its own limits (see above).
* **No Load More button and no infinite scroll.** The list is what it is; new stories come in by themselves.
* **"Recent" means published in the last 7 days.** Older stories are never shown, not even to fill a short list, so a
  quiet topic simply shows fewer stories. To change the window, edit `MAX_STORY_AGE` in `js/feed.js` (and `MAX_STORIES`
  for the 50).
* **Refresh every 5 minutes** (unchanged). New stories enter at the top, the oldest drop off to keep the limit. If nothing
  changed, the page is left alone, so a comment you are typing is not wiped. If every feed fails during a refresh, what
  is on screen stays.
* **No duplicates:** the same story arriving from two feeds, under two headlines with one link, or again on every
  refresh is shown once.
* **Search** shows the 50 newest matches of the current mode's collection. **Trending** ranks
  the 50 on screen. **Bookmarks** shows every saved story, with no limit.
* **Saved stories stay saved.** A bookmark used to be just an id, and the Bookmarks page could only show stories that
  were still in the live feed. Now a copy of the story is kept (`nexusSavedStories`) when you save it, so it stays in
  Bookmarks, with its link, after it has left the feed, even after the page is reloaded. Un-saving removes the copy.
  Stories you saved with an older version, and that are no longer in any feed, cannot be shown (their text was never
  stored); their id stays in `nexusBookmarks`, and any that are in the feed get a copy automatically.
* **Story ids are now stable.** RSS and GDELT ids used to contain the story's position in its feed
  (`rss-BBC-3-<url>`), so when newer stories arrived, the same article got a new id and its like, save and comments were
  lost. Ids are now `rss-<source>-<url>` and `gdelt-<url>`. Saved data from older versions is converted automatically
  the first time the page opens.

**Tests:** `npm run test:latest` (21 checks, real Chromium, feeds that change between refreshes): the 50 limit on Home and
in every topic, topics independent of Home, no Load More / infinite scroll, new stories in and old ones out, 7-day limit
and ageing (the clock is moved 8 days), empty states, no duplicates, newest first, search / Trending, saved stories
leaving the feed / surviving a reload / surviving ageing, likes and comments across refreshes, a half-typed comment
surviving a refresh, the 5-minute timer, failing feeds keeping the screen, saved data from older versions, phone layout.
Several checks were confirmed to fail when the app is deliberately broken (limit 51, no saved copies, no age limit).

### Topic classification (no chips any more)

The topic filter chips were removed, but the classification stays. **How an article gets its topic.** From the feed it came from, never from its words. Every line in `RSS_SOURCES` has a
`topic` (for example `{ name: "ESPN", url: "...", topic: "Sports" }`), and each story carries it. A sports story that
mentions the Senate stays in Sports. To move a feed to another topic, change that one word. To add a feed to a topic,
add a line with the topic's exact name (see `TOPICS` in `news-sources.js`).

| Topic | Feeds |
|---|---|
| Technology & AI | Hacker News, NPR Technology, CBS News Technology, Ars Technica, BBC Technology |
| Business & Finance | CBS MoneyWatch, BBC Business, The Guardian Business |
| Science & Space | ScienceDaily, Space.com, NPR Science |
| World Politics | BBC News, The Guardian, Al Jazeera, Times of India, NPR, Kyiv Independent, The Jerusalem Post, NPR Politics, BBC Politics, The Guardian Politics |
| Gaming | GamesRadar+, PC Gamer, IGN |
| Entertainment & Music | NPR Music, Variety, BBC Entertainment |
| Sports | ESPN, Sky Sports, BBC Sport |
| Health | NPR Health, CBS News Health, BBC Health |
| Startups | TechCrunch, TechCrunch Startups |
| Culture & Society | NPR Culture, The Week Culture & Life, CS Monitor Culture |
| *(All only)* | NDTV, Euronews, Dawn, Arab News, Africanews, MercoPress, RNZ Pacific, RNZ New Zealand, and GDELT |

Notes on the mapping:

* The eight general-news feeds and GDELT mix every subject, so no single topic is true for them. They appear in Global
  and under no topic (never in Personal). (Filing them under World Politics would put sport and weather there.)
* Your original international feeds (BBC News, Guardian, Al Jazeera, Times of India, NPR, Kyiv Independent, Jerusalem
  Post) are general news too, but they lead with politics and world affairs, so they are filed under World Politics.
  Their sports or culture stories therefore appear there and not under Sports. If you would rather they sit under All
  only, set their `topic` to `""`.
* NPR Politics is mostly US politics; it is filed under World Politics because there is no separate topic for it.
* Hacker News is filed under Technology & AI.
* An interest shows nothing if all of its feeds failed to load; Personal then shows its empty-state message.
* The sidebar CATEGORIES section was removed (its links were inert).

### Adding things later

* **A news feed:** add a line to `RSS_SOURCES` in `js/news-sources.js` (see News sources above).
* **A game:** add a folder under `site/games/`, register `window.NexusGames["<id>"]`, add an entry to `GAMES` in `js/games-hub.js`.

### Netlify (drag-and-drop)

Drag the **contents of the `site` folder** into Netlify's deploy box, not the whole project. Your tests and backup
stay private that way.

## What you need to do (manual steps, carried over from Step 0 — still open)

### 1. Tell me if anything is missing (required)
The `FutureNews` folder you attached arrived **empty (0 bytes)**, so I only have the four files above.
If your VS Code project has anything else, send it before Step 1: for example `netlify.toml`,
`_redirects`, a favicon or images, `robots.txt`, a `package.json`, or other pages.
Easiest: zip the whole `FutureNews` folder and attach the zip (leave out `node_modules` and `.git`).

### 2. Check your game's music file matches mine (required, 30 seconds)
You never sent `games/dog-runner-music.js`, so I'm using the copy I generated. Confirm yours is identical.

Windows (PowerShell), run inside your project folder:
```
Get-FileHash games\dog-runner-music.js -Algorithm SHA256
```
Mac / Linux:
```
shasum -a 256 games/dog-runner-music.js
```
Compare the result with the line for `games/dog-runner-music.js` in `_legacy_backup/SHA256SUMS.txt`.
If it differs, send me your file and I'll rebuild the baseline against it.

### 3. Keep this folder safe (required)
Keep `_legacy_backup/` untouched; it is your way back. **Do not deploy this Step 0 folder to Netlify.**
It would publish the tests and backups to the public web. Nothing needs deploying for Step 0
because nothing changed. From Step 1 on I will put the website in a `site/` subfolder, so the tests and
the backup are never published. When that milestone arrives, I'll tell you the one Netlify setting to change
(Publish directory = `site`).

### 4. Put the project in Git (strongly recommended)
Git gives you a second backup and lets Netlify build a private preview of each milestone without touching
your live site. In a terminal inside the project folder:
```
git init
git add .
git commit -m "Step 0: baseline, backup and tests"
git branch -M main
git switch -c modular-migration
```
Then, if your site is already connected to a GitHub repository, push the `modular-migration` branch.
Netlify gives every branch its own Deploy Preview URL. Your live site only changes when you merge into `main`.
If you don't use GitHub, tell me how you deploy now (drag-and-drop or Netlify CLI) and I'll adapt the steps.

### 5. Run the tests on your own machine (optional)
I run them for you at every milestone, so this is only if you want to check my work.
1. Install Node.js LTS from https://nodejs.org
2. In the project folder: `npm install` then `npx playwright install chromium`
3. **Before changing anything**, run `npm run test:record`. This records a baseline on *your* computer.
   (Screenshots differ slightly between operating systems because of fonts, so each machine needs its own.)
4. After that, `npm test` checks the project, and `npm run test:behaviour` skips the screenshot comparison.
Expected result: `31 passed, 0 FAILED`. Also: `npm run test:sources` (52), `npm run test:rss` (14), `npm run test:topics` (24), `npm run test:latest` (24), `npm run test:modes` (24).

## What the baseline locks in (31 checks)

* **News:** initial render (50 cards, no Load More), 7 sources merged / de-duplicated / sorted, the 50-story limit with
  no infinite scroll, source failures, headline click, the 5-minute auto refresh. (The "batches / Load More / infinite
  scroll" checks were replaced when Load More was removed; the earlier baseline is in `tests/baseline/history/`.)
* **Social:** like, save, comments (including HTML escaping), saved-data samples loading correctly.
* **Navigation + search:** every sidebar mode and active state, search filters, search from the Games section.
* **Games section:** hub, switching in and out, open / pause / resume / music start and stop, keyboard safety.
* **Dog Runner:** home screen, all 9 inner pages, all 5 modes + level play, a real run (score, jump, pause,
  reset, keys), saving and reloading, loading an existing saved game, 3D settings, phone layout and full-screen touch play.
* **Data safety:** the exact set of localStorage keys (`nexusLikes`, `nexusBookmarks`, `nexusComments`,
  `nexusSavedStories`, `dogRunnerUltimate_v1`), and global-variable hygiene.
* **Visual:** 18 reference screenshots (desktop news views, Games hub, every game page, mobile).

## Existing quirks recorded exactly as they are

The migration is a pure move, so these stay **unchanged** until we deliberately fix them in a separate pass:

1. (Fixed in the latest-news change) The text "Connecting to news sources..." used to stay above your stories after they loaded.
2. Non-English titles (e.g. Hindi) collapse into one when removing duplicates.
3. (Fixed in the latest-news change) Clearing the search box used to show every loaded story, not just the first 20. It now shows the 50 newest.
4. Pressing Like closes an open comment box and discards the unsent text.
5. (Gone with the latest-news change) "Load More News" no longer exists.
6. (Gone: the CATEGORIES section was removed.)
7. GDELT stories always show "Just now" and sort to the top: the app cannot read GDELT's date format, so it uses the
   current time. (Found while testing the news-source expansion. Not fixed.)
8. (Fixed in the RSS loading fix) A feed that returned a web page instead of RSS used to be skipped silently; it is now treated as a failed feed and the next proxy is tried.

## How reliable is the safety net?

* The baseline was recorded several times and produces identical results and screenshots (screenshot
  comparison ignores invisible 1/255 colour-dithering noise, nothing more).
* The suite was tested against 12 deliberately broken copies of your project, such as unescaped comments, a renamed
  save key, music that keeps playing, a changed colour, a removed button. All 12 were detected.
* The project passes the finished baseline: **31 passed, 0 failed**.
