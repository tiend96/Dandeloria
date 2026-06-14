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
// A house is composed of BLOCKS (each = a gable roof on a walls box with floors of windows).
// Tiers change the SHAPE, not just the height — cottage → wide cottage → two-storey → two-storey
// + a lower side WING → grand two-storey + wing + a front PORCH. Each block's roof colour + wall
// material come from the per-tier `.house.lvl-N` CSS. Self-contained, scaled via `.house.mini`.
// Returns the root + arrays of bodies/roofs/windows/chimneys (+ the door) so the build/crumble
// animations drop & fly every piece. Ownership is a separate deed badge on the tile.
const HOUSE_MAX_LEVEL = 5; // matches PROPERTY_MAX_LEVEL

// One building block: a gable roof on a walls box with `floors` rows of windows (the ground
// floor optionally holds the door, with the centre window left out for it).
function _houseBlock(spec) {
  const { width, floors, door: hasDoor, cls } = spec;
  const block = document.createElement('div');
  block.className = 'house-block' + (cls ? ' ' + cls : '');

  const roof = document.createElement('div');
  roof.className = 'house-roof';
  roof.style.setProperty('--rw', (width + 34) + 'px'); // roof overhangs the walls

  const body = document.createElement('div');
  body.className = 'house-body';
  body.style.width = width + 'px';
  body.style.height = (floors * 60 + 26) + 'px';

  const windows = [];
  const cols = width >= 172 ? 3 : 2;
  for (let f = 0; f < floors; f++) {
    const top = 16 + f * 58;
    for (let i = 0; i < cols; i++) {
      const isGround = f === floors - 1;
      const isCentre = (cols % 2 === 1) && i === (cols - 1) / 2;
      if (hasDoor && isGround && isCentre) continue; // leave room for the door
      const w = document.createElement('div'); w.className = 'house-window';
      w.style.top = top + 'px';
      w.style.left = (((i + 0.5) / cols) * width - 19) + 'px';
      body.append(w); windows.push(w);
    }
  }
  let door = null;
  if (hasDoor) { door = document.createElement('div'); door.className = 'house-door'; body.append(door); }

  block.append(roof, body);
  return { block, roof, body, windows, door };
}

function buildHouseEl(opts = {}) {
  const level = Math.max(1, Math.min(HOUSE_MAX_LEVEL, opts.level || 1));
  const root = document.createElement('div');
  root.className = 'house lvl-' + level + (opts.mini ? ' mini' : '');

  // Per-tier composition (wing first → sits to the LEFT of the main block).
  const comp =
    level === 1 ? [{ width: 150, floors: 1, door: true, main: true }] :
    level === 2 ? [{ width: 214, floors: 1, door: true, main: true }] :
    level === 3 ? [{ width: 178, floors: 2, door: true, main: true }] :
    level === 4 ? [{ width: 96, floors: 1, cls: 'wing' }, { width: 168, floors: 2, door: true, main: true }] :
                  [{ width: 104, floors: 1, cls: 'wing' }, { width: 178, floors: 2, door: true, main: true, porch: true }];

  const bodies = [], roofs = [], windows = [], chimneys = [], blocks = [];
  let door = null, mainBlock = null;
  for (const spec of comp) {
    const made = _houseBlock(spec);
    if (spec.main) made.block.classList.add('main');
    blocks.push(made.block); bodies.push(made.body); roofs.push(made.roof); windows.push(...made.windows);
    if (made.door) door = made.door;
    if (spec.main) mainBlock = made;
    if (spec.porch) { const porch = document.createElement('div'); porch.className = 'house-porch'; made.body.append(porch); }
  }

  // Chimney(s) on the main block (a second one for the Grand Hotel).
  const chim = document.createElement('div'); chim.className = 'house-chimney';
  mainBlock.block.append(chim); chimneys.push(chim);
  if (level >= 5) { const c2 = document.createElement('div'); c2.className = 'house-chimney chim2'; mainBlock.block.append(c2); chimneys.push(c2); }

  root.append(...blocks);
  return { root, bodies, roofs, windows, chimneys, door, blocks };
}

// The ownership "deed" badge that sits ON the tile (small avatar + name + a level pill).
function _ownerBadgeEl(owner) {
  const el = document.createElement('div');
  el.className = 'tile-owner';
  const lvl = (owner && owner.level > 1) ? `<span class="tile-owner-lvl">Lv.${owner.level}</span>` : '';
  el.innerHTML =
    `<img class="tile-owner-avatar" src="${_himg(owner)}" onerror="this.src='assets/avatar-fallback.svg'" />` +
    `<span class="tile-owner-name">${_hesc(owner ? owner.displayName : '')}</span>` + lvl;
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
    hw.appendChild(buildHouseEl({ mini: true, level: owner.level }).root); // building at its level
    wrap.insertBefore(hw, wrap.firstChild); // house behind the tile
    wrap.appendChild(_ownerBadgeEl(owner)); // deed badge in front of the tile
  } else {
    wrap.appendChild(_plotEl());            // for-sale sign in front of the tile
  }
}

// Replace whatever house/plot/badge sits on a tile with a fresh (hidden) house at `level`.
function _placeStripHouse(tileEl, level) {
  const wrap = tileEl.parentElement;
  wrap.querySelector('.strip-house-wrap')?.remove();
  wrap.querySelector('.tile-owner')?.remove();
  wrap.querySelector('.tile-plot')?.remove();
  const hw = document.createElement('div');
  hw.className = 'strip-house-wrap';
  const parts = buildHouseEl({ mini: true, level });
  hw.appendChild(parts.root);
  wrap.insertBefore(hw, wrap.firstChild);
  return parts;
}

function houseMessage(h) {
  switch (h && h.action) {
    case 'build':   return `🏠 ${(h.owner && h.owner.displayName) || ''} built a ${h.levelName || 'house'}!`;
    case 'collect': return (h.dice > 1) ? `🏠 Your ${h.levelName || 'house'} — Dice ×${h.dice}!` : `🏠 Your house — free die!`;
    case 'rent':    return h.amount > 0 ? `💸 Paid 💰${h.amount} rent to ${h.owner.displayName}!` : `🏠 No coins for rent!`;
    case 'steal':   return `🏠 ${h.owner.displayName} took the ${h.levelName || 'house'}!`;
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

// A bright ASCENDING "upgrade" flourish (NOT the demolish sound) — a rising arpeggio capped
// with a sparkle shimmer. Played when a property levels up.
function playPropUpgrade() {
  const ctx = getCtx(); const m = masterGain(ctx);
  const notes = [523, 659, 784, 1047, 1319]; // C5 E5 G5 C6 E6 — major, rising
  notes.forEach((f, i) => {
    const t = ctx.currentTime + i * 0.085;
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = 'triangle'; o.frequency.setValueAtTime(f, t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.16, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.34);
    o.connect(g); g.connect(m); o.start(t); o.stop(t + 0.36);
  });
  const base = ctx.currentTime + notes.length * 0.085;
  for (let i = 0; i < 4; i++) { // shimmer tail
    const t = base + i * 0.05;
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = 'sine'; o.frequency.setValueAtTime(1568 + i * 280, t);
    g.gain.setValueAtTime(0.07, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    o.connect(g); g.connect(m); o.start(t); o.stop(t + 0.24);
  }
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
// A billowing construction smoke cloud — bigger, slower, lingering grey puffs that rise and
// envelop the property during an upgrade (covers the swap to the bigger building).
function _propSmoke(x, y, n = 16) {
  const host = _fxHost(x, y, 57);
  for (let i = 0; i < n; i++) {
    const p = document.createElement('div');
    p.className = 'prop-smoke';
    const ang = Math.random() * Math.PI * 2;
    const spread = 8 + Math.random() * 56;
    p.style.setProperty('--dx', (Math.cos(ang) * spread) + 'px');
    p.style.setProperty('--dy', (-26 - Math.random() * 120) + 'px'); // billow upward
    p.style.setProperty('--sz', (34 + Math.random() * 48) + 'px');
    p.style.animationDelay = (Math.random() * 0.3) + 's';
    host.appendChild(p);
  }
  setTimeout(() => host.remove(), 2400);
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

// A floating "⬆️ UPGRADING → Lv.N Name" banner that rises off the property during the upgrade.
// z 125 → IN FRONT of the building, the character token (z10) and the stat badges (z110).
function _levelUpLabel(x, y, level, name, emoji) {
  const host = _fxHost(x, y - 52, 125);
  const el = document.createElement('div');
  el.className = 'prop-levelup';
  el.innerHTML = `<span class="pl-up">⬆️ UPGRADING…</span><span class="pl-tier">${emoji} Lv.${level} · ${_hesc(name || '')}</span>`;
  host.appendChild(el);
  el.animate([
    { opacity: 0, transform: 'translate(-50%, 14px) scale(0.7)' },
    { opacity: 1, transform: 'translate(-50%, -4px) scale(1.05)', offset: 0.16 },
    { opacity: 1, transform: 'translate(-50%, -18px) scale(1)',   offset: 0.84 },
    { opacity: 0, transform: 'translate(-50%, -40px) scale(1)' },
  ], { duration: 2600, easing: 'ease-out', fill: 'forwards' });
  setTimeout(() => host.remove(), 2650);
}

// Assemble a house behind the tile (blocks fall in + thud), then plant the owner "deed" badge
// ON the tile as the final beat — so the badge never flashes in before the house is built.
// `level` picks the tier (more floors → more windows drop in). Resolves when done.
async function _buildOnStrip(tileEl, owner, level) {
  const c = _tileTop(tileEl);
  const parts = _placeStripHouse(tileEl, level || (owner && owner.level) || 1);
  const porch = parts.root.querySelector('.house-porch');
  [...parts.bodies, ...parts.roofs, ...parts.chimneys, parts.door, porch, ...parts.windows]
    .filter(Boolean).forEach((p) => { p.style.opacity = '0'; });

  playHouseThud(); _puff(c.x, c.y, 9);
  // Each block's WALLS drop in (main + any wing), lightly staggered.
  for (let i = 0; i < parts.bodies.length; i++) {
    await _dropPart(parts.bodies[i], -220, 420);
    if (i < parts.bodies.length - 1) { playHouseThud(); await _hsleep(90); }
  }
  parts.windows.forEach((w) => { w.style.opacity = '1'; _pop(w); });
  if (parts.door) {
    parts.door.style.opacity = '1';
    parts.door.animate([
      { transform: 'translateX(-50%) scaleY(0)', transformOrigin: 'bottom' },
      { transform: 'translateX(-50%) scaleY(1)', transformOrigin: 'bottom' },
    ], { duration: 280, easing: 'cubic-bezier(.3,1.3,.5,1)' });
  }
  if (porch) { porch.style.opacity = '1'; _pop(porch); }
  playHouseThud();
  await _hsleep(220);
  playHouseThud(); _puff(c.x, c.y - 20, 10);
  // Each block's ROOF drops on, then the chimney(s).
  for (const r of parts.roofs) await _dropPart(r, -200, 380);
  for (const ch of parts.chimneys) { ch.style.opacity = '1'; await _dropPart(ch, -120, 280); }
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

// LEVEL-UP = the property is built-upon, not demolished: a construction SMOKE CLOUD billows up
// and envelops it, the old building fades away under the smoke, and as the smoke clears the
// BIGGER tier assembles with the same falling-blocks build animation. An "⬆️ UPGRADING" banner
// floats over it and an upbeat upgrade chime plays (NO demolish SFX). Shared by house + cafe
// (opts.cafe). If nothing is on the tile (fresh overlay/test), it places the previous tier first.
async function _levelUpProperty(tileEl, owner, newLevel, levelName, opts = {}) {
  const c = _tileTop(tileEl);
  const sel = opts.cafe ? '.strip-cafe-wrap .cafe' : '.strip-house-wrap .house';
  if (!tileEl.parentElement?.querySelector(sel)) {
    if (opts.cafe) _placeStripCafe(tileEl, Math.max(1, newLevel - 1));
    else _placeStripHouse(tileEl, Math.max(1, newLevel - 1));
    if (!tileEl.parentElement.querySelector('.tile-owner') && owner) {
      const badge = opts.cafe && typeof _cafeBadge === 'function' ? _cafeBadge(owner) : _ownerBadgeEl(owner);
      if (badge) tileEl.parentElement.appendChild(badge);
    }
  }
  if (owner) owner.level = newLevel;                                  // rebuilt deed shows the new pill
  playPropUpgrade();                                                  // upbeat chime, not the crumble SFX
  _levelUpLabel(c.x, c.y, newLevel, levelName, opts.emoji || '🏠');   // "⬆️ UPGRADING → Lv.N"
  _propSmoke(c.x, c.y - 30);                                          // construction smoke envelops it
  // Fade the old building out UNDER the smoke (its deed badge too), then rebuild bigger as the
  // smoke clears — the normal falling-blocks build, no violent crumble.
  const oldEl = tileEl.parentElement?.querySelector(sel);
  if (oldEl) oldEl.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 380, easing: 'ease-in', fill: 'forwards' });
  const oldBadge = tileEl.parentElement?.querySelector('.tile-owner');
  if (oldBadge) oldBadge.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 380, easing: 'ease-in', fill: 'forwards' });
  await _hsleep(440);
  if (opts.cafe) await _buildCafeOnStrip(tileEl, owner, newLevel);
  else           await _buildOnStrip(tileEl, owner, newLevel);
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
  const lvl = house.level || 1;
  // Level shown BEFORE this event (a use bumps it by one → morph from prev to lvl).
  const prevLvl = house.leveledUp ? Math.max(1, lvl - 1) : lvl;
  // Make sure the owner's building is on the tile for collect/rent (fresh overlay / test).
  function ensureBuilding(owner) {
    if (tileEl.parentElement?.querySelector('.strip-house-wrap .house')) return;
    HOUSES[house.tileId] = Object.assign({ level: prevLvl }, owner);
    _placeStripHouse(tileEl, prevLvl);
    if (!tileEl.parentElement.querySelector('.tile-owner') && owner) tileEl.parentElement.appendChild(_ownerBadgeEl(HOUSES[house.tileId]));
  }
  switch (house.action) {
    case 'build':
      HOUSES[house.tileId] = Object.assign({ level: lvl }, house.owner);
      await _buildOnStrip(tileEl, HOUSES[house.tileId], lvl);
      break;
    case 'collect': {
      ensureBuilding(house.owner);
      // Owner landing on their own house gets a FREE DIE (not coins) — same drop as Die +1.
      const houseEl = tileEl.parentElement?.querySelector('.strip-house-wrap .house');
      if (houseEl) houseEl.animate(
        [{ transform: `scale(${HOUSE_MINI}) translateY(0)` }, { transform: `scale(${HOUSE_MINI}) translateY(-26px)` }, { transform: `scale(${HOUSE_MINI}) translateY(0)` }],
        { duration: 440, easing: 'cubic-bezier(.3,1.4,.5,1)' });
      _sparkleAt(c.x, c.y, '#ffe08a', 14);
      if (typeof grantPropertyDie === 'function') grantPropertyDie(house.dice || 1, newDice);
      await _hsleep(1300);
      if (house.leveledUp) await _levelUpProperty(tileEl, HOUSES[house.tileId], lvl, house.levelName, { emoji: '🏠' });
      if (HOUSES[house.tileId]) HOUSES[house.tileId].level = lvl;
      break;
    }
    case 'rent': {
      ensureBuilding(house.owner);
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
      // The rent grew the OWNER's house → upgrade it now.
      if (house.leveledUp) await _levelUpProperty(tileEl, HOUSES[house.tileId], lvl, house.levelName, { emoji: '🏠' });
      if (HOUSES[house.tileId]) HOUSES[house.tileId].level = lvl;
      break;
    }
    case 'steal': {
      // Visitor rolls a 6 → seizes the house. A card-forced steal (🗝️) skips the die.
      if (!house.forcedBy) await _rollHouseDie(typeof house.die === 'number' ? house.die : 6);
      if (typeof showEffectResult === 'function') showEffectResult({ type: 'house', message: houseMessage(house) });
      if (typeof animalCheer === 'function') animalCheer(); // celebrate AS the old house crumbles
      await _crumbleOnStrip(tileEl);
      // Thief INHERITS the level (the building rebuilds at its current tier).
      HOUSES[house.tileId] = Object.assign({ level: lvl }, house.owner);
      await _buildOnStrip(tileEl, HOUSES[house.tileId], lvl);
      _sparkleAt(c.x, c.y, '#ff8f8f', 18);
      break;
    }
  }
}
