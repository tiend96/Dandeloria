const WS_URL = `ws://${location.host}/ws`;
let ws = null;

const rollQueue = [];
let animating = false;
// Multi-throw daily dice that have been received from the backend but whose spend hasn't been
// SHOWN on screen yet (still queued / mid-animation). The backend spends a whole turn's daily
// dice instantly, so the !dice popup would otherwise read 0 immediately; we add this back so it
// reflects what's been visually thrown so far (ticks down as each throw lands).
// KEYED BY twitchId — the pending throws belong to ONE roller, so they must only be added back
// to THAT player's !dice popup, never to every viewer's (which inflates everyone's count).
const _pendingMultiThrows = {};

const sleep = ms => new Promise(r => setTimeout(r, ms));
const nextFrame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

// Update a badge above the character (strip-rolled / strip-dice) and replay its pop.
function popBadge(id, text) {
  const b = document.getElementById(id);
  if (!b) return;
  b.textContent = text;
  b.classList.remove('hidden');
  b.style.animation = 'none';
  void b.offsetWidth;   // force reflow so the CSS pop animation replays
  b.style.animation = '';
}

// Current this-week money badge (sits above the dice-left badge). Shows the player's weekly
// RANK + live weekly balance: "#5 🪙 1243". It first appears showing the PRE-roll balance,
// then — once the landing tile's effect resolves — slot-rolls UP/DOWN to the post-roll value
// (see bumpWeekly). The frame colour reflects rank: 1 = gold, 2 = silver, 3 = bronze, else
// plain white. The 🪙 + number live in an inner `.coin-val` span the roller animates.
function showWeeklyCoins(event) {
  const before = (event && typeof event.weeklyCoinsBefore === 'number') ? event.weeklyCoinsBefore
               : (event && typeof event.weeklyCoins === 'number') ? event.weeklyCoins : null;
  if (before == null) return;
  const b = document.getElementById('strip-coins');
  if (!b) return;
  // Fixed structure so the rank chip can be refreshed independently of the rolling value.
  b.innerHTML = `<span class="coin-rank"></span>🪙 <span class="coin-val">${before}</span>`;
  // Show the rank ENTERING this roll first (weeklyRankBefore); it refreshes to weeklyRank
  // once the money finishes rolling (see bumpWeekly → animateWeeklyCoinsTo).
  const startRank = (event && typeof event.weeklyRankBefore === 'number') ? event.weeklyRankBefore
                  : (event && typeof event.weeklyRank === 'number') ? event.weeklyRank : null;
  setBadgeRank(b, startRank);
  b.classList.remove('hidden');
  b.style.animation = 'none';
  void b.offsetWidth;   // replay the pop
  b.style.animation = '';
}

// Apply the rank to a money badge: the #N chip + the gold/silver/bronze frame colour. Pops
// the chip when the rank changes (so a rank-up reads at the end of the money roll).
function setBadgeRank(b, rank) {
  if (!b) return;
  b.classList.remove('rank-1', 'rank-2', 'rank-3');
  const valid = typeof rank === 'number' && rank > 0;
  if (rank === 1) b.classList.add('rank-1');
  else if (rank === 2) b.classList.add('rank-2');
  else if (rank === 3) b.classList.add('rank-3');
  const chip = b.querySelector('.coin-rank');
  if (!chip) return;
  const txt = valid ? `#${rank} ` : '';
  const changed = chip.textContent !== txt;
  chip.textContent = txt;
  if (changed && valid) { chip.style.animation = 'none'; void chip.offsetWidth; chip.style.animation = 'dice-pop 0.45s cubic-bezier(.2,1.4,.5,1)'; }
}

// Generic slot-machine count on a number element: roll from its current value to `target`
// with a reel motion + a green/red settle flash. Returns a promise that resolves on settle.
// Per-element RAF (stored on the node) so several can roll concurrently (e.g. both duelists).
function slotRollCoins(valEl, target, opts = {}) {
  if (!valEl || typeof target !== 'number') return Promise.resolve();
  const start = parseInt((valEl.textContent || '').replace(/[^\d-]/g, ''), 10) || 0;
  if (valEl._rollRAF) cancelAnimationFrame(valEl._rollRAF);
  const up = target >= start;
  const changed = start !== target;
  valEl.classList.remove('reel-up', 'reel-down', 'flash-up', 'flash-down');
  void valEl.offsetWidth;
  if (changed) valEl.classList.add(up ? 'reel-up' : 'reel-down');
  const dur = opts.dur || Math.min(1100, Math.max(550, Math.abs(target - start) * 6 + 450));
  return new Promise((resolve) => {
    if (!changed) { resolve(); return; }
    const t0 = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - t0) / dur);
      const eased = 1 - Math.pow(1 - p, 3); // ease-out → decelerates like a reel settling
      valEl.textContent = Math.round(start + (target - start) * eased);
      if (p < 1) { valEl._rollRAF = requestAnimationFrame(step); return; }
      valEl.textContent = target;
      valEl.classList.remove('reel-up', 'reel-down');
      valEl.classList.add(up ? 'flash-up' : 'flash-down'); // settle: green up / red down
      setTimeout(() => valEl.classList.remove('flash-up', 'flash-down'), 700);
      valEl._rollRAF = null;
      resolve();
    };
    valEl._rollRAF = requestAnimationFrame(step);
  });
}

// Roll the strip badge to this roll's final weekly balance, then REFRESH the rank chip/frame
// to the post-roll rank — called the moment a landing tile's coin change is revealed.
function animateWeeklyCoinsTo(target, finalRank) {
  const valEl = document.querySelector('#strip-coins .coin-val');
  if (!valEl) return;
  slotRollCoins(valEl, target).then(() => {
    if (finalRank !== undefined) setBadgeRank(document.getElementById('strip-coins'), finalRank);
  });
}
function bumpWeekly(event) {
  if (event && typeof event.weeklyCoins === 'number') {
    const finalRank = (typeof event.weeklyRank === 'number') ? event.weeklyRank : undefined;
    animateWeeklyCoinsTo(event.weeklyCoins, finalRank);
  }
}

// Deterministic per-viewer name colour (hash → bright HSL), so you can tell at a glance
// whose turn is on the strip even when two players are on similar tiles.
function nameColor(key) {
  const s = String(key || '');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return `hsl(${h % 360}, 85%, 72%)`;
}
function setStripName(name, key) {
  const el = document.getElementById('strip-username');
  el.textContent = name;
  el.style.color = nameColor(key || name);
}

// ── Lap level: the "Lv N · Tier" pill + the sparkle hop-trail intensity for this roller ──
let _currentTrail = 0;   // 0 = none; higher tiers leave a denser star trail as they hop
let _pendingLevel = null; // when leveling up: the new level info to tick TO during the burst
function _applyLevelPill(level, name, color) {
  const el = document.getElementById('strip-level');
  if (!el) return;
  el.textContent = `Lv ${level}`; // just the number — tier name omitted (colour still reflects the tier)
  el.style.setProperty('--lvl-color', color || '#9aa3b2');
  el.classList.remove('hidden');
}
function setStripLevel(event) {
  _currentTrail = event.levelTrail || 0;
  const el = document.getElementById('strip-level');
  if (!el) return;
  if (!event.level || event.level < 1) { el.classList.add('hidden'); _pendingLevel = null; return; }
  if (event.leveledUp && event.level > 1) {
    // Show the PRE-roll level; the level-up burst (on passing START) ticks it up.
    _applyLevelPill(event.level - 1, '', event.levelColor);
    _pendingLevel = { level: event.level, name: event.levelName, color: event.levelColor };
  } else {
    _applyLevelPill(event.level, event.levelName, event.levelColor);
    _pendingLevel = null;
  }
}
// The "moment": particle burst at the character + the Lv pill ticks up + a fanfare + a floating
// "⬆️ LEVEL UP!" banner. Fired when a lap completes (passing START).
function _levelUpBurst() {
  if (_pendingLevel) { _applyLevelPill(_pendingLevel.level, _pendingLevel.name, _pendingLevel.color); }
  const lvl = _pendingLevel ? _pendingLevel.level : null;
  _pendingLevel = null;
  const el = document.getElementById('strip-level');
  if (el) { el.classList.remove('lvlpop'); void el.offsetWidth; el.classList.add('lvlpop'); }
  const c = _charScreenCenter();
  if (c) {
    const host = document.createElement('div');
    host.style.cssText = `position:fixed; left:${c.x}px; top:${c.y}px; width:0; height:0; z-index:106; pointer-events:none;`;
    document.body.appendChild(host);
    if (typeof spawnSparkles === 'function') spawnSparkles(host, 26, '#ffe08a', 160);
    const lab = document.createElement('div');
    lab.className = 'lvlup-banner';
    lab.innerHTML = lvl ? `⬆️ LEVEL UP!<span>Lv ${lvl}</span>` : '⬆️ LEVEL UP!';
    host.appendChild(lab);
    setTimeout(() => host.remove(), 1900);
  }
  if (typeof playPropUpgrade === 'function') playPropUpgrade(); // reuse the upbeat upgrade chime
}
// The character's VIEWPORT-space centre (anchored to the avatar/body — same element for a
// profile pic AND an animal skin, so effects land on the character in both modes). NOTE:
// getCharacterCenter() returns strip-area-LOCAL coords (for coin particles appended inside the
// scaled strip), which is wrong for position:fixed hosts — use this for those.
function _charScreenCenter() {
  const el = document.getElementById('strip-avatar-wrap') || document.getElementById('strip-token');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (!r.width) return null;
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}
// Drop a few star sparkles at the character's current screen spot — they stay put + fade while
// the character hops on, leaving a trail behind. Density/icon scales with tier intensity.
function _hopTrail(intensity, prevTileEl) {
  if (!intensity || !prevTileEl) return;
  // Anchor the trail to the tile the character just LEFT (its position:relative wrap). That wrap
  // lives INSIDE the scrolling #tile-strip, so on a camera pan (4–6 / multi-roll) the trail rides
  // the board left and stays on the previous tile — instead of a fixed-to-viewport spark sitting
  // under the (screen-locked) character on the tile it's stepping ONTO.
  const wrap = prevTileEl.parentElement;
  if (!wrap) return;
  const host = document.createElement('div');
  host.style.cssText = 'position:absolute; left:50%; top:-66px; width:0; height:0; z-index:6; pointer-events:none;';
  wrap.appendChild(host);
  // A glowing comet streak gives the trail body; its colour deepens with tier.
  const col = intensity >= 3 ? 'rgba(255,210,90,0.95)' : intensity >= 2 ? 'rgba(200,170,255,0.92)' : 'rgba(150,210,255,0.9)';
  const streak = document.createElement('div');
  streak.className = 'hop-streak';
  streak.style.setProperty('--streak-col', col);
  host.appendChild(streak);
  // Bigger, brighter stars — more of them at higher tiers.
  const icons = intensity >= 3 ? ['🌟', '⭐', '✨'] : intensity >= 2 ? ['⭐', '✨'] : ['✨'];
  const n = 3 + intensity * 2;
  for (let i = 0; i < n; i++) {
    const s = document.createElement('div');
    s.className = 'hop-spark';
    s.textContent = icons[i % icons.length];
    s.style.fontSize = (16 + Math.random() * 12 + intensity * 2) + 'px';
    s.style.setProperty('--dx', ((Math.random() - 0.5) * 72) + 'px');
    s.style.setProperty('--dy', (10 + Math.random() * 46) + 'px');
    s.style.animationDelay = (Math.random() * 0.1) + 's';
    host.appendChild(s);
  }
  setTimeout(() => host.remove(), 1150);
}

function connect() {
  ws = new WebSocket(WS_URL);
  ws.onopen  = () => console.log('[WS] connected');
  ws.onclose = () => setTimeout(connect, 3000);
  ws.onerror = () => ws.close();
  ws.onmessage = (e) => {
    let msg; try { msg = JSON.parse(e.data); } catch { return; }
    handleMessage(msg);
  };
}

function handleMessage(msg) {
  switch (msg.type) {
    case 'state':
      initBoard(msg.board);
      syncHouses(msg.houses);
      if (typeof syncCafes === 'function') syncCafes(msg.cafes);
      if (typeof syncSkins === 'function') syncSkins(msg.viewers);
      if (typeof syncTilePlayers === 'function') syncTilePlayers(msg.viewers); // residents → board pics
      updateLeaderboard(msg.leaderboard.weekly, msg.leaderboard.allTimeMoney, msg.leaderboard.allTimeDice);
      break;
    case 'roll':         enqueueEvent(msg); break;
    case 'leaderboard':  updateLeaderboard(msg.weekly, msg.allTimeMoney, msg.allTimeDice); break;
    case 'show-leaderboard': enqueuePopup(msg, 10800); break;
    case 'no-dice':      showNoDice(msg.displayName, msg.minutesToNextWatch); break;
    case 'skipped':      enqueueEvent(msg); break;
    case 'jail-attempt': enqueueEvent(msg); break;
    case 'state-update': updateLeaderboard(msg.leaderboard.weekly, msg.leaderboard.allTimeMoney, msg.leaderboard.allTimeDice); break;
    case 'show-inventory':  enqueuePopup(msg, 13200); break;
    case 'show-collection': enqueuePopup(msg, 13200); break;
    case 'dice-info':       onStatEvent(msg); break;   // top-left parallel stack (not the serial queue)
    case 'money-info':      onStatEvent(msg); break;
    case 'houses-info':     enqueuePopup(msg, 8500); break;
    case 'board-map':       enqueuePopup(msg, 12200); break;
    case 'rules-info':      enqueuePopup(msg, 16000); break;
    case 'skins-info':      enqueuePopup(msg, 13000); break;
    case 'skin-set':        handleSkinSet(msg); break;
  }
}

// ── Character skins (Fat Animals) ───────────────────────────────────────────────
// The animated sprite that sits on the roll-strip token (the "body" when a skin is chosen).
const tokenSprite = (typeof AnimalSprite === 'function') ? new AnimalSprite(document.getElementById('strip-animal')) : null;
function animalActive() { return !!tokenSprite && document.getElementById('strip-token').classList.contains('has-animal'); }
// Play a one-shot reaction (hurt / hurtDizzy / dead) on the token, then settle back to idle
// (dead stays down). No-op when the player has no animal skin.
function animalReact(name) {
  if (!animalActive()) return;
  tokenSprite.play(name, { fps: 14 }).then(() => { if (name !== 'dead' && animalActive()) tokenSprite.idle(); });
}
// Pick the loss reaction by how much was lost (a big hit → dizzy).
function animalLoss(amount) { animalReact(Math.abs(amount) >= 80 ? 'hurtDizzy' : 'hurt'); }
// A small happy hop-on-the-spot when the player EARNS something (coins / booster / a die /
// winning a duel / building or stealing a building). The CSS bounce plays for everyone; an
// animal token also does a quick jump-in-place. Skips if a loss just played.
function animalCheer() {
  const bounce = document.getElementById('strip-bounce');
  if (bounce) {
    bounce.classList.remove('cheering'); void bounce.offsetWidth;
    bounce.classList.add('cheering');
    setTimeout(() => bounce.classList.remove('cheering'), 1400);
  }
  // Animal plays its jump clip THREE times (once per hop), then settles back to idle.
  if (animalActive()) {
    tokenSprite.play('jump', { fps: 22 })
      .then(() => { if (animalActive()) return tokenSprite.play('jump', { fps: 22 }); })
      .then(() => { if (animalActive()) return tokenSprite.play('jump', { fps: 22 }); })
      .then(() => { if (animalActive()) tokenSprite.idle(); });
  }
}
// The 2nd-phase die (gamble / house) — sequenced EXACTLY like the movement die: the die
// drops in at the same height, spins, THEN the character waits and jumps (jump SFX + the
// animal's jump clip) to hit it, the die lands on its value and the "Rolled N" badge shows.
// Caller hides #dice-wrap / #strip-rolled after holding the result.
async function animatePhaseDie(die) {
  // The money + dice-left badges sit ABOVE the character in the column, so while they're
  // showing they inflate the token height and push the die up. Movement spawns the die with
  // them hidden — so hide them here too (the die then spawns at the SAME low height), and
  // restore them after the die lands (the money badge then animates up/down on the resolve).
  const coins = document.getElementById('strip-coins');
  const diceB = document.getElementById('strip-dice');
  const coinsWasShown = coins && !coins.classList.contains('hidden');
  const diceWasShown  = diceB && !diceB.classList.contains('hidden');
  coins?.classList.add('hidden');
  diceB?.classList.add('hidden');
  document.getElementById('strip-rolled')?.classList.add('hidden'); // clear the move die's badge

  spawnDice();              // same placement as movement (above the head, badges hidden)
  await sleep(380);         // spawn settles
  startDiceSpin();
  await sleep(1300);        // spin (character waits)
  playJump();               // jump SFX — like movement
  jumpCharacterUp();
  if (animalActive()) tokenSprite.play('jump', { fps: 20 }).then(() => { if (animalActive()) tokenSprite.idle(); });
  await sleep(280);         // character peaks at the die
  playDieHit();
  landDice(die);            // stop spin on the value + bump
  await sleep(280);         // character lands
  popBadge('strip-rolled', `🎲 Rolled ${die}`);

  // Restore the badges that were showing before (money badge re-animates on the resolve).
  if (coinsWasShown) coins.classList.remove('hidden');
  if (diceWasShown)  diceB.classList.remove('hidden');
}

// Apply (or clear) the token's animal for a roll. skin=null → round profile pic (current look).
function setTokenSkin(skin, profileImage) {
  const token = document.getElementById('strip-token');
  if (skin && tokenSprite && typeof hasAnimal === 'function' && hasAnimal(skin)) {
    token.classList.add('has-animal');
    const port = document.getElementById('strip-portrait');
    if (port) port.src = profileImage || 'assets/avatar-fallback.svg';
    tokenSprite.setAnimal(skin);
    tokenSprite.idle();
  } else {
    token.classList.remove('has-animal');
    if (tokenSprite) tokenSprite.stop();
  }
}
// A viewer picked/cleared a skin: update the live map + confirm.
function handleSkinSet(msg) {
  if (typeof PLAYER_SKINS === 'object') {
    if (msg.skin) { PLAYER_SKINS[msg.twitchId] = msg.skin; if (typeof preloadSkin === 'function') preloadSkin(msg.skin); }
    else delete PLAYER_SKINS[msg.twitchId];
  }
  if (msg.skin) showToast(`🐾 ${msg.displayName} is now a ${msg.name || msg.skin}!`, 3500);
  else showToast(`🐾 ${msg.displayName} went back to their profile pic.`, 3000);
}

// ── Popup queue ───────────────────────────────────────────────────────────────
// Side popups (leaderboard / inventory / collection / dice) each hold the screen for
// several seconds. Without a queue, a second command instantly replaces the first
// before it can be read ("switches too fast if used right after"). Serialize them so
// each holds its full duration; a rapid duplicate of a popup still WAITING in the queue
// is collapsed (keep the latest data) instead of stacking up.
const popupQueue = [];
let popupBusy = false;          // a big side-panel owns (or is claiming) the screen
let bigAwaitingStats = false;   // a queued big panel is waiting for the stat stack to clear

// The small stat popups (!dice / !rank, the #stat-stack) and these big side-panels must
// never share the screen. statsOnScreen() counts EVERY stat card (including ones sliding
// out) so a big panel only opens once the left edge is truly clear.
function statsOnScreen() {
  return document.getElementById('stat-stack').children.length > 0;
}

function enqueuePopup(event, holdMs) {
  const pending = popupQueue.find(p => p.event.type === event.type);
  if (pending) { pending.event = event; pending.holdMs = holdMs; return; }
  popupQueue.push({ event, holdMs });
  if (!popupBusy) processNextPopup();
}

async function processNextPopup() {
  if (!popupQueue.length) {        // big queue drained → release the screen to stat popups
    popupBusy = false;
    bigAwaitingStats = false;
    processStatQueue();
    return;
  }
  popupBusy = true;                // claim the screen NOW so new stat popups hold off
  if (statsOnScreen()) {           // …but wait for any on-screen stat popups to finish first
    bigAwaitingStats = true;       // resumed by onStatSlotFreed once the stack empties
    return;
  }
  bigAwaitingStats = false;
  const { event, holdMs } = popupQueue.shift();
  try { renderPopup(event, holdMs); } catch (e) { console.error('[popup]', e); }
  await sleep(holdMs);
  processNextPopup();
}

function renderPopup(event, holdMs) {
  switch (event.type) {
    case 'show-leaderboard':
      updateLeaderboard(event.weekly, event.allTimeMoney, event.allTimeDice);
      showLeaderboard(10000);
      break;
    case 'show-inventory':  showInventory(event); break;
    case 'show-collection': showCollection(event); break;
    case 'houses-info':     showHousesInfo(event, holdMs); break;
    case 'board-map':       showBoardMap(event, holdMs); break;
    case 'rules-info':      showRulesInfo(event, holdMs); break;
    case 'skins-info':      showSkinsChooser(event, holdMs); break;
  }
}

// !skins — the chooser panel (left-docked, like the collection): each animal + its !skinN.
function showSkinsChooser(msg, holdMs) {
  const grid = document.getElementById('skins-grid');
  grid.innerHTML = (msg.animals || []).map((a) =>
    `<div class="skin-card ${msg.current === a.key ? 'current' : ''}">
      <img src="${a.preview}" alt="${a.name}" />
      <div class="skin-cmd">!${a.key}</div>
    </div>`).join('');
  _popShow(document.getElementById('skins-panel'), holdMs);
}

// During the first-timer welcome: open the SAME chooser, built from the loaded animal manifest
// (no backend round-trip needed — `loadAnimals()` is already cached). A new player has no skin
// yet → `current: null`. Held long enough to span the welcome gifts + their first roll.
async function showWelcomeSkins() {
  try {
    const list = (typeof loadAnimals === 'function') ? await loadAnimals() : [];
    if (!list || !list.length) return;
    showSkinsChooser({
      animals: list.map((a) => ({
        key: a.key,
        name: a.name,
        preview: (a.frames && a.frames.idle && a.frames.idle[0])
          || (a.frames && Object.values(a.frames)[0] && Object.values(a.frames)[0][0]) || '',
      })),
      current: null,
    }, 15000);
  } catch (e) { console.error('[welcome-skins]', e); }
}

// Generic show/hide for a popup or center modal (auto-hides ~450ms before the queue moves on).
function _popShow(el, holdMs) {
  el.classList.remove('hidden');
  void el.offsetWidth;
  el.classList.add('visible');
  clearTimeout(el._popTimer);
  el._popTimer = setTimeout(() => {
    el.classList.remove('visible');
    setTimeout(() => el.classList.add('hidden'), 450);
  }, Math.max(800, holdMs - 450));
}

// ── Stat popups (!dice + !money/!rank): a TOP-LEFT vertical stack ────────────────
// Unlike the serial popup queue (one-at-a-time, centred-left), these stack DOWN the
// left edge so several viewers can read their stats at once. As many show as physically
// fit the screen height (auto-fit); the rest queue and slide in as slots free up. A
// repeat of the same command from the same person refreshes their card (+resets its
// timer) instead of adding a duplicate.
const statQueue = [];
const STAT_HOLD = { 'dice-info': 6800, 'money-info': 7200 };

function statKey(event) {
  return `${event.type}:${event.twitchId || event.displayName || ''}`;
}

function onStatEvent(event) {
  const key = statKey(event);
  // Already on screen for this person+command → just refresh it and bump its timer.
  const live = Array.from(document.getElementById('stat-stack').children)
    .find((c) => c.dataset.key === key && !c.classList.contains('leaving'));
  if (live) { populateStat(live, event); scheduleStatRemoval(live, event); return; }
  // Waiting in the queue → update its data in place (show the latest when it appears).
  const queued = statQueue.find((e) => statKey(e) === key);
  if (queued) { Object.assign(queued, event); return; }
  // A big side-panel owns (or is claiming) the screen → wait for it, no overlap. The
  // stat queue drains when the panel closes (processNextPopup → processStatQueue).
  if (popupBusy) { statQueue.push(event); return; }
  if (!tryShowStat(event)) statQueue.push(event);
}

// Try to add one popup now. Returns false (and adds nothing) if it wouldn't fit and at
// least one popup is already showing — the caller then queues it.
function tryShowStat(event) {
  const stack = document.getElementById('stat-stack');
  const el = buildStatPopup(event);
  stack.appendChild(el); // appended hidden (translated off-left) — still occupies a flex slot
  const maxH = window.innerHeight - 22 - 16; // minus the stack's top offset + a bottom margin
  const fits = stack.getBoundingClientRect().height <= maxH;
  if (!fits && stack.children.length > 1) { stack.removeChild(el); return false; }
  requestAnimationFrame(() => el.classList.add('visible')); // slide in
  scheduleStatRemoval(el, event);
  return true;
}

function scheduleStatRemoval(el, event) {
  clearTimeout(el._timer);
  el._timer = setTimeout(() => removeStatPopup(el), STAT_HOLD[event.type] || 7000);
}

function removeStatPopup(el) {
  clearTimeout(el._timer);
  el.classList.add('leaving');     // exclude from key-matching while it animates out
  el.classList.remove('visible');  // slide back off the left
  setTimeout(() => { el.remove(); onStatSlotFreed(); }, 460);
}

// A stat card finished leaving. If a big panel is waiting for the stack to empty, hand the
// screen over the moment it's clear; otherwise pull in any queued stat popups.
function onStatSlotFreed() {
  if (bigAwaitingStats && !statsOnScreen()) { processNextPopup(); return; }
  processStatQueue();
}

// A slot freed → fill it with as many queued popups as now fit (in arrival order). Never
// while a big side-panel owns the screen — those stat popups wait for it to close.
function processStatQueue() {
  if (popupBusy) return;
  while (statQueue.length && tryShowStat(statQueue[0])) statQueue.shift();
}

function buildStatPopup(event) {
  const el = document.createElement('div');
  el.className = 'stat-pop ' + (event.type === 'dice-info' ? 'dice' : 'money');
  el.dataset.key = statKey(event);
  el.innerHTML = '<img class="sp-avatar" src="" alt="" /><div class="sp-body">' +
    (event.type === 'dice-info'
      ? '<div class="sp-name"></div><div class="sp-dice"></div><div class="sp-sub"></div><div class="sp-next"></div>'
      : '<div class="sp-name"></div><div class="sp-rank"></div><div class="sp-lines"></div>') +
    '</div>';
  populateStat(el, event);
  return el;
}

function populateStat(el, event) {
  if (event.type === 'dice-info') renderDiceCard(el, event);
  else renderMoneyCard(el, event);
}

// !money / !rank — rank + CURRENT this-week money (same value/logic as the token's money
// badge: 🪙 current weekly balance, not "earned") + all-time earned.
function renderMoneyCard(el, msg) {
  el.querySelector('.sp-avatar').src = msg.profileImage || 'assets/avatar-fallback.svg';
  el.querySelector('.sp-name').textContent = msg.displayName;
  el.querySelector('.sp-rank').textContent = msg.rank
    ? `🏅 Rank #${msg.rank}${msg.totalPlayers ? ' of ' + msg.totalPlayers : ''} this week`
    : 'Unranked this week';
  el.querySelector('.sp-lines').innerHTML =
    `<div>🪙 ${msg.weeklyCoins} this week</div>` +
    (msg.level ? `<div class="mp-muted">⭐ Lv ${msg.level} this week</div>` : '') +
    `<div class="mp-muted">🏆 ${msg.lifetimeEarned} all-time earned</div>`;
}

// !dice — avatar + a row of 🎲 (capped) + the bucket breakdown + next-watch-die countdown.
function renderDiceCard(el, msg) {
  el.querySelector('.sp-avatar').src = msg.profileImage || 'assets/avatar-fallback.svg';
  el.querySelector('.sp-name').textContent = msg.displayName;
  const CAP = 12;
  // Mid multi-throw the backend has already spent the whole turn's daily dice; add back the
  // throws not yet SHOWN so the popup matches what's visually been thrown (not an instant 0).
  const pending = _pendingMultiThrows[msg.twitchId] || 0;
  const dailyShown = (msg.daily || 0) + pending;
  const totalShown = (msg.total || 0) + pending;
  msg = { ...msg, daily: dailyShown, total: totalShown };
  const dice = el.querySelector('.sp-dice');
  dice.innerHTML = '';
  if (msg.total > 0) {
    for (let i = 0; i < Math.min(msg.total, CAP); i++) {
      const d = document.createElement('span'); d.className = 'die-pip'; d.textContent = '🎲';
      dice.appendChild(d);
    }
    if (msg.total > CAP) {
      const more = document.createElement('span'); more.className = 'die-more'; more.textContent = `+${msg.total - CAP}`;
      dice.appendChild(more);
    }
    const cnt = document.createElement('span'); cnt.className = 'sp-count'; cnt.textContent = `${msg.total} left`;
    dice.appendChild(cnt);
  } else {
    const none = document.createElement('span'); none.className = 'die-none'; none.textContent = 'No dice left — earn more by watching!';
    dice.appendChild(none);
  }
  const cap = msg.cap ?? 6;
  const parts = [`📅 ${msg.daily}/${cap} Daily`, `⏱️ ${msg.watch}/${cap} Watch`];
  if (msg.welcome) parts.push(`🎁 ${msg.welcome} Welcome`);
  el.querySelector('.sp-sub').textContent = parts.join('  ·  ');
  const nextEl = el.querySelector('.sp-next');
  if (msg.minutesToNextWatch == null) {
    nextEl.textContent = msg.watch >= cap ? '⏱️ Watch dice full — spend some to earn more!' : '';
  } else {
    nextEl.textContent = `⏳ Next watch die in ~${msg.minutesToNextWatch} min (keep watching!)`;
  }
}

// !houses / !house — owner (or "for sale") for every BUILDING: the House tiles AND the Cafe.
function showHousesInfo(msg, holdMs) {
  const list = document.getElementById('houses-list');
  list.innerHTML = '';
  (msg.houses || []).forEach((h) => {
    const emoji = h.emoji || (h.kind === 'cafe' ? '☕' : '🏠');
    const sale = h.kind === 'cafe' ? 'for sale — land to open!' : 'for sale — land to build!';
    const row = document.createElement('div');
    row.className = 'house-row';
    if (h.owner) {
      const lvl = h.level ? `<span class="hr-lvl">Lv.${h.level} ${h.levelName || ''}</span>` : '';
      row.innerHTML = `<span class="hr-tile">Tile ${h.tileId}</span>` +
        `<span class="hr-emoji">${emoji}</span>` +
        `<img src="${h.owner.profileImage || 'assets/avatar-fallback.svg'}" alt="" />` +
        `<span class="hr-name">${h.owner.displayName}</span>` + lvl;
    } else {
      row.innerHTML = `<span class="hr-tile">Tile ${h.tileId}</span>` +
        `<span class="hr-emoji">${emoji}</span>` +
        `<span class="hr-sale">${sale}</span>`;
    }
    list.appendChild(row);
  });
  if (!list.children.length) list.innerHTML = '<div class="hr-sale">No buildings.</div>';
  _popShow(document.getElementById('houses-panel'), holdMs);
}

// !map / !board — the whole board as a 4-wide legend grid.
const _TILE_EMOJI = {
  start: '🏁', coin: '🪙', tax: '💸', 'tax-percent': '🩷', bonus: '🎁', 'roll-again': '🎲',
  booster: '🎴', duel: '⚔️', house: '🏠', cafe: '☕', gamble: '❓', jackpot: '💰',
};
// Lay the board out as a square loop (clockwise from top-left) the way you'd actually walk
// it, for ANY tile count. Picks a column width that fits the left panel, derives rows from
// the remaining perimeter, and walks the border. Even counts close perfectly; odd counts
// leave a single empty cell (a rectangle ring can't have an odd perimeter).
function _ringLayout(n) {
  if (n < 4) {
    return { cols: Math.max(1, n), rows: 1, cells: Array.from({ length: n }, (_, i) => ({ r: 1, c: i + 1 })), center: null };
  }
  const cols = n <= 28 ? 4 : n <= 44 ? 5 : 6;
  const rows = Math.max(3, Math.ceil((n - 2 * cols + 4) / 2)); // perimeter 2cols+2rows-4 ≥ n
  const order = [];
  for (let c = 1; c <= cols; c++) order.push({ r: 1, c });          // top edge L→R
  for (let r = 2; r <= rows; r++) order.push({ r, c: cols });       // right edge T→B
  for (let c = cols - 1; c >= 1; c--) order.push({ r: rows, c });   // bottom edge R→L
  for (let r = rows - 1; r >= 2; r--) order.push({ r, c: 1 });      // left edge B→T
  return {
    cols, rows,
    cells: order.slice(0, n),                       // first n border cells (rest = the odd-count gap)
    center: (rows >= 3 && cols >= 3) ? { rowEnd: rows, colEnd: cols } : null,
  };
}
function showBoardMap(msg, holdMs) {
  const grid = document.getElementById('map-grid');
  const board = msg.board || [];
  const you = msg.you || null;
  const L = _ringLayout(board.length);
  grid.classList.add('ring');
  grid.style.gridTemplateColumns = `repeat(${L.cols}, 1fr)`;
  grid.style.gridTemplateRows = `repeat(${L.rows}, 1fr)`;
  grid.innerHTML = '';

  // tileId → owner (house OR cafe) so those tiles can show the owner's avatar + name
  const owners = {};
  (msg.houses || []).forEach((h) => { if (h.owner) owners[h.tileId] = h.owner; });
  (msg.cafes || []).forEach((c) => { if (c.owner) owners[c.tileId] = c.owner; });

  board.forEach((t, i) => {
    const p = L.cells[i]; if (!p) return;
    const cell = document.createElement('div');
    cell.className = 'map-tile';
    cell.style.background = t.color || '#dfe3ea';
    cell.style.gridRow = p.r; cell.style.gridColumn = p.c;
    const here = you && you.position === t.id;
    if (here) cell.classList.add('current');
    const owner = owners[t.id];
    const body = ((t.type === 'house' || t.type === 'cafe') && owner)
      // Owned house/cafe: the tile icon AND the owner's avatar + name.
      ? `<div class="mt-emoji mt-emoji-sm">${_TILE_EMOJI[t.type] || '⬜'}</div>` +
        `<img class="mt-owner" src="${owner.profileImage || 'assets/avatar-fallback.svg'}" alt="" />` +
        `<div class="mt-ownername">${owner.displayName}</div>`
      : `<div class="mt-emoji">${_TILE_EMOJI[t.type] || '⬜'}</div>` +
        `<div class="mt-label">${t.label || t.type}</div>`;
    cell.innerHTML = `<div class="mt-num">#${t.id}</div>` + body + (here ? `<div class="mt-you">▶ YOU</div>` : '');
    grid.appendChild(cell);
  });

  // Center of the loop: where you are + what's coming up next (spans the hollow interior).
  if (L.center) {
    const center = document.createElement('div');
    center.className = 'map-center';
    center.style.gridRow = `2 / ${L.center.rowEnd}`;
    center.style.gridColumn = `2 / ${L.center.colEnd}`;
    if (you && board[you.position]) {
      const at = board[you.position];
      const next = board[(you.position + 1) % board.length];
      const lbl = (t) => `${_TILE_EMOJI[t.type] || ''} ${t.label || t.type}`;
      center.innerHTML =
        `<img src="${you.profileImage || 'assets/avatar-fallback.svg'}" alt="" />` +
        `<div class="mc-name">${you.displayName}</div>` +
        `<div class="mc-here">You're on ${lbl(at)} (#${you.position})</div>` +
        `<div class="mc-next">Next: ${lbl(next)}</div>`;
    } else {
      center.innerHTML = `<div class="mc-name">🎲 Dandeloria</div>` +
        `<div class="mc-here">Roll to move around the board!</div>`;
    }
    grid.appendChild(center);
  }

  _popShow(document.getElementById('map-panel'), holdMs);
}

// !rules — a tile guide: one row per tile type (icon + name + a one-glance blurb) so a
// viewer who opens it instantly knows what each board tile does. Colors/values mirror the
// board (game.ts) and the live tunables so the text never drifts.
function showRulesInfo(msg, holdMs) {
  const r = msg.rules || {};
  const dice = r.propertyDice || 2;
  const tiles = [
    ['🏁', '#EDE2C4', 'START',   `Pass it for salary (${r.salaryBase}+, more each lap). Land exactly on it → +${r.startLandBonus || 50}% bonus!`],
    ['🪙', '#BFE6DC', 'Coin',    `Land here for free coins.`],
    ['💎', '#A6DCF0', 'Bonus',   `A bigger coin reward.`],
    ['💸', '#E6C5D5', 'Tax',     `Pay a fee — it feeds the 💰 Jackpot.`],
    ['🩷', '#DDA9C0', 'Tax -%',  `Loses ${r.taxPercent || 25}% of your coins — hurts the rich most.`],
    ['🎴', '#CDE7FF', 'Booster', `Win cards that auto-boost your coins.`],
    ['🎲', '#ABD7E8', 'Die +1',  `Free extra die — roll again!`],
    ['🏠', '#C4CDEE', 'House',   `Build it; rent grows ${r.houseRentPercent}%→${r.houseRentMaxPercent || 31}% as it levels up to a ${r.houseTopName || 'Grand Hotel'}. Roll 6 = steal (keeps its level!). Your own → Dice ×${dice}.`],
    ['☕', '#E8D8B0', 'Cafe',    `Build it; passers pay a toll & it grows toward a ${r.cafeTopName || 'Grand Cafe'}. Land on it to take over. Your own → Dice ×${dice}.`],
    ['⚔️', '#E3ABC0', 'Duel',    `Fight a rival — best of ${r.duelHearts || 3} hearts. The loser pays ${r.duelStealPercent || 25}% of their coins!`],
    ['❓', '#D4C5F0', 'Gamble',  `Risk your coins for a big swing (min win ${r.gambleMinGain}).`],
    ['💰', '#F0D88C', 'Jackpot', `Win the whole hidden pot!`],
  ];
  document.getElementById('rules-body').innerHTML = tiles.map(([icon, color, name, desc]) =>
    `<div class="rule-tile">` +
      `<span class="rule-icon" style="background:${color}">${icon}</span>` +
      `<span class="rule-text"><b>${name}</b> — ${desc}</span>` +
    `</div>`
  ).join('');
  _popShow(document.getElementById('rules-panel'), holdMs);
}

// Replace the local house-ownership map from a fresh `state` broadcast.
function syncHouses(houses) {
  if (typeof HOUSES !== 'object') return;
  for (const k of Object.keys(HOUSES)) delete HOUSES[k];
  (houses || []).forEach((h) => { HOUSES[h.tileId] = Object.assign({ level: h.level || 1 }, h.owner); });
}

// ── Animation queue ───────────────────────────────────────────────────────────
// Rolls and skips share the roll panel, so they must play one at a time.
function enqueueEvent(event) {
  if (event.type === 'roll' && event.seq && event.seq.multi) {
    _pendingMultiThrows[event.twitchId] = (_pendingMultiThrows[event.twitchId] || 0) + 1;
  }
  rollQueue.push(event);
  if (!animating) processNext();
}

function processNext() {
  if (!rollQueue.length) { // turn done → clear any drift
    animating = false;
    for (const k in _pendingMultiThrows) delete _pendingMultiThrows[k];
    return;
  }
  animating = true;
  const event   = rollQueue.shift();
  const animate = event.type === 'skipped' ? animateSkipEvent
                : event.type === 'jail-attempt' ? animateJailAttempt
                : animateRollEvent;
  animate(event).then(processNext);
}

// ── Roll wrapper: first-timer welcome → the roll → any passing-START pack ──────
async function animateRollEvent(event) {
  // Multi-throw turn: when a player rolls with daily dice, the backend tags every throw with
  // seq {index, multi, last}. While this isn't the LAST throw of the turn, keep the board UP
  // after this one so the whole turn plays as one seamless sequence (board up → throw → resolve
  // → throw → … → board down on the last throw only). `last` already accounts for roll-again /
  // property dice extending the turn.
  const moreToCome = !!(event.seq && !event.seq.last);
  if (event.welcome) await animateWelcome(event);
  const hasStartPack = !!(event.startPack && event.startPack.cards && event.startPack.cards.length);
  const m = event.milestone;
  const hasMilestone = !!(m && m.booster && m.booster.cards && m.booster.cards.length);
  // Keep the board + character ON SCREEN through a pass-START pack / milestone OR more throws.
  await animateRollCore(event, { keepPanel: hasStartPack || hasMilestone || moreToCome });
  if (hasStartPack) {
    await sleep(350);
    await animateBoosterOpen(event.startPack, { displayName: event.displayName, profileImage: event.profileImage, twitchId: event.twitchId });
    await sleep(300);
  }
  if (hasMilestone) {
    // Lap milestone: a banner + the bonus dice drop + a free pack.
    await sleep(250);
    if (typeof showToast === 'function') showToast(`🏅 Milestone! Lv ${m.level} — +${m.dice} dice & a free pack!`, 3400);
    if (m.dice > 0 && typeof grantPropertyDie === 'function') grantPropertyDie(m.dice, event.newDice);
    await sleep(820);
    await animateBoosterOpen(m.booster, { displayName: event.displayName, profileImage: event.profileImage, twitchId: event.twitchId });
    await sleep(300);
  }
  if ((hasStartPack || hasMilestone) && !moreToCome) { document.getElementById('roll-panel').classList.remove('visible'); await sleep(600); }
}

// ── Player frame / skin ───────────────────────────────────────────────────────
// Default = NO frame (just the round #strip-avatar). To equip a cosmetic frame,
// drop the art in overlay/assets/skins/ and call setStripFrame('frame-gold.svg').
// Pass null/'' to clear it back to no frame. (When a skins system exists, send the
// player's equipped skin on the roll event and call this from the roll handlers.)
function setStripFrame(file) {
  const f = document.getElementById('strip-frame');
  if (!f) return;
  if (file) f.setAttribute('src', 'assets/skins/' + file);
  else f.removeAttribute('src');
}

// ── First-timer welcome: "Welcome to Dandeloria!" + a ×N dice bag + a free pack ─
async function animateWelcome(event) {
  const { displayName, profileImage, welcome } = event;

  // Set up the panel with the character standing on START.
  document.getElementById('strip-avatar').src = profileImage || '';
  if (typeof setTokenSkin === 'function') setTokenSkin(skinFor(event.twitchId, event.skin), profileImage);
  applyRankGlow(event.twitchId); // new viewer won't be Top 5, but this clears any stale glow
  setStripName(displayName, event.twitchId);
  document.getElementById('strip-dice').classList.add('hidden');
  document.getElementById('strip-coins').classList.add('hidden');
  document.getElementById('strip-rolled').classList.add('hidden');
  hideEffectResult();
  buildTileStrip(0, 0); // 3-tile strip centred on START (… 23 · START · 1 …)

  document.getElementById('roll-panel').classList.add('visible');
  await nextFrame();
  const positions = getStripTilePositions();
  if (positions.length) {
    const idx = 0; // START is the character's own (leftmost) tile
    positionTokenVertically(positions[idx]);
    snapTokenX(positions[idx].centerX);
    revealStripTile(idx);
  }
  await sleep(650);

  // Slide in the skins chooser BEHIND the character (#skins-panel z-index 80 < roll-panel 100,
  // so the character stays in front and the panel is never above it) so a brand-new player sees
  // which Fat Animals they can pick (!cat, !bunny, …) right as they're welcomed.
  await showWelcomeSkins();

  // Welcome text + fanfare.
  showToast(`🎉 ${welcome.text || 'Welcome!'} — here's a starter bag of dice + a free pack! Pick a character below 👇`, 4500);
  showEffectResult({ type: 'bonus', message: `🎉 ${welcome.text || 'Welcome!'}` });
  playBonus();
  await sleep(950);

  // A die drops on them carrying a ×N (the welcome bag), like the +1 tile.
  spawnDieDrop(`×${welcome.dice}`);
  playRollAgain();
  popBadge('strip-dice', `🎲 +${welcome.dice} dice!`);
  await sleep(1900);

  // Keep the board + character on screen THROUGH the pack reveal AND straight into the roll
  // that follows — the panel is NOT hidden here, so the board never drops out between the
  // welcome gifts and the dice throw (seamless). animateRollCore takes over with it still up.
  if (welcome.booster) await animateBoosterOpen(welcome.booster, { displayName, profileImage, twitchId: event.twitchId });
  // No pause here — the pack has faded; the roll follows immediately (animateRollCore also
  // skips its slide-wait since the board is already up), so the die throw is near-instant.
}

// ── Full roll animation sequence ──────────────────────────────────────────────
// The twitchId currently shown on the strip — so the glow can update live if the
// leaderboard shifts mid-animation.
let _stripTwitchId = null;
function applyRankGlow(twitchId) {
  _stripTwitchId = twitchId || null;
  refreshTokenRankGlow();
}
function refreshTokenRankGlow() {
  const top = isTopRank(_stripTwitchId);
  const wrap = document.getElementById('strip-avatar-wrap');
  if (wrap) wrap.classList.toggle('gold-rank', top); // round-avatar spinning ring
  const tok = document.getElementById('strip-token');
  if (tok) tok.classList.toggle('gold-rank', top);   // gates the animal glow/sparkles/portrait frame
}

// ── Camera (board scroll) for the current TURN ────────────────────────────────
// The character walks RIGHT across the left half of the board freely; once it reaches the
// MIDDLE (CAM_LOCK) the board scrolls to keep it there (so there's always road ahead). On the
// LAST throw of a multi-roll turn the lock is released to the right EDGE so the character can
// finish near the end of the screen without an unnecessary pan. State persists across the throws
// of one turn (a multi-roll accumulates position instead of resetting to the left each throw).
const CAM_LOCK = 3;        // middle anchor: the furthest screen slot the token rests at mid-turn
let _camScroll = 0;        // tiles the board is scrolled left
let _camCharDom = 0;       // DOM index of the character's current tile
let _camScreenIdx = 0;     // screen slot the token sits at (0 = left anchor)
let _camPositions = [];    // fixed screen-slot positions (measured at turn start, scroll 0)
let _camTileStep = 194;    // px per tile

// Advance the character ONE board tile, scrolling the board only if it would pass `cap`.
function camAdvanceOne(cap, onReveal) {
  const strip = document.getElementById('tile-strip');
  const token = document.getElementById('strip-token');
  _camCharDom += 1;
  if (_camCharDom - _camScroll > cap) _camScroll = _camCharDom - cap; // hit the lock → scroll instead
  _camScreenIdx = _camCharDom - _camScroll;
  if (onReveal) onReveal(_camCharDom);
  revealStripTile(_camCharDom);
  // Sparkle trail at higher tiers — drop it on the tile just LEFT (`_camCharDom - 1`), anchored to
  // that tile so it rides the board pan (see _hopTrail). _camCharDom was just incremented above.
  if (_currentTrail > 0) _hopTrail(_currentTrail, strip.querySelectorAll('.strip-tile')[_camCharDom - 1]);
  if (typeof playTok === 'function') playTok();
  strip.style.transition = 'transform 0.42s cubic-bezier(0.33, 1, 0.68, 1)';
  strip.style.transform = `translateX(${-_camScroll * _camTileStep}px)`;
  const slot = _camPositions[_camScreenIdx] || _camPositions[_camPositions.length - 1];
  if (slot) document.getElementById('strip-token').style.left = slot.centerX + 'px'; // walk (CSS-eased)
}

// Hop the character `count` tiles with the camera, vertical-bouncing on each step.
function camHopTiles(count, cap, onReveal) {
  return new Promise((resolve) => {
    const inner = document.getElementById('strip-bounce');
    let i = 0;
    function step() {
      if (i >= count) { resolve(); return; }
      i++;
      camAdvanceOne(cap, onReveal);
      inner.classList.remove('hopping');
      void inner.offsetWidth;
      inner.classList.add('hopping');
      setTimeout(() => { inner.classList.remove('hopping'); setTimeout(step, 70); }, 420);
    }
    step();
  });
}

async function animateRollCore(event, opts = {}) {
  const { displayName, profileImage, dice, fromTile, toTile, effect, passedStart } = event;
  const _panel = document.getElementById('roll-panel');
  const _alreadyUp = _panel.classList.contains('visible');

  // ── Setup ──
  document.getElementById('strip-avatar').src = profileImage || '';
  if (typeof setTokenSkin === 'function') setTokenSkin(skinFor(event.twitchId, event.skin), profileImage);
  applyRankGlow(event.twitchId); // Top-5-this-week → gold shimmer frame on the token
  setStripName(displayName, event.twitchId);
  setStripLevel(event); // Lv pill + tier; stores the sparkle-trail intensity for the hop
  _currentRollerId = event.twitchId; // don't draw the roller as a resident on the strip
  // Seed the landing tile's residents from the payload so their pics are already ON the tile as
  // the character hops toward it (instead of popping in at landing — esp. in the test/fresh overlay).
  if (event.tilePlayers && typeof event.toTile === 'number') _tileResidents[event.toTile] = event.tilePlayers;
  document.getElementById('strip-dice').classList.add('hidden');
  document.getElementById('strip-coins').classList.add('hidden');
  document.getElementById('strip-rolled').classList.add('hidden');
  hideEffectResult();

  // ── Camera-follow board ──
  // First throw of a turn → build a fresh strip (character at the LEFT, camera reset). Continuation
  // throws of a multi-roll KEEP the strip + camera so the character holds its position (it doesn't
  // snap back to the left); the camera only resets on a new turn.
  const isFirstOfTurn = !(event.seq && event.seq.index > 0);
  const strip = document.getElementById('tile-strip');
  if (isFirstOfTurn) {
    buildTileStrip(fromTile, toTile);
    _camScroll = 0; _camCharDom = 0; _camScreenIdx = 0;
  }
  // Make sure there are enough forward tiles for this throw's advance + the road shown ahead.
  const _tilesNow = strip.querySelectorAll('.strip-tile');
  const _needLen = _camCharDom + dice + STRIP_FORWARD + 1;
  if (_needLen > _tilesNow.length && typeof appendStripTiles === 'function') {
    const lastId = Number(_tilesNow[_tilesNow.length - 1].dataset.tileId);
    appendStripTiles(lastId, _needLen - _tilesNow.length);
  }

  // ── Board + character slide up ──
  _panel.classList.add('visible');
  await nextFrame();

  if (isFirstOfTurn) {
    _camPositions = getStripTilePositions(); // fixed screen slots, measured un-scrolled
    if (!_camPositions.length) return;
    _camTileStep = (_camPositions.length > 1) ? (_camPositions[1].centerX - _camPositions[0].centerX) : 194;
    positionTokenVertically(_camPositions[0]);
    snapTokenX(_camPositions[0].centerX);
  }
  if (!_camPositions.length) return;

  // Camera lock: mid-turn the character rests at the MIDDLE (CAM_LOCK). The LAST throw of a
  // multi-roll releases the lock to the right EDGE so it can finish at the end of the screen
  // without an unnecessary pan. A single throw uses the middle lock (so 4–6 still pans after 3).
  const isLastOfMulti = !!(event.seq && event.seq.multi && event.seq.last);
  const cap = isLastOfMulti ? STRIP_FORWARD : CAM_LOCK;

  // ── Wait for panel slide (first throw) / brief settle (continuation) ──
  await sleep(isFirstOfTurn ? (_alreadyUp ? 120 : 600) : 80);

  // ── 3. Die spawns above the character ──
  spawnDice();
  await sleep(380); // spawn animation settles

  // ── 4. Die spins ──
  startDiceSpin();
  await sleep(1500); // spin for 1.5s...

  // ── 5. Character jumps up to hit the die ──
  playJump();
  jumpCharacterUp();
  // Play the jump cycle once (up → fall) for the die-hop, then settle back to idle so it
  // doesn't freeze on the last fall frame.
  if (animalActive()) tokenSprite.play('jump', { fps: 20 }).then(() => { if (animalActive()) tokenSprite.idle(); });
  await sleep(280); // character peaks at ~280ms (50% of 560ms jump)

  // ── 6. Character hits die — stops spin, shows result, die bumps ──
  playDieHit();
  landDice(dice);
  await sleep(280); // character lands back down

  // Die thrown → show the rolled value above the die symbol.
  popBadge('strip-rolled', `🎲 Rolled ${dice}`);

  // ── 7. Pause to read the result ──
  await sleep(1300);

  // ── 8. Die (and its "Rolled" badge) hide; character hops with the dice-left badge ──
  document.getElementById('dice-wrap').classList.add('hidden');
  // Now that the die is gone, show how many dice are left AFTER spending this one.
  // (A +1 tile bumps this back up on landing — see the hop callback below.)
  if (typeof event.newDice === 'number') {
    const spent = event.extraRoll ? Math.max(0, event.newDice - 1) : event.newDice;
    popBadge('strip-dice', `🎲 ${spent} left`);
  }
  // This throw's daily die has now been SHOWN as spent → the !dice popup reflects it from here.
  if (event.seq && event.seq.multi && _pendingMultiThrows[event.twitchId] > 0) _pendingMultiThrows[event.twitchId]--;
  // This week's coins, shown just above the dice-left badge (stays until the panel hides).
  showWeeklyCoins(event);

  // On a house BUILD, the empty "for sale" plot stays visible while the character
  // rolls toward it, then is cleared the instant the landing tile is revealed —
  // BEFORE the highlight — so you never see plot + highlight together. Other house
  // tiles passed along the way keep their plot.
  // The character's position ACCUMULATES across a multi-roll turn, so the landing tile's DOM
  // index is the running index, not just `dice`.
  const throwStartDom = _camCharDom;
  const landingDom = throwStartDom + dice;
  const onHopReveal = (currentDom) => {
    if (currentDom === landingDom && effect.type === 'house' && event.house && event.house.action === 'build') {
      const landingTile = document.querySelectorAll('.strip-tile')[landingDom];
      landingTile?.parentElement?.querySelector('.tile-plot')?.remove();
    }
  };

  // Hop a run of `count` tiles with the camera, running the animal's jump clip across it
  // (~24fps ≈ one jumpUp+jumpFall cycle per 0.42s tile arc), then settle back to idle.
  const hopRun = async (count) => {
    if (count <= 0) return;
    if (animalActive()) tokenSprite.play('jump', { loop: true, fps: 24 });
    await camHopTiles(count, cap, onHopReveal);
    if (animalActive()) tokenSprite.idle();
  };

  // Some tiles the move PASSES OVER are "events" the character STOPS for on the way: passing
  // START (collect salary) and passing an owned cafe (pay the toll). These are OFFSETS within
  // this throw (1..dice-1); we hop run-by-run, play each stop, then carry on to the landing.
  const sz = (typeof BOARD_SIZE === 'number') ? BOARD_SIZE : 24;
  const stops = [];
  if (event.passedStart && event.toTile !== 0 && typeof event.salary === 'number' && event.salary > 0) {
    const startOff = (sz - (event.fromTile % sz)) % sz; // tiles from fromTile to board tile 0
    if (startOff > 0 && startOff < dice) stops.push({ off: startOff, kind: 'start' });
  }
  if (event.cafeToll) {
    const cafeOff = (event.cafeToll.tileId - event.fromTile + sz) % sz;
    if (cafeOff > 0 && cafeOff < dice) stops.push({ off: cafeOff, kind: 'cafe' });
  }
  stops.sort((a, b) => a.off - b.off);

  let weeklyRunning = (typeof event.weeklyCoinsBefore === 'number') ? event.weeklyCoinsBefore : null;
  let cursorOff = 0;
  for (const stop of stops) {
    await hopRun(stop.off - cursorOff);
    if (stop.kind === 'start') {
      if (weeklyRunning != null) weeklyRunning += (event.salary || 0);
      await animateStartPass(event.salary || 0, weeklyRunning, event);
    } else {
      if (weeklyRunning != null) weeklyRunning = Math.max(0, weeklyRunning - (event.cafeToll.amount || 0));
      if (typeof animateCafeToll === 'function') await animateCafeToll(event.cafeToll, weeklyRunning);
    }
    cursorOff = stop.off;
  }
  await hopRun(dice - cursorOff);
  // Highlight the destination tile (the camera left it sitting under the token).
  if (typeof revealStripTile === 'function') revealStripTile(landingDom, true);
  await playLandingEffect(event, displayName, profileImage, effect, landingDom, passedStart, opts);
}

// Passing START: stop on the tile, collect salary (money up + coins + lap fanfare), then
// the badge slot-rolls to `weeklyTarget`. The character carries on right after.
async function animateStartPass(salary, weeklyTarget, event) {
  if (typeof playLapComplete === 'function') playLapComplete();
  await sleep(320); // brief beat standing on START
  if (typeof showEffectResult === 'function') {
    showEffectResult({ type: 'start', message: `🏁 Passed START — +💰${salary} salary!` });
  }
  if (typeof triggerCoinParticles === 'function') triggerCoinParticles({ type: 'start', coins: salary });
  if (typeof animateWeeklyCoinsTo === 'function' && typeof weeklyTarget === 'number') animateWeeklyCoinsTo(weeklyTarget);
  // Completing a lap = a LEVEL UP → the burst (pill ticks up + sparkles + fanfare + banner).
  if (event && event.leveledUp) { await sleep(280); _levelUpBurst(); }
  await sleep(900); // short — walk on after the salary registers
  if (typeof hideEffectResult === 'function') hideEffectResult();
}

// ── Players on the board + tile bump (pickpocket) ─────────────────────────────
// _tileResidents: position → [{twitchId, displayName, profileImage, coins}] (richest-first),
// synced from `state` — used to draw small profile pics ON each board tile (Layer A) and to
// fly coins on a mug. _currentRollerId is excluded (they're the one hopping).
let _tileResidents = {};
let _currentRollerId = null;
function syncTilePlayers(viewers) {
  _tileResidents = {};
  Object.values(viewers || {}).forEach((v) => {
    const pos = v.position || 0;
    (_tileResidents[pos] = _tileResidents[pos] || []).push({ twitchId: v.twitchId, displayName: v.displayName, profileImage: v.profileImage, coins: v.coins || 0, skin: v.skin || null });
  });
  for (const k in _tileResidents) _tileResidents[k].sort((a, b) => b.coins - a.coins); // richest first
}
// Draw the small resident profile pics ON a board tile (called from board.js per tile). The 3
// RICHEST (the list is sorted richest-first) + a "+N" for the rest; the current roller is left
// out. `from` (an array) overrides the state map (used by the bump so a test/landing always
// shows its own residents).
function renderStripResidents(wrap, tileEl, tileId, from) {
  const list = (from || _tileResidents[tileId] || []).filter((p) => !p.twitchId || p.twitchId !== _currentRollerId);
  if (!list.length) return;
  wrap.querySelector('.tile-residents')?.remove();
  const host = document.createElement('div'); host.className = 'tile-residents';
  list.slice(0, 3).forEach((p) => {
    // If this resident equipped a Fat Animal, stand a SMALL static idle sprite on the tile (looks
    // like a little NPC); otherwise show their round profile pic. Either way it sits above the
    // tile label, so the tile name stays readable.
    const skin = (typeof skinFor === 'function') ? skinFor(p.twitchId, p.skin) : null;
    const idle = skin && typeof animalData === 'function' && (animalData(skin)?.frames?.idle || [])[0];
    if (idle) {
      const an = document.createElement('div'); an.className = 'tile-resident-animal';
      an.style.backgroundImage = `url("${idle}")`;
      // A tiny profile pic floats ABOVE the animal's head (below would cover the tile label), so
      // you can still tell WHO each animal is.
      const mini = document.createElement('img'); mini.className = 'tile-resident-mini';
      mini.src = p.profileImage || 'assets/avatar-fallback.svg'; mini.onerror = () => { mini.src = 'assets/avatar-fallback.svg'; };
      an.appendChild(mini);
      host.appendChild(an);
    } else {
      const im = document.createElement('img'); im.className = 'tile-resident-pic';
      im.src = p.profileImage || 'assets/avatar-fallback.svg'; im.onerror = () => { im.src = 'assets/avatar-fallback.svg'; };
      host.appendChild(im);
    }
  });
  if (list.length > 3) { const m = document.createElement('div'); m.className = 'tile-resident-more'; m.textContent = `+${list.length - 3}`; host.appendChild(m); }
  wrap.appendChild(host);
  return host;
}
// The MUG, as a compact duel-style face-off a bit ABOVE the board: robber (you) on the left,
// victim on the right, both with pic + name + money badge. Coins stream victim → robber and the
// two money labels tick at the SAME time (victim ↓, robber ↑), like the duel result.
async function animateBump(event) {
  const b = event.bump;
  if (!b || !b.victim) return;
  const amount = b.amount || 0;
  const v = b.victim;
  const vName = v.displayName || 'Rival';
  const overlay = document.getElementById('bump-overlay');
  const robber = document.getElementById('bump-robber');
  const victim = document.getElementById('bump-victim');
  if (!overlay || !robber || !victim) return;

  // Robber = the roller (numbers off the roll payload — weeklyCoins is the post-mug total).
  const rAfter = (typeof event.weeklyCoins === 'number') ? event.weeklyCoins : 0;
  const rBefore = Math.max(0, rAfter - amount);
  robber.querySelector('.bump-pic').src = event.profileImage || 'assets/avatar-fallback.svg';
  robber.querySelector('.bump-name').textContent = event.displayName || 'You';
  victim.querySelector('.bump-pic').src = v.profileImage || 'assets/avatar-fallback.svg';
  victim.querySelector('.bump-name').textContent = vName;
  victim.classList.remove('robbed');

  const rMoney = robber.querySelector('.bump-money');
  const vMoney = victim.querySelector('.bump-money');
  const setBadge = (typeof setBadgeRank === 'function') ? setBadgeRank : null;
  rMoney.querySelector('.coin-val').textContent = rBefore;
  vMoney.querySelector('.coin-val').textContent = (typeof v.coinsBefore === 'number') ? v.coinsBefore : 0;
  if (setBadge) { setBadge(rMoney, event.weeklyRankBefore); setBadge(vMoney, v.rankBefore); }
  rMoney.classList.remove('hidden'); vMoney.classList.remove('hidden');

  // The board token's badges (money / dice-left) and name-row (name + Lv pill) sit above the
  // character and would float behind the face-off — hide them for the face-off, restore after
  // (the money badge re-animates on the tile's own resolve right after this).
  const sCoins = document.getElementById('strip-coins'), sDice = document.getElementById('strip-dice');
  const sRolled = document.getElementById('strip-rolled'), sNameRow = document.getElementById('strip-namerow');
  const wasShown = { coins: sCoins && !sCoins.classList.contains('hidden'), dice: sDice && !sDice.classList.contains('hidden') };
  [sCoins, sDice, sRolled].forEach((el) => el && el.classList.add('hidden'));
  if (sNameRow) sNameRow.style.visibility = 'hidden';

  // ── Enter ──
  overlay.classList.remove('hidden', 'closing');
  void overlay.offsetWidth;
  overlay.classList.add('active');
  if (typeof showToast === 'function') {
    showToast(amount > 0 ? `🥷 ${event.displayName} mugged ${vName} for 💰${amount}!` : `😶 ${event.displayName} bumped ${vName} — nothing to take`, 3000);
  }
  if (typeof playWhoosh === 'function') playWhoosh();
  await sleep(620);

  if (amount > 0) {
    victim.classList.add('robbed');                       // the victim pic shakes
    if (typeof playTax === 'function') playTax();
    const rr = robber.querySelector('.bump-pic').getBoundingClientRect();
    const vr = victim.querySelector('.bump-pic').getBoundingClientRect();
    _coinFlowXY(vr.left + vr.width / 2, vr.top + vr.height / 2, rr.left + rr.width / 2, rr.top + rr.height / 2, amount);
    // Both labels tick CONCURRENTLY (victim drops, robber climbs), rank refreshes after.
    if (typeof slotRollCoins === 'function') {
      slotRollCoins(vMoney.querySelector('.coin-val'), (typeof v.coinsAfter === 'number') ? v.coinsAfter : 0)
        .then(() => { if (setBadge) setBadge(vMoney, v.rank); });
      slotRollCoins(rMoney.querySelector('.coin-val'), rAfter)
        .then(() => { if (setBadge) setBadge(rMoney, event.weeklyRank); });
    }
    if (typeof animalCheer === 'function') animalCheer();  // the robber's happy hop on the strip
    await sleep(1500);
  } else {
    await sleep(900);
  }

  // ── Exit ──
  overlay.classList.add('closing');
  await sleep(380);
  overlay.classList.remove('active', 'closing');
  overlay.classList.add('hidden');
  // Restore the strip badges that were showing (money badge re-animates on the tile resolve).
  if (wasShown.coins) sCoins.classList.remove('hidden');
  if (wasShown.dice)  sDice.classList.remove('hidden');
  if (sNameRow) sNameRow.style.visibility = '';
}
// Coins stream from (x0,y0) to (x1,y1) — host on <body> so position:fixed is viewport-relative.
function _coinFlowXY(x0, y0, x1, y1, amount) {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed; left:0; top:0; width:0; height:0; z-index:122; pointer-events:none;';
  document.body.appendChild(host);
  const n = Math.min(16, 6 + Math.floor(amount / 5));
  for (let i = 0; i < n; i++) {
    const c = document.createElement('div'); c.className = 'bump-coin'; c.textContent = '🪙';
    const jx = (Math.random() - 0.5) * 26, jy = (Math.random() - 0.5) * 20;
    c.style.left = (x0 + jx) + 'px'; c.style.top = (y0 + jy) + 'px';
    c.style.setProperty('--x1', (x1 - x0 - jx) + 'px');
    c.style.setProperty('--y1', (y1 - y0 - jy) + 'px');
    c.style.animationDelay = (i * 0.045) + 's';
    host.appendChild(c);
  }
  setTimeout(() => host.remove(), 1500);
}

// ── Shared landing renderer ───────────────────────────────────────────────────
// Once the token has hopped onto its destination tile, play that tile's outcome:
// booster reveal / duel / house / gamble / jackpot / plain effect. Shared by a normal
// roll AND a successful jailbreak, so an escaped player's landed tile always resolves.
// Resolves once the roll panel has been hidden again.
async function playLandingEffect(event, displayName, profileImage, effect, toIdx, passedStart, opts = {}) {
  // Salary for PASSING START is shown mid-hop (animateStartPass). LANDING exactly on START
  // (toTile === 0, the bullseye) is the destination — the 'start' tile branch below shows
  // the bonus amount; just play the lap fanfare here.
  if (passedStart && event.toTile === 0) playLapComplete();

  // Tile bump: you landed where other players were resting → the mug face-off plays FIRST
  // (coins fly victim → robber, both money labels tick), then the tile's own effect.
  if (event.bump) await animateBump(event);

  // Booster tile: show the tile result briefly, then the pack-rip reveal. Keep the
  // character + tiles ON SCREEN through the reveal (the reveal docks in the LEFT column
  // over a transparent backdrop), and label the pack with whose it is — so viewers can
  // see who pulled the cards. Hide the panel only AFTER the cards are gone.
  if (effect.type === 'booster' && event.booster) {
    playTileEffect('booster');
    showEffectResult(effect);
    animalCheer(); // excited for the pack
    await sleep(900);
    await animateBoosterOpen(event.booster, { displayName, profileImage, twitchId: event.twitchId });
    bumpWeekly(event); // covers any salary gained when this booster came from passing START
    if (!opts.keepPanel) {
      document.getElementById('roll-panel').classList.remove('visible');
      await sleep(600);
    }
    return;
  }

  // Duel tile: show "⚔️ Duel!", then the head-to-head dice-off.
  if (effect.type === 'duel' && event.duel) {
    playTileEffect('duel');
    showEffectResult(effect);
    await sleep(800);
    document.getElementById('roll-panel').classList.remove('visible');
    await sleep(450);
    if (event.duel.skipped) showToast(`${displayName} found no rivals to duel!`);
    else {
      // The roller's coin card activates AFTER the fight resolves (winner crowned) — a GAIN
      // card if they won, a LOSS card if they lost (so the sign matches). The ⚔️ shield
      // (+1 heart) is handled inside animateDuel at the start, not here.
      const onDuelResolved = () => {
        if (event.cardActivation) animateCardActivation(event.cardActivation, event.duel.win ? (event.duel.amount || 0) : -(event.duel.amount || 0));
      };
      // The roller's coin card shows the amount, so the duel banner drops the "💰X".
      const duelGainCard = !!event.cardActivation;
      const atkSkin = (typeof skinFor === 'function') ? skinFor(event.twitchId, event.skin) : null;
      // The attacker's rank before/after rides the top-level payload — hand it to the duel
      // so its money/rank badge can refresh the same as the strip.
      event.duel.attackerRankBefore = event.weeklyRankBefore;
      event.duel.attackerRank = event.weeklyRank;
      await animateDuel(event.duel, displayName, profileImage, onDuelResolved, duelGainCard, atkSkin);
      // (No extra toast here — the duel result banner + the ⚔️ protect card already show it.)
    }
    return;
  }

  // House tile: stays on the roll panel (no separate screen). The house is
  // built / paid / stolen right behind the tile the character landed on.
  if (effect.type === 'house' && event.house) {
    playTileEffect('house');
    // rent/steal = a VISITOR rolls a die first, so only show a neutral intro here;
    // animateHouseOnStrip reveals the outcome (red rent / steal) AFTER the die lands.
    const act = event.house.action;
    const houseOwner = act === 'steal' ? event.house.oldOwner : event.house.owner;
    const houseKeyOverride = act === 'steal' && event.house.stealCard && event.house.brokeCard;
    if (houseKeyOverride) {
      // 🗝️ override: the owner's 🏡 shield DEFENDS first (read as "protected") — it then gets
      // slashed away below and only THEN does it say "stole" (in animateHouseOnStrip).
      showEffectResult({ type: 'house', message: `🏡 ${(houseOwner && houseOwner.displayName) || 'The owner'}'s house is protected!` });
    } else if (act === 'rent' || act === 'steal') {
      // Name the OWNER being visited: for a steal that's the old owner (the thief
      // is event.house.owner); for rent it's the owner.
      showEffectResult({ type: 'house', message: `🏠 ${(houseOwner && houseOwner.displayName) || 'Someone'}'s house — roll!` });
    } else {
      // build intro / collect (= "free die on your own house") intro.
      showEffectResult({ type: 'house', message: houseMessage(event.house) });
    }
    const tileEl = document.querySelectorAll('.strip-tile')[toIdx];
    const houseOrigin = tileEl ? (() => { const r = tileEl.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })() : null;
    // 🗝️ override clash: await the 🏡 shield SHATTERING first (the defence fails), THEN fire
    // the 🗝️ "This is mine, peasant" key card NON-BLOCKING so the crumble + happy hop play
    // AT THE SAME TIME as the key is shown (not after it fades). Mirrors the cafe steal.
    if (act === 'steal' && event.house.stealCard) {
      if (event.house.brokeCard && typeof animateProtectShatter === 'function') {
        await animateProtectShatter(event.house.brokeCard, houseOrigin);
      }
      if (typeof animateCardActivation === 'function') animateCardActivation(event.house.stealCard); // concurrent with crumble
    }
    // Pay Rent has a 2nd phase (die): the loss card activates the instant the rent
    // is settled — fired from animateHouseOnStrip's onPay hook so it flies WITH the
    // coin-loss animation (or immediately, with no wait, when the loss was blocked).
    const onRentPay = (event.cardActivation && act === 'rent')
      ? () => animateCardActivation(event.cardActivation, -(event.house.amount || 0))
      : null;
    // Suppress the in-strip money text whenever a card will show the amount itself.
    // `newDice` lets the collect branch bump the dice-left badge after the free die drops.
    await animateHouseOnStrip(event.house, tileEl, displayName, !!event.cardActivation, onRentPay, event.newDice);
    // Built → happy hop. (steal's hop, collect's hop, and rent's wince all fire DURING
    // animateHouseOnStrip — synced to the crumble / free-dice drop / coin loss.)
    if (act === 'build') animalCheer();
    // 🏡 won (blocked a die-6): show it defending — flies out of the house, no break.
    if (act === 'rent' && event.house.protectCard) {
      await animateProtectActivate(event.house.protectCard, houseOrigin);
    }
    // Event-card callouts.
    if (event.house.forcedBy) showToast(`${event.house.forcedBy.icon} ${event.house.forcedBy.name} — guaranteed steal!`);
    if (event.house.blockedBy) showToast(`${event.house.blockedBy.icon} ${event.house.owner.displayName}'s ${event.house.blockedBy.name} blocked the steal!`);
    bumpWeekly(event); // roll the badge to the post-rent/collect/steal balance
    await sleep(1400);
    if (!opts.keepPanel) {
      document.getElementById('roll-panel').classList.remove('visible');
      await sleep(600);
    }
    return;
  }

  // Cafe tile: build (unowned, storefront assembles) / free die (your own) / seize
  // (someone else's) / protected (🏡 keeps the owner). The pass-by TOLL is handled mid-hop.
  if (effect.type === 'cafe' && event.cafe) {
    playTileEffect('cafe');
    const tileEl = document.querySelectorAll('.strip-tile')[toIdx];
    const cafeOrigin = tileEl ? (() => { const r = tileEl.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })() : null;
    // 🗝️ override clash ORDER: show "protected" first → the 🏡 card flies out + is SLASHED
    // away → only THEN "took over" + the 🗝️ key card (concurrent with the crumble below). For
    // a plain steal (no shield), just show the message + crumble.
    const cafeKeyOverride = event.cafe.action === 'steal' && event.cafe.stealCard && event.cafe.brokeCard;
    if (cafeKeyOverride) {
      showEffectResult({ type: 'cafe', message: `🏡 ${(event.cafe.owner && event.cafe.owner.displayName) || 'The owner'}'s cafe is protected!` });
      if (typeof animateProtectShatter === 'function') await animateProtectShatter(event.cafe.brokeCard, cafeOrigin);
      if (typeof cafeMessage === 'function') showEffectResult({ type: 'cafe', message: cafeMessage(event.cafe) });
      if (typeof animateCardActivation === 'function') animateCardActivation(event.cafe.stealCard);
    } else {
      if (typeof cafeMessage === 'function') showEffectResult({ type: 'cafe', message: cafeMessage(event.cafe) });
      // Plain key steal (no shield to break) → the key still flies in, no shatter.
      if (event.cafe.action === 'steal' && event.cafe.stealCard && typeof animateCardActivation === 'function') animateCardActivation(event.cafe.stealCard);
    }
    if (typeof animateCafeOnStrip === 'function') await animateCafeOnStrip(event.cafe, tileEl, event.newDice);
    // Built → happy hop. (steal's hop + own's hop fire DURING animateCafeOnStrip —
    // synced to the crumble / free-dice drop.)
    if (event.cafe.action === 'build') animalCheer();
    // 🏡 defended (blocked a plain steal): show it flying out, no break.
    if (event.cafe.action === 'protected' && event.cafe.protectCard && typeof animateProtectActivate === 'function') {
      await animateProtectActivate(event.cafe.protectCard, cafeOrigin);
    }
    if (event.cafe.forcedBy) showToast(`${event.cafe.forcedBy.icon} ${event.cafe.forcedBy.name} — took the cafe anyway!`);
    if (event.cafe.blockedBy) showToast(`${event.cafe.blockedBy.icon} ${event.cafe.owner.displayName}'s ${event.cafe.blockedBy.name} kept the cafe!`);
    bumpWeekly(event);
    await sleep(1200);
    if (!opts.keepPanel) {
      document.getElementById('roll-panel').classList.remove('visible');
      await sleep(600);
    }
    return;
  }

  // Gamble tile: land on "?", then a SECOND die is thrown — win/lose a % of your coins.
  if (effect.type === 'gamble' && event.gamble) {
    playTileEffect('gamble');
    showEffectResult({ type: 'gamble', message: '🎲 Gamble!' });
    await sleep(700);
    // 2nd die: drops in, spins, then the character jumps (SFX) to hit it — like movement.
    await animatePhaseDie(event.gamble.die);
    await sleep(900); // hold the result
    document.getElementById('dice-wrap').classList.add('hidden');
    document.getElementById('strip-rolled').classList.add('hidden');
    // Resolve: green win / red loss / neutral.
    const g = event.gamble;
    const outType = g.amount > 0 ? 'bonus' : g.amount < 0 ? 'tax' : 'gamble';
    playTileEffect(outType);
    // Skip the bottom outcome text when a card will show the amount itself.
    if (!event.cardActivation) showEffectResult({ type: outType, message: g.message });
    triggerCoinParticles({ type: outType, coins: g.amount });
    if (g.amount < 0) animalLoss(g.amount);       // animal winces on a bust
    else if (g.amount > 0) animalCheer();          // …or celebrates a win
    bumpWeekly(event); // slot-roll the badge in sync with the gamble win/bust
    // A coin card adjusted the gamble: activate it (flies from character → left).
    if (event.cardActivation) await animateCardActivation(event.cardActivation, g.amount);
    await sleep(2400);
    if (!opts.keepPanel) {
      document.getElementById('roll-panel').classList.remove('visible');
      await sleep(600);
    }
    return;
  }

  // Jackpot tile: win the whole hidden pot — money bag burst + coin rain.
  if (effect.type === 'jackpot' && event.jackpot) {
    // A gain card boosted the pot: activate it CONCURRENTLY with the coin rain
    // (and suppress the duplicate "JACKPOT! +N" text — the card shows the amount).
    const jpCardP = event.cardActivation ? animateCardActivation(event.cardActivation, event.jackpot.amount) : null;
    await animateJackpot(event.jackpot, displayName, !!event.cardActivation);
    animalCheer(); // huge win
    bumpWeekly(event); // roll the badge up by the whole pot
    if (jpCardP) await jpCardP;
    if (!opts.keepPanel) {
      document.getElementById('roll-panel').classList.remove('visible');
      await sleep(600);
    }
    return;
  }

  // Plain tile (coin / tax / bonus / skip / roll-again / start).
  playTileEffect(effect.type);
  // On a card activation the coin number rides on the card itself (no bottom number);
  // otherwise the effect/number shows at the bottom as usual.
  if (event.cardActivation) {
    const amt = (event.effect && typeof event.effect.coins === 'number') ? event.effect.coins : null;
    animateCardActivation(event.cardActivation, amt);
  } else {
    showEffectResult(effect);
  }
  triggerCoinParticles(effect);
  bumpWeekly(event); // slot-roll the badge in sync with the +/- coin reveal
  // Animal reacts: loss (tax) → hurt/dizzy; a coin gain → happy hop.
  if (typeof effect.coins === 'number' && effect.coins < 0) animalLoss(effect.coins);
  else if (typeof effect.coins === 'number' && effect.coins > 0) animalCheer();
  // A +1 (roll-again) tile returns the die — now the counter ticks back up.
  if (event.extraRoll && typeof event.newDice === 'number') {
    popBadge('strip-dice', `🎲 ${event.newDice} left`);
    animalCheer(); // got a die back
  }
  await sleep(2400);
  if (!opts.keepPanel) {
    document.getElementById('roll-panel').classList.remove('visible');
    await sleep(600);
  }
}

// ── Skip animation: character is shown, then jailed ──────────────────────────
async function animateSkipEvent(event) {
  const { displayName, profileImage, position } = event;

  // ── Setup ──
  document.getElementById('strip-avatar').src = profileImage || '';
  if (typeof setTokenSkin === 'function') setTokenSkin(skinFor(event.twitchId, event.skin), profileImage);
  applyRankGlow(event.twitchId);
  setStripName(displayName, event.twitchId);
  document.getElementById('strip-dice').classList.add('hidden');
  document.getElementById('strip-coins').classList.add('hidden');
  document.getElementById('strip-rolled').classList.add('hidden');
  hideEffectResult();

  // Show the character standing on their current tile (1-tile strip → token on the middle tile)
  const pos = (typeof position === 'number') ? position : 0;
  buildTileStrip(pos, pos);

  // ── Board + character slide up ──
  document.getElementById('roll-panel').classList.add('visible');

  await nextFrame();
  const positions = getStripTilePositions();
  if (!positions.length) return;

  const idx = 0; // the character stands on its own (leftmost) tile
  positionTokenVertically(positions[idx]);
  snapTokenX(positions[idx].centerX);
  revealStripTile(idx);

  // ── Wait for the panel slide-up, then a small beat ──
  await sleep(700);

  // ── Jail bars slam down over the character ──
  dropJailBars(displayName);
  await sleep(300);   // wait for the bars to hit the ground...
  playJailShut();     // ...then clang on impact
  await sleep(2100);  // hold the cage so viewers read it

  // ── Clear + hide ──
  clearJailBars();
  document.getElementById('roll-panel').classList.remove('visible');
  await sleep(600);
}

// ── Jail escape-roll: spin a die in the cage → bars (1–3) or hop out (4–6) ─────
async function animateJailAttempt(event) {
  const { displayName, profileImage, escapeDie, escaped, move, fromTile, toTile, passedStart, newDice } = event;

  // ── Setup ──
  document.getElementById('strip-avatar').src = profileImage || '';
  if (typeof setTokenSkin === 'function') setTokenSkin(skinFor(event.twitchId, event.skin), profileImage);
  applyRankGlow(event.twitchId);
  setStripName(displayName, event.twitchId);
  document.getElementById('strip-dice').classList.add('hidden');
  document.getElementById('strip-coins').classList.add('hidden');
  document.getElementById('strip-rolled').classList.add('hidden');
  hideEffectResult();
  buildTileStrip(fromTile, toTile);

  document.getElementById('roll-panel').classList.add('visible');
  await nextFrame();
  const positions = getStripTilePositions();
  if (!positions.length) return;

  const fromIdx = 0; // the character's own (leftmost) tile
  const toIdx   = escaped ? Math.min(move, positions.length - 1) : 0;
  positionTokenVertically(positions[fromIdx]);
  snapTokenX(positions[fromIdx].centerX);
  revealStripTile(fromIdx);

  await sleep(650); // panel slide-up

  // ── Spin the escape die above the character ──
  spawnDice();
  await sleep(380);
  startDiceSpin();
  await sleep(1300);
  playDieHit();
  landDice(escapeDie);
  await sleep(280);
  popBadge('strip-rolled', `🎲 Rolled ${escapeDie}`);
  await sleep(1100); // read the die

  document.getElementById('dice-wrap').classList.add('hidden');

  if (!escaped) {
    // 1–3 → stay: jail bars slam down (one turn lost, freed next turn)
    dropJailBars(displayName);
    await sleep(300);
    playJailShut();
    await sleep(2000);
    clearJailBars();
  } else {
    // 4–5 → move 2; 6 → jailbreak, move 6 (sparkle + bigger sound).
    if (escapeDie === 6) { playLapComplete(); sparkleBurstAt(document.getElementById('strip-token')); }
    else { playBonus(); }
    // Jailbreak flavour, then hop to the landed tile and resolve its effect through the
    // SAME pipeline as a normal roll — so coins/booster/duel/house/gamble/jackpot fire.
    showToast(escapeDie === 6 ? `🔓 ${displayName} broke out — moved 6!` : `🔓 ${displayName} escaped — moved 2!`);
    if (typeof newDice === 'number') popBadge('strip-dice', `🎲 ${newDice} left`);
    showWeeklyCoins(event);
    const effect = event.effect || { type: 'bonus', message: '🔓 Escaped!' };
    // Clear a house "for sale" plot the instant the build tile is revealed (matches the roll).
    const onHopReveal = (current) => {
      if (current === toIdx && effect.type === 'house' && event.house && event.house.action === 'build') {
        const landingTile = document.querySelectorAll('.strip-tile')[toIdx];
        landingTile?.parentElement?.querySelector('.tile-plot')?.remove();
      }
    };
    await new Promise(resolve => {
      hopTokenAcrossStrip(positions, fromIdx, toIdx, null, async () => {
        await playLandingEffect(event, displayName, profileImage, effect, toIdx, passedStart);
        resolve();
      }, onHopReveal);
    });
    return; // playLandingEffect already hid the roll panel
  }

  document.getElementById('roll-panel').classList.remove('visible');
  await sleep(600);
}

// Transient sparkle burst centered on a screen element (reuses cards.js spawnSparkles).
function sparkleBurstAt(el, color = '#ffe08a', n = 20) {
  if (!el || typeof spawnSparkles !== 'function') return;
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed; width:0; height:0; z-index:50; pointer-events:none;';
  const r = el.getBoundingClientRect();
  host.style.left = (r.left + r.width / 2) + 'px';
  host.style.top  = (r.top + r.height / 2) + 'px';
  document.body.appendChild(host);
  spawnSparkles(host, n, color, 170);
  setTimeout(() => host.remove(), 1300);
}

connect();
