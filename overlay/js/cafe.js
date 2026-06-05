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

// Replace the local cafe-ownership map from a fresh `state` broadcast.
function syncCafes(cafes) {
  for (const k of Object.keys(CAFES)) delete CAFES[k];
  (cafes || []).forEach((c) => { CAFES[c.tileId] = c.owner; });
}

// ── The cafe storefront component (self-contained, scaled via .cafe.mini) ───────
function buildCafeEl(opts = {}) {
  const root = document.createElement('div');
  root.className = 'cafe' + (opts.mini ? ' mini' : '');

  const sign = document.createElement('div');
  sign.className = 'cafe-sign';
  sign.innerHTML = '<span class="cafe-sign-cup">☕</span>';

  const awning = document.createElement('div');
  awning.className = 'cafe-awning';

  const body = document.createElement('div');
  body.className = 'cafe-body';
  const door = document.createElement('div'); door.className = 'cafe-door';
  const win = document.createElement('div'); win.className = 'cafe-window';
  body.append(door, win);

  root.append(sign, awning, body);
  return { root, sign, awning, body, door, window: win };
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
    cw.appendChild(buildCafeEl({ mini: true }).root);
    wrap.insertBefore(cw, wrap.firstChild); // storefront behind the tile
    const badge = _cafeBadge(owner);
    if (badge) wrap.appendChild(badge);
  } else if (label) {
    label.style.display = ''; // unowned → show the ☕ on the tile
  }
}

// Replace whatever cafe/badge sits on a tile with a fresh (hidden) storefront.
function _placeStripCafe(tileEl) {
  const wrap = tileEl.parentElement;
  wrap.querySelector('.strip-cafe-wrap')?.remove();
  wrap.querySelector('.tile-owner')?.remove();
  const label = tileEl.querySelector('span'); if (label) label.style.display = 'none';
  const cw = document.createElement('div');
  cw.className = 'strip-cafe-wrap';
  const parts = buildCafeEl({ mini: true });
  cw.appendChild(parts.root);
  wrap.insertBefore(cw, wrap.firstChild);
  return parts;
}

function cafeMessage(c) {
  switch (c && c.action) {
    case 'build': return `☕ ${(c.owner && c.owner.displayName) || ''} opened a cafe!`;
    case 'own':   return c.dice > 1 ? `☕ Your cafe — Dice ×${c.dice}!` : `☕ Your cafe — free die!`;
    case 'steal': return `☕ ${(c.owner && c.owner.displayName) || ''} took over the cafe!`;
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

// Assemble the cafe behind the tile (body drops + thud, awning unfurls, sign pops),
// then plant the owner deed badge — mirrors the house build beat-for-beat.
async function _buildCafeOnStrip(tileEl, owner) {
  const c = (typeof _tileTop === 'function') ? _tileTop(tileEl) : { x: 0, y: 0 };
  const parts = _placeStripCafe(tileEl);
  [parts.body, parts.awning, parts.sign, parts.door, parts.window].forEach((p) => { p.style.opacity = '0'; });

  if (typeof playHouseThud === 'function') playHouseThud();
  if (typeof _puff === 'function') _puff(c.x, c.y, 9);
  if (typeof _dropPart === 'function') await _dropPart(parts.body, -200, 440);
  else { parts.body.style.opacity = '1'; }
  parts.door.style.opacity = '1';
  parts.window.style.opacity = '1';
  if (typeof _pop === 'function') { _pop(parts.door); _pop(parts.window); }
  await _cfsleep(180);
  // Awning unfurls (scaleY from the top).
  if (typeof playHouseThud === 'function') playHouseThud();
  if (typeof _puff === 'function') _puff(c.x, c.y - 18, 9);
  parts.awning.style.opacity = '1';
  parts.awning.animate(
    [{ transform: 'scaleY(0)', transformOrigin: 'top' }, { transform: 'scaleY(1.06)', transformOrigin: 'top', offset: 0.7 }, { transform: 'scaleY(1)', transformOrigin: 'top' }],
    { duration: 360, easing: 'cubic-bezier(.3,1.3,.5,1)', fill: 'forwards' });
  await _cfsleep(300);
  // Sign drops onto its posts.
  parts.sign.style.opacity = '1';
  if (typeof _dropPart === 'function') await _dropPart(parts.sign, -90, 280);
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
  cafeEl.querySelectorAll('.cafe-sign, .cafe-awning, .cafe-body').forEach((p) => {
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
  switch (cafe.action) {
    case 'build':
      CAFES[cafe.tileId] = cafe.owner;
      await _buildCafeOnStrip(tileEl, cafe.owner);
      break;
    case 'steal':
      if (typeof animalCheer === 'function') animalCheer(); // celebrate AS the old cafe crumbles
      await _crumbleCafeOnStrip(tileEl);
      CAFES[cafe.tileId] = cafe.owner;
      await _buildCafeOnStrip(tileEl, cafe.owner);
      if (typeof _tileTop === 'function' && typeof _sparkleAt === 'function') {
        const c = _tileTop(tileEl); _sparkleAt(c.x, c.y, '#ff9f8f', 18);
      }
      break;
    case 'own': {
      // Owner landing on their own cafe → a FREE DIE drops onto the character (same as Die +1).
      const cafeEl = tileEl.parentElement?.querySelector('.strip-cafe-wrap .cafe');
      if (cafeEl) cafeEl.animate(
        [{ transform: 'scale(0.66) translateY(0)' }, { transform: 'scale(0.66) translateY(-18px)' }, { transform: 'scale(0.66) translateY(0)' }],
        { duration: 420, easing: 'cubic-bezier(.3,1.4,.5,1)' });
      grantPropertyDie(cafe.dice || 1, newDice);
      await _cfsleep(1100);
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

  await _cfsleep(amount > 0 ? 820 : 600); // short — walk on while the card is still fading
  // Only clear the bottom effect bar (the card host fades itself; leaving it lets the next
  // tile's card overlap in front, which is fine).
  if (!cafeToll.cardActivation && typeof hideEffectResult === 'function') hideEffectResult();
}
