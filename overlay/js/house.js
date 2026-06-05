// ── House Rent tiles ──────────────────────────────────────────────────────────
// Four board tiles can hold a player-owned house. Everything plays inline on the
// roll strip (no separate screen): the character hops to the tile and the house is
// built / paid / stolen right BEHIND that tile, where it then stays. Ownership is
// shown as a small avatar+name "deed" badge ON the tile (the property). The first
// visitor BUILDS it (blocks drop in + assemble); the owner COLLECTS rent; a different
// visitor either pays RENT (1–5) or STEALS the house (a 6 — the old one crumbles, a
// new one rebuilds for the thief).

// tileId → { displayName, profileImage } | null.  Kept in sync from `state` + roll events.
const HOUSES = {};
const HOUSE_MINI = 0.66; // strip house scale — must match `.house.mini { transform: scale() }`

const _hsleep = (ms) => new Promise((r) => setTimeout(r, ms));

function _hesc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
function _himg(owner) {
  return (owner && owner.profileImage) || 'assets/avatar-fallback.svg';
}

// ── House component ───────────────────────────────────────────────────────────
// Just the building (roof/windows/door/chimney) — ownership is a separate badge on
// the tile. Self-contained, scaled via transform on `.house.mini`. Returns the root
// plus handles to each part so the build/crumble animations can move them.
function buildHouseEl(opts = {}) {
  const root = document.createElement('div');
  root.className = 'house' + (opts.mini ? ' mini' : '');

  const chimney = document.createElement('div');
  chimney.className = 'house-chimney';

  const roof = document.createElement('div');
  roof.className = 'house-roof';

  const body = document.createElement('div');
  body.className = 'house-body';
  const win1 = document.createElement('div'); win1.className = 'house-window';
  const win2 = document.createElement('div'); win2.className = 'house-window';
  const door = document.createElement('div'); door.className = 'house-door';
  body.append(win1, door, win2);

  root.append(chimney, roof, body);
  return { root, chimney, roof, body, door, windows: [win1, win2] };
}

// The ownership "deed" badge that sits ON the tile (small avatar + name).
function _ownerBadgeEl(owner) {
  const el = document.createElement('div');
  el.className = 'tile-owner';
  el.innerHTML =
    `<img class="tile-owner-avatar" src="${_himg(owner)}" onerror="this.src='assets/avatar-fallback.svg'" />` +
    `<span class="tile-owner-name">${_hesc(owner ? owner.displayName : '')}</span>`;
  return el;
}

// The unowned "for sale" plot sign that sits ON the tile (in front, like the deed).
function _plotEl() {
  const el = document.createElement('div');
  el.className = 'tile-plot';
  el.innerHTML = '<div class="plot-sign">🪧</div>';
  return el;
}

// ── Strip rendering (house behind the tile + owner deed / for-sale sign on it) ──
// Called from board.js once a tile's wrapper exists. `wrap` is the per-tile <div>
// holding the shadow + tile. The house goes BEHIND the tile (first child); the deed
// badge / for-sale sign go IN FRONT of it (appended last) so the tile highlight never
// covers them.
function renderStripHouse(wrap, tileEl, tileId) {
  const owner = HOUSES[tileId] || null;
  tileEl.classList.add('has-house');
  if (owner) {
    const hw = document.createElement('div');
    hw.className = 'strip-house-wrap';
    hw.appendChild(buildHouseEl({ mini: true }).root);
    wrap.insertBefore(hw, wrap.firstChild); // house behind the tile
    wrap.appendChild(_ownerBadgeEl(owner)); // deed badge in front of the tile
  } else {
    wrap.appendChild(_plotEl());            // for-sale sign in front of the tile
  }
}

// Replace whatever house/plot/badge sits on a tile with a fresh (hidden) house.
function _placeStripHouse(tileEl) {
  const wrap = tileEl.parentElement;
  wrap.querySelector('.strip-house-wrap')?.remove();
  wrap.querySelector('.tile-owner')?.remove();
  wrap.querySelector('.tile-plot')?.remove();
  const hw = document.createElement('div');
  hw.className = 'strip-house-wrap';
  const parts = buildHouseEl({ mini: true });
  hw.appendChild(parts.root);
  wrap.insertBefore(hw, wrap.firstChild);
  return parts;
}

function houseMessage(h) {
  switch (h && h.action) {
    case 'build':   return `🏠 ${(h.owner && h.owner.displayName) || ''} built a house!`;
    case 'collect': return (h.dice > 1) ? `🏠 Your house — Dice ×${h.dice}!` : `🏠 Your house — free die!`;
    case 'rent':    return h.amount > 0 ? `💸 Paid 💰${h.amount} rent to ${h.owner.displayName}!` : `🏠 No coins for rent!`;
    case 'steal':   return `🏠 ${h.owner.displayName} stole the house!`;
  }
  return '🏠 House!';
}

// ── Sounds (reuse the shared Web Audio context from sounds.js — NO dice sounds) ─
function playHouseThud() {
  const ctx = getCtx(); const m = masterGain(ctx); const t = ctx.currentTime;
  const o = ctx.createOscillator(); const g = ctx.createGain();
  o.type = 'triangle';
  o.frequency.setValueAtTime(150, t);
  o.frequency.exponentialRampToValueAtTime(48, t + 0.16);
  g.gain.setValueAtTime(0.2, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
  o.connect(g); g.connect(m); o.start(t); o.stop(t + 0.22);
  const k = ctx.createOscillator(); const kg = ctx.createGain();
  k.type = 'square'; k.frequency.setValueAtTime(420, t);
  kg.gain.setValueAtTime(0.05, t); kg.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
  k.connect(kg); kg.connect(m); k.start(t); k.stop(t + 0.06);
}

function playHouseChime() {
  const ctx = getCtx(); const m = masterGain(ctx);
  [659, 880, 1175].forEach((f, i) => {
    const t = ctx.currentTime + i * 0.08;
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = 'sine'; o.frequency.setValueAtTime(f, t);
    g.gain.setValueAtTime(0.12, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
    o.connect(g); g.connect(m); o.start(t); o.stop(t + 0.27);
  });
}

function playHouseCrumble() {
  const ctx = getCtx(); const m = masterGain(ctx); const t = ctx.currentTime;
  const o = ctx.createOscillator(); const g = ctx.createGain();
  o.type = 'sawtooth';
  o.frequency.setValueAtTime(220, t);
  o.frequency.exponentialRampToValueAtTime(40, t + 0.6);
  g.gain.setValueAtTime(0.16, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.65);
  o.connect(g); g.connect(m); o.start(t); o.stop(t + 0.66);
  const len = Math.floor(ctx.sampleRate * 0.5);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = ctx.createBufferSource(); src.buffer = buf;
  const ng = ctx.createGain(); ng.gain.setValueAtTime(0.16, t); ng.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
  src.connect(ng); ng.connect(m); src.start(t);
}

// ── Transient FX hosts pinned to a screen point (dust / coins / sparkles) ──────
function _fxHost(x, y, z = 55) {
  const h = document.createElement('div');
  h.style.cssText = `position:fixed; left:${x}px; top:${y}px; width:0; height:0; z-index:${z}; pointer-events:none;`;
  document.body.appendChild(h);
  return h;
}
function _tileTop(tileEl) {
  const r = tileEl.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height * 0.2 };
}
function _puff(x, y, n = 8) {
  const host = _fxHost(x, y);
  for (let i = 0; i < n; i++) {
    const p = document.createElement('div');
    p.className = 'house-dust';
    const ang = Math.PI + (Math.random() - 0.5) * Math.PI;
    const dist = 24 + Math.random() * 50;
    p.style.left = '0'; p.style.top = '0';
    p.style.setProperty('--dx', Math.cos(ang) * dist + 'px');
    p.style.setProperty('--dy', (-Math.abs(Math.sin(ang)) * dist * 0.8) + 'px');
    p.style.setProperty('--sz', (5 + Math.random() * 9) + 'px');
    host.appendChild(p);
  }
  setTimeout(() => host.remove(), 950);
}
function _coinsAt(x, y, n = 12) {
  const host = _fxHost(x, y);
  for (let i = 0; i < n; i++) {
    const c = document.createElement('div');
    c.className = 'house-coin'; c.textContent = '🪙';
    c.style.left = '0'; c.style.top = '0';
    c.style.setProperty('--dx', ((Math.random() - 0.5) * 160) + 'px');
    c.style.setProperty('--dy', (-90 - Math.random() * 120) + 'px');
    c.style.animationDelay = (Math.random() * 0.3) + 's';
    host.appendChild(c);
  }
  setTimeout(() => host.remove(), 1500);
}
function _sparkleAt(x, y, color = '#ffd24a', n = 16) {
  const host = _fxHost(x, y, 58);
  if (typeof spawnSparkles === 'function') spawnSparkles(host, n, color, 150);
  setTimeout(() => host.remove(), 1300);
}
// Coins RAIN DOWN onto the character (a clear "you got paid" feel, vs coins flying off).
function _coinShowerOnChar(n = 16) {
  const token = document.getElementById('strip-token');
  if (!token) return;
  const r = token.getBoundingClientRect();
  const host = _fxHost(r.left + r.width / 2, r.top + r.height * 0.4, 58); // anchor on the avatar
  for (let i = 0; i < n; i++) {
    const c = document.createElement('div');
    c.className = 'house-coin-rain';
    c.textContent = Math.random() < 0.85 ? '🪙' : '💰';
    c.style.left = '0'; c.style.top = '0';
    c.style.setProperty('--dx', ((Math.random() - 0.5) * 130) + 'px');
    c.style.setProperty('--from', (-(150 + Math.random() * 100)) + 'px'); // start above
    c.style.setProperty('--to', (30 + Math.random() * 55) + 'px');        // fall onto the character
    c.style.setProperty('--rot', (((Math.random() * 2) - 1) * 220) + 'deg');
    c.style.fontSize = (22 + Math.random() * 12) + 'px';
    c.style.animationDuration = (0.8 + Math.random() * 0.5) + 's';
    c.style.animationDelay = (Math.random() * 0.55) + 's';
    host.appendChild(c);
  }
  setTimeout(() => host.remove(), 1900);
}

// ── Part movers ────────────────────────────────────────────────────────────────
// `base` is a transform prefix kept on every keyframe (e.g. translateX(-50%) for the
// centered owner block) so the drop never clobbers an element's own centering. The
// final keyframe equals each part's resting transform, so fill:forwards holds it
// correctly (parts are rebuilt fresh each time, so no stale-animation carryover).
function _dropPart(elem, fromY, dur = 420, base = '') {
  if (!elem) return Promise.resolve();
  const b = base ? base + ' ' : '';
  const anim = elem.animate([
    { transform: `${b}translateY(${fromY}px) scale(0.9)`, opacity: 0, offset: 0 },
    { transform: `${b}translateY(0) scale(1.04)`, opacity: 1, offset: 0.7 },
    { transform: `${b}translateY(0) scale(0.98)`, opacity: 1, offset: 0.85 },
    { transform: `${b}translateY(0) scale(1)`, opacity: 1, offset: 1 },
  ], { duration: dur, easing: 'cubic-bezier(.3,.9,.3,1)', fill: 'forwards' });
  return anim.finished.catch(() => {});
}
function _pop(el) {
  el.animate([{ transform: 'scale(0)' }, { transform: 'scale(1.15)' }, { transform: 'scale(1)' }],
    { duration: 260, easing: 'cubic-bezier(.3,1.4,.5,1)' });
}

// Assemble a house behind the tile (blocks fall in + thud), then plant the owner
// "deed" badge ON the tile as the final beat — so the badge never flashes in before
// the house is built. Resolves when done.
async function _buildOnStrip(tileEl, owner) {
  const c = _tileTop(tileEl);
  const parts = _placeStripHouse(tileEl);
  [parts.body, parts.roof, parts.chimney, parts.door, ...parts.windows].forEach((p) => { p.style.opacity = '0'; });

  playHouseThud(); _puff(c.x, c.y, 9);
  await _dropPart(parts.body, -220, 440);
  parts.windows.forEach((w) => { w.style.opacity = '1'; _pop(w); });
  parts.door.style.opacity = '1';
  parts.door.animate([
    { transform: 'translateX(-50%) scaleY(0)', transformOrigin: 'bottom' },
    { transform: 'translateX(-50%) scaleY(1)', transformOrigin: 'bottom' },
  ], { duration: 280, easing: 'cubic-bezier(.3,1.3,.5,1)' });
  playHouseThud();
  await _hsleep(220);
  playHouseThud(); _puff(c.x, c.y - 20, 10);
  await _dropPart(parts.roof, -200, 400);
  parts.chimney.style.opacity = '1';
  await _dropPart(parts.chimney, -120, 300);
  // Final beat: the owner deed badge pops onto the tile.
  playHouseChime();
  const badge = _ownerBadgeEl(owner);
  tileEl.parentElement.appendChild(badge);
  badge.animate([
    { opacity: 0, transform: 'translateX(-50%) translateY(-22px) scale(0.4)' },
    { opacity: 1, transform: 'translateX(-50%) translateY(0) scale(1.12)', offset: 0.7 },
    { opacity: 1, transform: 'translateX(-50%) translateY(0) scale(1)' },
  ], { duration: 380, easing: 'cubic-bezier(.3,1.4,.5,1)', fill: 'forwards' });
  _sparkleAt(c.x, c.y, '#ffe08a', 16);
  if (typeof playLapComplete === 'function') playLapComplete();
  await _hsleep(380);
}

// Crumble the existing house behind the tile (parts fly apart + fall) + its deed badge.
async function _crumbleOnStrip(tileEl) {
  const c = _tileTop(tileEl);
  const houseEl = tileEl.parentElement?.querySelector('.strip-house-wrap .house');
  if (!houseEl) return;
  playHouseCrumble(); _puff(c.x, c.y, 16);
  const badge = tileEl.parentElement?.querySelector('.tile-owner');
  if (badge) badge.animate([
    { opacity: 1, transform: 'translateX(-50%) translateY(0)' },
    { opacity: 0, transform: 'translateX(-50%) translateY(24px)' },
  ], { duration: 450, easing: 'ease-in', fill: 'forwards' });
  houseEl.querySelectorAll('.house-chimney, .house-roof, .house-body').forEach((p) => {
    const dir = Math.random() < 0.5 ? -1 : 1;
    p.animate([
      { transform: 'translate(0,0) rotate(0)', opacity: 1 },
      { transform: `translate(${dir * (90 + Math.random() * 160)}px, ${130 + Math.random() * 160}px) rotate(${dir * (40 + Math.random() * 70)}deg)`, opacity: 0 },
    ], { duration: 650, easing: 'cubic-bezier(.4,0,.8,.4)', fill: 'forwards' });
  });
  await _hsleep(650);
  tileEl.parentElement.querySelector('.strip-house-wrap')?.remove();
}

// The visitor's house die: spawn it above the character and roll to `die`, then show
// "Rolled N". Kept SILENT (no dice SFX), matching the rest of the House animation.
async function _rollHouseDie(die) {
  // Same sequence as the movement die: drop in → spin → the character waits, then jumps
  // (jump SFX + animal jump clip) to hit it. Shared helper lives in main.js.
  if (typeof animatePhaseDie === 'function') {
    await animatePhaseDie(die);
    await _hsleep(700); // hold the result
    document.getElementById('dice-wrap')?.classList.add('hidden');
    document.getElementById('strip-rolled')?.classList.add('hidden');
    return;
  }
  // Fallback if the helper isn't present.
  if (typeof spawnDice !== 'function' || typeof startDiceSpin !== 'function' || typeof landDice !== 'function') return;
  document.getElementById('strip-rolled')?.classList.add('hidden');
  spawnDice();
  await _hsleep(360);
  startDiceSpin();
  await _hsleep(1150);
  landDice(die);
  await _hsleep(280);
  if (typeof popBadge === 'function') popBadge('strip-rolled', `🎲 Rolled ${die}`);
  await _hsleep(950);
  document.getElementById('dice-wrap')?.classList.add('hidden');
  document.getElementById('strip-rolled')?.classList.add('hidden');
}

// ── Dispatch a house event — all inline behind the landed tile ─────────────────
// build/collect resolve immediately (no roll). rent/steal are a VISITOR landing on
// someone else's house: a die is rolled first (1–5 → pay rent, 6 → steal), and the
// outcome is only revealed after it lands.
async function animateHouseOnStrip(house, tileEl, displayName, suppressText, onPay, newDice) {
  if (!house || !tileEl) return;
  const c = _tileTop(tileEl);
  switch (house.action) {
    case 'build':
      HOUSES[house.tileId] = house.owner;
      await _buildOnStrip(tileEl, house.owner);
      break;
    case 'collect': {
      // Owner landing on their own house gets a FREE DIE (not coins) — same drop as Die +1.
      const houseEl = tileEl.parentElement?.querySelector('.strip-house-wrap .house');
      if (houseEl) houseEl.animate(
        [{ transform: `scale(${HOUSE_MINI}) translateY(0)` }, { transform: `scale(${HOUSE_MINI}) translateY(-26px)` }, { transform: `scale(${HOUSE_MINI}) translateY(0)` }],
        { duration: 440, easing: 'cubic-bezier(.3,1.4,.5,1)' });
      _sparkleAt(c.x, c.y, '#ffe08a', 14);
      if (typeof grantPropertyDie === 'function') grantPropertyDie(house.dice || 1, newDice);
      await _hsleep(1300);
      break;
    }
    case 'rent': {
      // Visitor rolls the house die (1–5) → pays rent. Reveal only after it lands.
      await _rollHouseDie(typeof house.die === 'number' ? house.die : 3);
      // Skip the "Paid 💰X rent" text when a card activation will show the amount itself.
      if (!suppressText && typeof showEffectResult === 'function') showEffectResult({ type: 'tax', message: houseMessage(house) });
      // Only play the losing-money SFX + coin animation when coins actually leave (a
      // blocked rent loses nothing → no minus SFX, no coins flying).
      if (house.amount > 0) {
        if (typeof playTax === 'function') playTax();
        _coinsAt(c.x, c.y, 12);
        if (typeof animalLoss === 'function') animalLoss(house.amount); // wince WITH the coin loss
      }
      // The card activates RIGHT as the coins leave (concurrent), not after the hold.
      if (typeof onPay === 'function') onPay();
      await _hsleep(1500);
      break;
    }
    case 'steal': {
      // Visitor rolls a 6 → seizes the house. A card-forced steal (🗝️) skips the die.
      if (!house.forcedBy) await _rollHouseDie(typeof house.die === 'number' ? house.die : 6);
      if (typeof showEffectResult === 'function') showEffectResult({ type: 'house', message: houseMessage(house) });
      if (typeof animalCheer === 'function') animalCheer(); // celebrate AS the old house crumbles
      await _crumbleOnStrip(tileEl);
      HOUSES[house.tileId] = house.owner;
      await _buildOnStrip(tileEl, house.owner);
      _sparkleAt(c.x, c.y, '#ff8f8f', 18);
      break;
    }
  }
}
