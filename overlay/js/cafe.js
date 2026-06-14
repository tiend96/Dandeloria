// ── Cafe tiles ─────────────────────────────────────────────────────────────────
// One board tile is a Cafe. It plays inline on the roll strip like the house: landing
// BUILDS a little storefront behind the tile (striped awning + ☕ sign + door/window),
// landing on YOUR OWN cafe pays you a free die, and landing on someone else's STEALS it.
// When a different player's move PASSES OVER an owned cafe they stop, buy a coffee (a
// toll — loss cards apply), then carry on to their landing tile. Reuses several helpers
// from house.js (loaded first): _ownerBadgeEl, _tileTop, _puff, _coinsAt, _sparkleAt,
// playHouseThud, playHouseChime, _dropPart, _pop, _crumbleOnStrip-style parts.

// tileId → { displayName, profileImage } | null. Kept in sync from `state` + roll events.
const CAFES = {};

const _cfsleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Replace the local cafe-ownership map from a fresh `state` broadcast (owner + level).
function syncCafes(cafes) {
  for (const k of Object.keys(CAFES)) delete CAFES[k];
  (cafes || []).forEach((c) => { CAFES[c.tileId] = Object.assign({ level: c.level || 1 }, c.owner); });
}

// ── The cafe is a proper BUILDING that grows by STOREYS (not a stretched awning): a roof cornice
// on top, an upper-floor facade with rows of windows, then the storefront (striped awning over a
// ground floor with door + window). Tiers: L1 1-storey → L2/L3 2-storey (wider) → L4/L5 3-storey
// (widest, grand). The sign always reads ☕ CAFE. Returns the root + part handles for the
// build/crumble animations. ───────────────────────────────────────────────────────────────────
const CAFE_MAX_LEVEL = 5; // matches PROPERTY_MAX_LEVEL
function buildCafeEl(opts = {}) {
  const level = Math.max(1, Math.min(CAFE_MAX_LEVEL, opts.level || 1));
  const root = document.createElement('div');
  root.className = 'cafe lvl-' + level + (opts.mini ? ' mini' : '');

  const width = 178 + (level - 1) * 30;          // 178 → 298
  const upperFloors = level === 1 ? 0 : level <= 3 ? 1 : 2; // storeys above the shopfront

  // Roof cornice (a flat parapet cap, slightly wider than the walls).
  const roof = document.createElement('div'); roof.className = 'cafe-roof';
  roof.style.width = (width + 16) + 'px';

  // Upper-floor facade — the building walls, with rows of windows up top and the CAFE sign on a
  // band at the bottom (always present so the sign has a home, even on a 1-storey L1).
  const facade = document.createElement('div'); facade.className = 'cafe-facade';
  facade.style.width = width + 'px';
  facade.style.height = (upperFloors * 54 + 34) + 'px';
  const upperWindows = [];
  const cols = Math.max(3, Math.round(width / 60));
  for (let f = 0; f < upperFloors; f++) {
    for (let i = 0; i < cols; i++) {
      const w = document.createElement('div'); w.className = 'cafe-upper-win';
      w.style.top = (10 + f * 54) + 'px';
      w.style.left = (((i + 0.5) / cols) * width - 19) + 'px';
      facade.append(w); upperWindows.push(w);
    }
  }
  const sign = document.createElement('div');
  sign.className = 'cafe-sign';
  sign.style.width = Math.min(width - 26, 156) + 'px';
  sign.innerHTML = '<span class="cafe-sign-cup">☕</span><span class="cafe-sign-text">CAFE</span>';
  facade.append(sign); // sits on a band at the bottom of the facade, above the awning

  const awning = document.createElement('div');
  awning.className = 'cafe-awning';
  awning.style.width = (width + 22) + 'px';

  // Ground-floor shopfront (door + big window).
  const body = document.createElement('div');
  body.className = 'cafe-body';
  body.style.width = width + 'px';
  body.style.height = '100px';
  const door = document.createElement('div'); door.className = 'cafe-door';
  const win = document.createElement('div'); win.className = 'cafe-window';
  body.append(door, win);

  if (level >= 5) { const flag = document.createElement('div'); flag.className = 'cafe-flag'; roof.append(flag); } // Grand Cafe pennant

  root.append(roof, facade, awning, body);
  return { root, roof, facade, sign, awning, body, door, window: win, upperWindows };
}

// Reuse the house deed badge for the owner, tagged so CSS can place it on the cafe.
function _cafeBadge(owner) {
  if (typeof _ownerBadgeEl !== 'function') return null;
  const el = _ownerBadgeEl(owner);
  el.classList.add('cafe-owner');
  return el;
}

// Draw the cafe behind a tile + owner badge (owned), or just keep the ☕ label (unowned).
function renderStripCafe(wrap, tileEl, tileId) {
  tileEl.classList.add('has-cafe');
  const owner = CAFES[tileId] || null;
  const label = tileEl.querySelector('span');
  if (owner) {
    if (label) label.style.display = 'none'; // the built storefront replaces the ☕ label
    const cw = document.createElement('div');
    cw.className = 'strip-cafe-wrap';
    cw.appendChild(buildCafeEl({ mini: true, level: owner.level }).root); // storefront at its level
    wrap.insertBefore(cw, wrap.firstChild); // storefront behind the tile
    const badge = _cafeBadge(owner);
    if (badge) wrap.appendChild(badge);
  } else if (label) {
    label.style.display = ''; // unowned → show the ☕ on the tile
  }
}

// Replace whatever cafe/badge sits on a tile with a fresh (hidden) storefront at `level`.
function _placeStripCafe(tileEl, level) {
  const wrap = tileEl.parentElement;
  wrap.querySelector('.strip-cafe-wrap')?.remove();
  wrap.querySelector('.tile-owner')?.remove();
  const label = tileEl.querySelector('span'); if (label) label.style.display = 'none';
  const cw = document.createElement('div');
  cw.className = 'strip-cafe-wrap';
  const parts = buildCafeEl({ mini: true, level });
  cw.appendChild(parts.root);
  wrap.insertBefore(cw, wrap.firstChild);
  return parts;
}

function cafeMessage(c) {
  switch (c && c.action) {
    case 'build': return `☕ ${(c.owner && c.owner.displayName) || ''} opened a ${c.levelName || 'cafe'}!`;
    case 'own':   return c.dice > 1 ? `☕ Your ${c.levelName || 'cafe'} — Dice ×${c.dice}!` : `☕ Your cafe — free die!`;
    case 'steal': return `☕ ${(c.owner && c.owner.displayName) || ''} took over the ${c.levelName || 'cafe'}!`;
    case 'protected': return `🏡 ${(c.owner && c.owner.displayName) || 'The owner'}'s cafe is protected!`;
  }
  return '☕ Cafe!';
}

// A warm two-note cafe doorbell (distinct from the house chime).
function playCafeBell() {
  if (typeof getCtx !== 'function') return;
  const ctx = getCtx(); const m = masterGain(ctx);
  [988, 1319].forEach((f, i) => {
    const t = ctx.currentTime + i * 0.11;
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = 'sine'; o.frequency.setValueAtTime(f, t);
    g.gain.setValueAtTime(0.12, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    o.connect(g); g.connect(m); o.start(t); o.stop(t + 0.32);
  });
}

// Assemble the cafe behind the tile (body drops + thud, awning unfurls, sign pops), then plant
// the owner deed badge — mirrors the house build beat-for-beat. `level` picks the storefront
// tier (more floors → extra upper windows drop in with the body).
async function _buildCafeOnStrip(tileEl, owner, level) {
  const c = (typeof _tileTop === 'function') ? _tileTop(tileEl) : { x: 0, y: 0 };
  const parts = _placeStripCafe(tileEl, level || (owner && owner.level) || 1);
  // (sign is a child of the facade → hidden/shown with it, not listed here)
  [parts.body, parts.facade, parts.roof, parts.awning, parts.door, parts.window, ...(parts.upperWindows || [])]
    .filter(Boolean).forEach((p) => { p.style.opacity = '0'; });

  // BUILD BOTTOM-UP: the GROUND floor + its awning must finish before the upper floor drops on
  // top, and the roof cornice goes on last.
  if (typeof playHouseThud === 'function') playHouseThud();
  if (typeof _puff === 'function') _puff(c.x, c.y, 9);
  // 1) Ground floor walls drop in.
  if (typeof _dropPart === 'function') await _dropPart(parts.body, -200, 420);
  else { parts.body.style.opacity = '1'; }
  parts.door.style.opacity = '1';
  parts.window.style.opacity = '1';
  if (typeof _pop === 'function') { _pop(parts.door); _pop(parts.window); }
  // 2) Its awning unfurls over the shopfront (the lower "roof" — finishes BEFORE the upper block).
  if (typeof _puff === 'function') _puff(c.x, c.y - 14, 8);
  parts.awning.style.opacity = '1';
  parts.awning.animate(
    [{ transform: 'scaleY(0)', transformOrigin: 'top' }, { transform: 'scaleY(1.06)', transformOrigin: 'top', offset: 0.7 }, { transform: 'scaleY(1)', transformOrigin: 'top' }],
    { duration: 340, easing: 'cubic-bezier(.3,1.3,.5,1)', fill: 'forwards' });
  await _cfsleep(360); // let the awning finish before the upper floor falls
  // 3) The upper-floor facade (walls + windows + CAFE sign) drops ON TOP, then 4) the roof cornice.
  if (parts.facade) {
    if (typeof playHouseThud === 'function') playHouseThud();
    if (typeof _puff === 'function') _puff(c.x, c.y - 24, 8);
    parts.facade.style.opacity = '1';
    if (typeof _dropPart === 'function') await _dropPart(parts.facade, -170, 380);
    parts.upperWindows.forEach((w) => { w.style.opacity = '1'; if (typeof _pop === 'function') _pop(w); });
    if (parts.sign && typeof _pop === 'function') _pop(parts.sign);
  }
  if (parts.roof) { playHouseThud(); parts.roof.style.opacity = '1'; if (typeof _dropPart === 'function') await _dropPart(parts.roof, -120, 300); }
  await _cfsleep(160);
  // Final beat: the owner deed badge pops on + doorbell.
  playCafeBell();
  const badge = _cafeBadge(owner);
  if (badge) {
    tileEl.parentElement.appendChild(badge);
    badge.animate([
      { opacity: 0, transform: 'translateX(-50%) translateY(-22px) scale(0.4)' },
      { opacity: 1, transform: 'translateX(-50%) translateY(0) scale(1.12)', offset: 0.7 },
      { opacity: 1, transform: 'translateX(-50%) translateY(0) scale(1)' },
    ], { duration: 380, easing: 'cubic-bezier(.3,1.4,.5,1)', fill: 'forwards' });
  }
  if (typeof _sparkleAt === 'function') _sparkleAt(c.x, c.y, '#ffe0a8', 16);
  await _cfsleep(360);
}

// Crumble the existing cafe behind the tile (parts fly apart) + its deed badge.
async function _crumbleCafeOnStrip(tileEl) {
  const c = (typeof _tileTop === 'function') ? _tileTop(tileEl) : { x: 0, y: 0 };
  const cafeEl = tileEl.parentElement?.querySelector('.strip-cafe-wrap .cafe');
  if (!cafeEl) return;
  if (typeof playHouseCrumble === 'function') playHouseCrumble();
  if (typeof _puff === 'function') _puff(c.x, c.y, 14);
  const badge = tileEl.parentElement?.querySelector('.tile-owner');
  if (badge) badge.animate(
    [{ opacity: 1, transform: 'translateX(-50%) translateY(0)' }, { opacity: 0, transform: 'translateX(-50%) translateY(22px)' }],
    { duration: 440, easing: 'ease-in', fill: 'forwards' });
  cafeEl.querySelectorAll('.cafe-roof, .cafe-facade, .cafe-sign, .cafe-awning, .cafe-body').forEach((p) => {
    const dir = Math.random() < 0.5 ? -1 : 1;
    p.animate(
      [{ transform: 'translate(0,0) rotate(0)', opacity: 1 },
       { transform: `translate(${dir * (80 + Math.random() * 150)}px, ${120 + Math.random() * 150}px) rotate(${dir * (35 + Math.random() * 60)}deg)`, opacity: 0 }],
      { duration: 620, easing: 'cubic-bezier(.4,0,.8,.4)', fill: 'forwards' });
  });
  await _cfsleep(620);
  tileEl.parentElement.querySelector('.strip-cafe-wrap')?.remove();
}

// ── Dispatch a cafe LANDING event (build / steal / own) ─────────────────────────
async function animateCafeOnStrip(cafe, tileEl, newDice) {
  if (!cafe || !tileEl) return;
  const lvl = cafe.level || 1;
  const prevLvl = cafe.leveledUp ? Math.max(1, lvl - 1) : lvl;
  function ensureCafe(owner) {
    if (tileEl.parentElement?.querySelector('.strip-cafe-wrap .cafe')) return;
    CAFES[cafe.tileId] = Object.assign({ level: prevLvl }, owner);
    _placeStripCafe(tileEl, prevLvl);
    if (!tileEl.parentElement.querySelector('.tile-owner') && owner) { const b = _cafeBadge(CAFES[cafe.tileId]); if (b) tileEl.parentElement.appendChild(b); }
  }
  switch (cafe.action) {
    case 'build':
      CAFES[cafe.tileId] = Object.assign({ level: lvl }, cafe.owner);
      await _buildCafeOnStrip(tileEl, CAFES[cafe.tileId], lvl);
      break;
    case 'steal':
      if (typeof animalCheer === 'function') animalCheer(); // celebrate AS the old cafe crumbles
      await _crumbleCafeOnStrip(tileEl);
      // Inherit the level (storefront rebuilds at its current tier).
      CAFES[cafe.tileId] = Object.assign({ level: lvl }, cafe.owner);
      await _buildCafeOnStrip(tileEl, CAFES[cafe.tileId], lvl);
      if (typeof _tileTop === 'function' && typeof _sparkleAt === 'function') {
        const c = _tileTop(tileEl); _sparkleAt(c.x, c.y, '#ff9f8f', 18);
      }
      break;
    case 'own': {
      ensureCafe(cafe.owner);
      // Owner landing on their own cafe → a FREE DIE drops onto the character (same as Die +1).
      const cafeEl = tileEl.parentElement?.querySelector('.strip-cafe-wrap .cafe');
      if (cafeEl) cafeEl.animate(
        [{ transform: 'scale(0.66) translateY(0)' }, { transform: 'scale(0.66) translateY(-18px)' }, { transform: 'scale(0.66) translateY(0)' }],
        { duration: 420, easing: 'cubic-bezier(.3,1.4,.5,1)' });
      grantPropertyDie(cafe.dice || 1, newDice);
      await _cfsleep(1100);
      if (cafe.leveledUp && typeof _levelUpProperty === 'function') await _levelUpProperty(tileEl, CAFES[cafe.tileId], lvl, cafe.levelName, { emoji: '☕', cafe: true });
      if (CAFES[cafe.tileId]) CAFES[cafe.tileId].level = lvl;
      break;
    }
    case 'protected': {
      // 🏡 blocked the steal — the owner KEEPS the cafe (no crumble). A small defensive
      // shake; the protect-card flies out separately (animateProtectActivate in main.js).
      const cafeEl = tileEl.parentElement?.querySelector('.strip-cafe-wrap .cafe');
      if (cafeEl) cafeEl.animate(
        [{ transform: 'scale(0.66) translateX(0)' }, { transform: 'scale(0.66) translateX(-5px)' }, { transform: 'scale(0.66) translateX(5px)' }, { transform: 'scale(0.66) translateX(0)' }],
        { duration: 360, easing: 'ease-in-out' });
      if (typeof _tileTop === 'function' && typeof _sparkleAt === 'function') {
        const c = _tileTop(tileEl); _sparkleAt(c.x, c.y, '#9be89b', 14);
      }
      await _cfsleep(700);
      break;
    }
  }
}

// Shared "you got free DICE" beat for landing on your OWN house/cafe — reuses the Die +1
// drop + sound. Drops `n` dice (staggered) with a single "Dice ×N!" pop — a real reward
// for visiting your own property — then bumps the dice-left badge.
function grantPropertyDie(n, newDice) {
  n = Math.max(1, n || 1);
  if (typeof animalCheer === 'function') animalCheer(); // happy hop WITH the free-dice drop
  for (let i = 0; i < n; i++) {
    setTimeout(() => {
      if (typeof spawnDieDrop === 'function') spawnDieDrop(i === n - 1 ? `Dice ×${n}!` : '');
    }, i * 230);
  }
  if (typeof playRollAgain === 'function') playRollAgain();
  if (typeof popBadge === 'function' && typeof newDice === 'number') {
    setTimeout(() => popBadge('strip-dice', `🎲 ${newDice} left`), (n - 1) * 230 + 260);
  }
}

// ── Cafe pass-by TOLL — a STOP on the cafe tile: the character is standing on it, the
// "event" fires (a loss card OR coins flying) and the money ticks down — ALL AT ONCE —
// then we return quickly so the character walks on while the card is still fading out.
// `weeklyTarget` (optional) is the badge value AFTER the toll, so it slot-rolls here too.
async function animateCafeToll(cafeToll, weeklyTarget) {
  if (!cafeToll) return;
  const tileEl = document.querySelector(`.strip-tile[data-tile-id="${cafeToll.tileId}"]`);
  const owner = cafeToll.owner || {};
  const amount = cafeToll.amount || 0;
  // Make sure the owned storefront + deed are showing on the passed cafe (a fresh overlay
  // or a test pass may not have it yet).
  if (tileEl && owner.displayName && !tileEl.parentElement.querySelector('.strip-cafe-wrap')) {
    CAFES[cafeToll.tileId] = owner;
    renderStripCafe(tileEl.parentElement, tileEl, cafeToll.tileId);
  }
  if (typeof playTileEffect === 'function') playTileEffect('cafe');
  await _cfsleep(320); // brief beat standing on the tile

  // Fire the card, the coin-loss particles and the badge roll-down SIMULTANEOUSLY.
  // The card is NOT awaited — it flies/fades on its own while the character moves on.
  if (cafeToll.cardActivation && typeof animateCardActivation === 'function') {
    animateCardActivation(cafeToll.cardActivation, -amount); // shows the (softened/blocked) amount on the card
  } else if (typeof showEffectResult === 'function') {
    showEffectResult({ type: 'tax', message: amount > 0
      ? `☕ Coffee at ${owner.displayName || 'the'} cafe — 💰${amount}!`
      : `☕ ${owner.displayName || 'A'}'s cafe — no coins for coffee!` });
  }
  if (amount > 0 && typeof animalLoss === 'function') animalLoss(amount); // animal winces at the toll
  if (amount > 0) {
    if (typeof playTax === 'function') playTax();
    if (tileEl && typeof _tileTop === 'function' && typeof _coinsAt === 'function') {
      const c = _tileTop(tileEl); _coinsAt(c.x, c.y, 10);
    }
  }
  if (typeof weeklyTarget === 'number' && typeof animateWeeklyCoinsTo === 'function') animateWeeklyCoinsTo(weeklyTarget);

  // The toll grew the OWNER's cafe → it levels up as you pass (fire-and-forget so the
  // character keeps walking on while the storefront morphs up behind it).
  if (cafeToll.leveledUp && tileEl && typeof _levelUpProperty === 'function') {
    CAFES[cafeToll.tileId] = Object.assign({ level: cafeToll.level }, owner);
    _levelUpProperty(tileEl, CAFES[cafeToll.tileId], cafeToll.level, cafeToll.levelName, { emoji: '☕', cafe: true });
  } else if (cafeToll.level && CAFES[cafeToll.tileId]) {
    CAFES[cafeToll.tileId].level = cafeToll.level;
  }

  await _cfsleep(amount > 0 ? 820 : 600); // short — walk on while the card is still fading
  // Only clear the bottom effect bar (the card host fades itself; leaving it lets the next
  // tile's card overlap in front, which is fine).
  if (!cafeToll.cardActivation && typeof hideEffectResult === 'function') hideEffectResult();
}
