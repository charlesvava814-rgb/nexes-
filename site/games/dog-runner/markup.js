/*
 * DOG RUNNER 3D: page markup
 * The game screens (home, levels, shop, ...) used to sit inside index.html. They are now
 * injected into the empty #game-stage-dog-runner container when the page loads. The markup
 * itself is unchanged. Edit the HTML between the backticks like normal HTML.
 */
(function () {
    var stage = document.getElementById("game-stage-dog-runner");
    if (!stage) return;
    stage.innerHTML = `
                    <div class="game-toolbar">
                        <button class="game-btn" data-game-back>← All Games</button>
                        <span class="game-title">🐶 Dog Runner 3D</span>
                    </div>

                    <div id="dogRunner">
                <section id="home" class="page active">
                 <div class="home-header"><h1>🐶 DOG RUNNER</h1><p class="muted">Run. Jump. Shoot. Survive. Become a legend.</p></div>
                 <div class="panel row"><b>🪙 <span id="homeCoins">0</span> coins</b><b>🎖️ Rank <span id="homeLevel">1</span></b><b>🏆 Best <span id="homeBest">0</span></b></div>
                 <div id="hero"><div id="heroDog"></div><div class="heroSide"><h2 id="heroName"></h2><p id="heroBest"></p><button id="bigPlay" data-dr-click="startGame:classic">▶ RUN NOW</button><button id="bigLevel" data-dr-click="startLevelCurrent"></button></div></div>
                 <p><label><input id="easyHome" type="checkbox" data-dr-change="setEasyFromEl"> <b>Easy mode</b> — double jump and a slower pace</label></p>
                 <p><button id="giftBtn" data-dr-click="claimGift"></button></p>
                 <div class="grid">
                  <div class="card" data-dr-click="startGame:classic"><div class="icon">🎮</div><h3>PLAY</h3><p>Endless runner adventure</p></div>
                  <div class="card" data-dr-click="openPage:levels"><div class="icon">🗺️</div><h3>LEVELS</h3><p>1000 levels, stars and bosses</p></div>
                  <div class="card" data-dr-click="startGame:time"><div class="icon">⏱️</div><h3>TIME TRIAL</h3><p>Score as much as possible in 60 seconds</p></div>
                  <div class="card" data-dr-click="startGame:coin"><div class="icon">🪙</div><h3>COIN RUSH</h3><p>Collect as many coins as you can</p></div>
                  <div class="card" data-dr-click="startGame:survival"><div class="icon">💀</div><h3>SURVIVAL</h3><p>Difficulty rises over time</p></div>
                  <div class="card" data-dr-click="startGame:boss"><div class="icon">👹</div><h3>BOSS RUSH</h3><p>Face a series of bosses</p></div>
                  <div class="card" data-dr-click="openPage:scores"><div class="icon">🏆</div><h3>HIGH SCORES</h3><p>Your top performances</p></div>
                  <div class="card" data-dr-click="openPage:dogs"><div class="icon">🐕</div><h3>DOG COLLECTION</h3><p>Unlock dogs and abilities</p></div>
                  <div class="card" data-dr-click="openPage:style"><div class="icon">👑</div><h3>OUTFITS</h3><p>Hats, shades and capes</p></div>
                  <div class="card" data-dr-click="openPage:worlds"><div class="icon">🌍</div><h3>WORLDS</h3><p>Choose your environment</p></div>
                  <div class="card" data-dr-click="openPage:shop"><div class="icon">🛒</div><h3>SHOP & UPGRADES</h3><p>Spend coins on upgrades</p></div>
                  <div class="card" data-dr-click="openPage:missions"><div class="icon">🎯</div><h3>MISSIONS</h3><p>Daily challenges and achievements</p></div>
                  <div class="card" data-dr-click="openPage:stats"><div class="icon">📊</div><h3>STATISTICS</h3><p>Review your progress</p></div>
                  <div class="card" data-dr-click="openPage:settings"><div class="icon">⚙️</div><h3>SETTINGS</h3><p>Sound, controls and graphics</p></div>
                 </div>
                 <p class="muted">DOG RUNNER © 2026 — Progress is saved in this browser.</p>
                </section>

                <section id="gamePage" class="page">
                 <h1>🐶 DOG RUNNER</h1><button class="back" data-dr-click="goHome">← HOME</button>
                 <div class="stats"><span id="hearts"></span><span>Score: <b id="score">0</b></span><span>Kills: <b id="kills">0</b></span><span>Run coins: <b id="runCoins">0</b></span><span>Combo: <b id="combo">x1</b></span><span>Mode: <b id="modeLabel">Classic</b></span></div>
                 <div class="game-wrap">
                  <div class="top-controls"><button id="pauseBtn" data-dr-click="togglePause">Ⅱ</button><button data-dr-click="resetRun">↻</button></div>
                  <canvas id="game" width="1100" height="420"></canvas>
                 </div>
                 <div class="controls row"><button class="lanebtn" data-dr-click="moveLane:-1">◀</button><button class="lanebtn" data-dr-click="moveLane:1">▶</button><button class="lanebtn" data-dr-click="duck">▼ SLIDE</button><button data-dr-click="jump">JUMP</button><button id="slideBtn" data-dr-pointerdown="slide:true" data-dr-pointerup="slide:false" data-dr-pointerleave="slide:false">SLIDE</button><button id="shootBtn" data-dr-pointerdown="shootStart" data-dr-pointerup="shootStop" data-dr-pointerleave="shootStop" data-dr-pointercancel="shootStop">SHOOT</button><button data-dr-click="airDash">AIR DASH</button><button id="barkBtn" data-dr-click="superBark">📣 0%</button></div>
                 <div class="row"><label>Speed <span id="speedValue">5</span></label><input id="speed" type="range" min="3" max="10" value="5"><label><input id="musicToggle" type="checkbox" checked> Music</label><label><input id="sfxToggle" type="checkbox" checked> Sound</label></div>
                 <p id="notice"></p><p class="muted touch-only" id="touchHint"></p><p class="muted">Bosses now fire projectiles — dodge them and keep shooting. SPACE / ↑ jump · ↓ slide · W shoot · E super bark · SHIFT air dash · P pause</p>
                 <div id="endControls" class="row" hidden><button id="nextBtn" data-dr-click="startNextLevel" hidden>NEXT LEVEL ▶</button><button data-dr-click="resetRun">PLAY AGAIN</button><button class="back" data-dr-click="goHome">HOME</button></div>
                </section>

                <section id="levels" class="page"><h1>🗺️ LEVELS</h1><button class="back" data-dr-click="openPage:home">← HOME</button><div class="panel"><p id="levelTotal"></p><div class="bar"><span id="levelBar"></span></div><p class="muted">One life per run. Collect 30% of the coins for 2 stars, 60% for 3.</p><h2 id="chapterTitle"></h2><div class="row"><button id="chPrev" data-dr-click="turnChapter:-1">◀ Prev</button><button data-dr-click="currentChapter">My level</button><button id="chNext" data-dr-click="turnChapter:1">Next ▶</button></div><div class="row"><input id="levelJump" type="number" inputmode="numeric" min="1" max="1000" placeholder="Level 1–1000" style="width:150px;padding:10px;border-radius:8px;border:0" data-dr-keydown="jumpLevelEnter"><button data-dr-click="jumpLevel">Go</button></div><div id="levelGrid" class="shop-grid"></div></div></section>
                <section id="style" class="page"><h1>👑 OUTFITS</h1><button class="back" data-dr-click="openPage:home">← HOME</button><div class="panel">Coins: 🪙 <b id="styleCoins">0</b><div id="styleGrid" class="shop-grid"></div></div></section>
                <section id="scores" class="page"><h1>🏆 HIGH SCORES</h1><button class="back" data-dr-click="openPage:home">← HOME</button><div class="panel"><ol id="scoreList" class="list"></ol></div></section>
                <section id="dogs" class="page"><h1>🐕 DOG COLLECTION</h1><button class="back" data-dr-click="openPage:home">← HOME</button><div class="panel">Coins: 🪙 <b id="dogCoins">0</b><div id="dogGrid" class="shop-grid"></div></div></section>
                <section id="worlds" class="page"><h1>🌍 WORLDS</h1><button class="back" data-dr-click="openPage:home">← HOME</button><div class="panel"><p class="muted">Choose the world used in your next run.</p><div id="worldGrid" class="shop-grid"></div></div></section>
                <section id="shop" class="page"><h1>🛒 SHOP & UPGRADES</h1><button class="back" data-dr-click="openPage:home">← HOME</button><div class="panel">Coins: 🪙 <b id="shopCoins">0</b><div id="upgradeGrid" class="shop-grid"></div></div></section>
                <section id="missions" class="page"><h1>🎯 MISSIONS & ACHIEVEMENTS</h1><button class="back" data-dr-click="openPage:home">← HOME</button><div class="panel"><h2>Active missions</h2><p class="muted">Finish one and a bigger one takes its place.</p><div id="questList"></div></div><div class="panel"><h2>Daily challenge</h2><h3 id="dailyLabel"></h3><div class="bar"><span id="dailyBar"></span></div><p id="dailyStatus"></p></div><div class="panel"><h2>Achievements</h2><div id="achievementList" class="list"></div></div></section>
                <section id="stats" class="page"><h1>📊 STATISTICS</h1><button class="back" data-dr-click="openPage:home">← HOME</button><div class="panel" id="statsPanel"></div><div class="panel"><h2>Last run replay</h2><p class="muted">A visual ghost of your previous run is shown during the next game when replay data is available.</p></div></section>
                <section id="settings" class="page"><h1>⚙️ SETTINGS</h1><button class="back" data-dr-click="openPage:home">← HOME</button><div class="panel"><p><label><input id="setMusic" type="checkbox" checked> Music</label></p><p><label><input id="setSfx" type="checkbox" checked> Sound effects</label></p><p><label>Game speed <input id="setSpeed" type="range" min="3" max="10" value="5"></label></p><p><label><input id="reducedMotion" type="checkbox"> Reduce screen shake and particles</label></p><p><label><input id="set3d" type="checkbox" checked> 3D graphics (turn off if your phone is slow)</label></p><p><label>Camera <select id="setView"><option value="back">Behind the dog (3 lanes)</option><option value="side">Side view</option></select></label></p><button data-dr-click="saveSettings">SAVE SETTINGS</button></div></section>
                    </div>
                `;
})();
