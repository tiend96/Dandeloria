// ── Cards: booster reveal animation, card frame, inventory/collection panels ──
// Payloads carry rarity meta (stars + color) from the server, so this file only
// needs per-rarity *feel* (suspense length, sparkle count, screen shake).

const RARITY_FX = {
  1: { shake: 850,  hold: 1800, sparkles: 6,  screenShake: false },
  2: { shake: 1000, hold: 2000, sparkles: 10, screenShake: false },
  3: { shake: 1250, hold: 2300, sparkles: 16, screenShake: false },
  4: { shake: 1550, hold: 2700, sparkles: 28, screenShake: true  },
  5: { shake: 1950, hold: 3300, sparkles: 44, screenShake: true  },
};

const _csleep = ms => new Promise(r => setTimeout(r, ms));

// ── Card frame component (reused by reveal, inventory, collection) ─────────────
function renderCardFrame(card, opts = {}) {
  const el = document.createElement('div');
  el.className = 'card-frame rarity-' + card.rarity + (opts.locked ? ' locked' : '');
  el.style.setProperty('--rarity-color', card.color || '#9fb3c8');

  const art = document.createElement('div');
  art.className = 'card-art';
  const img = document.createElement('img');
  img.src = card.image || '';
  img.alt = card.name || '';
  img.onerror = () => { img.style.visibility = 'hidden'; };
  art.appendChild(img);

  const footer = document.createElement('div');
  footer.className = 'card-footer';
  const name = document.createElement('div');
  name.className = 'card-name';
  name.textContent = opts.locked ? '???' : (card.name || '');
  footer.appendChild(name);

  // The card's effect, written on the card — so it's readable when drawn (single, in a
  // multi-draw flip, or in the final fan) without slowing anything down. Hidden for
  // locked/silhouette collection slots.
  if (!opts.locked && (card.effectLabel || card.effectIcon)) {
    const eff = document.createElement('div');
    eff.className = 'card-effect';
    eff.textContent = `${card.effectIcon || ''} ${card.effectLabel || ''}`.trim();
    footer.appendChild(eff);
  }

  const stars = document.createElement('div');
  stars.className = 'card-stars';
  stars.textContent = '★'.repeat(card.stars || card.rarity || 1);
  footer.appendChild(stars);

  el.appendChild(art);
  el.appendChild(footer);

  if (opts.count > 1) {
    const c = document.createElement('div');
    c.className = 'card-count';
    c.textContent = '×' + opts.count;
    el.appendChild(c);
  }
  if (opts.isNew) {
    const n = document.createElement('div');
    n.className = 'card-new';
    n.textContent = 'NEW';
    el.appendChild(n);
  }
  return el;
}

// ── Booster opening: pack drops → shakes/glows → bursts → rips → reveal ────────
// Pulls 1–3 cards. The pack-rip is identical; then a bundle slides out (looks like one
// card), each card flips through quickly, and finally they fan out and hold so the
// viewer can read them. A single-card pull just holds the one card (no flip/fan).
async function animateBoosterOpen(booster, owner) {
  // Normalize to an array of { card, rarity, count, isNew } (old single-card shape supported).
  let items = booster && booster.cards;
  if (!items && booster && booster.card) {
    items = [{ card: booster.card, rarity: booster.rarity, count: booster.count, isNew: booster.isNew }];
  }
  if (!items || !items.length) return;

  const rarityOf = (it) => (it.card && it.card.rarity) || 1;
  const topRarity = Math.max(...items.map(rarityOf));
  const topItem = items.find((it) => rarityOf(it) === topRarity) || items[0];
  const topColor = (topItem.rarity && topItem.rarity.color) || (items[0].rarity && items[0].rarity.color) || '#9fb3c8';
  const fx = RARITY_FX[topRarity] || RARITY_FX[1];

  const overlay  = document.getElementById('booster-overlay');
  const stage    = document.getElementById('booster-stage');
  const pack     = document.getElementById('booster-pack');
  const revealEl = document.getElementById('reveal-wrap');
  const sparkEl  = document.getElementById('booster-sparkles');

  // Reset
  pack.className = '';
  stage.className = '';
  revealEl.className = '';
  revealEl.innerHTML = '';
  sparkEl.innerHTML = '';
  stage.style.setProperty('--rarity-color', topColor);
  pack.style.setProperty('--rarity-color', topColor);

  // Owner badge — show whose pack this is (name in their deterministic colour).
  const ownerEl = document.getElementById('booster-owner');
  if (ownerEl) {
    if (owner && owner.displayName) {
      document.getElementById('booster-owner-avatar').src = owner.profileImage || 'assets/avatar-fallback.svg';
      const nm = document.getElementById('booster-owner-name');
      nm.textContent = `${owner.displayName}'s pack`;
      if (typeof nameColor === 'function') nm.style.color = nameColor(owner.twitchId || owner.displayName);
      ownerEl.classList.remove('hidden');
    } else {
      ownerEl.classList.add('hidden');
    }
  }

  // Show + pack drop-in → shake → burst → rip (UNCHANGED, silent)
  overlay.classList.remove('hidden');
  await nextFrameC();
  pack.classList.add('enter');
  await _csleep(480);
  pack.classList.remove('enter');
  pack.classList.add('shaking');
  await _csleep(fx.shake);
  pack.classList.add('burst');
  await _csleep(160);
  pack.classList.remove('shaking');
  pack.classList.add('ripping');
  await _csleep(420);

  // Build all card frames.
  const frames = items.map((it) => {
    // No ×count badge on the draw (it looked like you got that many); just NEW.
    const f = renderCardFrame(it.card, { isNew: it.isNew });
    f.classList.add('reveal-card');
    return f;
  });

  if (items.length === 1) {
    // ── Single card — slide out + hold (as before) ──
    revealEl.appendChild(frames[0]);
    revealEl.classList.add('show');
    if (fx.screenShake) stage.classList.add('screen-shake');
    spawnSparkles(sparkEl, fx.sparkles, topColor, 240);
    playReveal(topRarity);
    await _csleep(fx.hold);
  } else {
    // ── Multi — bundle slides out (looks like 1) → flip each → fan out ──
    revealEl.classList.add('multi');
    frames.forEach((f, i) => {
      f.style.zIndex = String(items.length - i); // first card on top of the stack
      f.style.opacity = i === 0 ? '1' : '0';
      f.style.transform = 'translateX(-50%) rotate(0deg)';
      revealEl.appendChild(f);
    });
    revealEl.classList.add('show'); // the stack slides out of the pack
    if (fx.screenShake) stage.classList.add('screen-shake');
    await _csleep(640);

    // Flip through each card (shorter than a single-card hold) — no SFX in between.
    const per = 820;
    for (let i = 0; i < frames.length; i++) {
      frames.forEach((f, j) => {
        const active = j === i;
        f.style.opacity = active ? '1' : '0';
        f.style.zIndex = active ? '50' : '1';
        f.style.transform = `translateX(-50%) rotate(0deg) scale(${active ? 1.05 : 0.9})`;
      });
      await _csleep(per);
    }

    // Fan them out WIDE (mostly horizontal spread + a gentle tilt, so each card shows)
    // and hold long. Kept within the 500px column so the leftmost card doesn't clip.
    const n = frames.length;
    const mid = (n - 1) / 2;
    const angStep = n === 2 ? 12 : 15;   // degrees between adjacent cards
    const xStep   = n === 2 ? 112 : 104; // horizontal spread per card (px)
    frames.forEach((f, i) => {
      const ang = (i - mid) * angStep;
      const dx  = (i - mid) * xStep;
      f.style.opacity = '1';
      f.style.zIndex = String(10 + i);
      f.style.transform = `translateX(calc(-50% + ${dx}px)) rotate(${ang}deg) scale(0.98)`;
    });
    // The reveal SFX + sparkles play only now, when the fan appears.
    spawnSparkles(sparkEl, fx.sparkles, topColor, 300);
    playReveal(topRarity);
    await _csleep(Math.max(2700, fx.hold));
  }

  // Close
  overlay.classList.add('closing');
  await _csleep(480);
  overlay.classList.add('hidden');
  overlay.classList.remove('closing');
  if (ownerEl) ownerEl.classList.add('hidden');
  revealEl.className = '';
  revealEl.innerHTML = '';
  sparkEl.innerHTML = '';
}

function spawnSparkles(container, n, color, spread = 360) {
  for (let i = 0; i < n; i++) {
    const s = document.createElement('div');
    s.className = 'sparkle';
    const angle = Math.random() * Math.PI * 2;
    const dist = spread * 0.33 + Math.random() * spread;
    s.style.left = '50%';
    s.style.top = '50%';
    s.style.setProperty('--dx', Math.cos(angle) * dist + 'px');
    s.style.setProperty('--dy', Math.sin(angle) * dist + 'px');
    s.style.setProperty('--sz', (4 + Math.random() * 10) + 'px');
    s.style.background = color;
    s.style.animationDelay = (Math.random() * 0.5) + 's';
    container.appendChild(s);
  }
}

function nextFrameC() { return new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); }

// ── Card activation ───────────────────────────────────────────────────────────
// The owned card pops small above the character, rises, then flies to the left
// (leaderboard column) and grows big with the effect text + a sparkle burst.
let _caSeq = 0; // bumped on each activation so an earlier one's finish never hides a later one
async function animateCardActivation(act, amount) {
  const host   = document.getElementById('card-activation');
  if (!host || !act) return;
  const mover  = host.querySelector('.ca-mover');
  const center = host.querySelector('.ca-center');
  if (!mover || !center) return;
  const myseq = ++_caSeq; // if another activation starts before this finishes, it "wins"

  center.innerHTML = '';
  host.style.setProperty('--rarity-color', act.color || '#9fb3c8');

  // Effect name + the resulting coin total (shown ON the card; the bottom shows nothing
  // during an activation, so there's only one number to read).
  const label = document.createElement('div');
  label.className = 'activation-label';
  let sub = '';
  if (typeof amount === 'number' && amount !== 0) sub = amount > 0 ? `+${amount} coins` : `${amount} coins`;
  label.innerHTML = `<span class="ca-main">${act.icon || '✨'} ${act.effectLabel || 'Card Activated'}</span>` +
                    (sub ? `<span class="ca-sub">${sub}</span>` : '');

  const frame = renderCardFrame(act, {});
  frame.classList.add('mini', 'activation-card');

  const sparks = document.createElement('div');
  sparks.className = 'activation-sparkles';

  center.appendChild(label);
  center.appendChild(frame);
  center.appendChild(sparks);

  // Start: just above the player token. End: centre of the left (leaderboard) column.
  // (When the roll panel is hidden — e.g. after a duel — the token rect is empty, so
  // fall back to a sensible bottom-centre start.)
  const token = document.getElementById('strip-token');
  const tr = token && token.getBoundingClientRect();
  const t = (tr && tr.width) ? tr
                  : { left: window.innerWidth / 2 - 40, top: window.innerHeight - 320, width: 80, height: 80 };
  const startX = t.left + t.width / 2;
  const startY = t.top - 10;
  const endX = 250;
  const endY = Math.round(window.innerHeight * 0.66);
  const dx = Math.round(endX - startX);
  const dy = Math.round(endY - startY);

  host.style.left = startX + 'px';
  host.style.top  = startY + 'px';
  host.classList.remove('hidden');

  // The card stays at FULL opacity through the whole read (until 0.90), then fades fast
  // with an ease-in at the very end — so it never sits half-transparent while you're
  // reading it. Duration 4700 keeps it ~1.5× the original readable hold, but trimmed.
  const anim = mover.animate([
    { offset: 0.00, transform: 'translate(0px,0px) scale(0.45)',                 opacity: 0 },
    { offset: 0.08, transform: 'translate(0px,-12px) scale(0.62)',               opacity: 1 },
    { offset: 0.22, transform: 'translate(0px,-95px) scale(0.66)',               opacity: 1 },
    { offset: 0.38, transform: `translate(${dx}px,${dy}px) scale(1.75)`,         opacity: 1 },
    { offset: 0.43, transform: `translate(${dx}px,${dy}px) scale(1.62)`,         opacity: 1 },
    { offset: 0.90, transform: `translate(${dx}px,${dy}px) scale(1.62)`,         opacity: 1, easing: 'ease-in' },
    { offset: 1.00, transform: `translate(${dx}px,${dy}px) scale(1.62)`,         opacity: 0 },
  ], { duration: 4700, easing: 'cubic-bezier(.2,.85,.25,1)', fill: 'forwards' });

  playCardActivate(act.rarity || 1);
  // Sparkle burst + chime as it lands big on the left (~2s in, when it settles)
  setTimeout(() => {
    spawnSparkles(sparks, 22, act.color || '#fff', 170);
    playCardActivate((act.rarity || 1) + 1);
  }, 2050);

  await anim.finished.catch(() => {});
  // Only tear down if a newer activation hasn't taken over the shared host meanwhile
  // (a cafe toll's card can still be fading when the landing tile's card fires in front).
  if (_caSeq === myseq) {
    host.classList.add('hidden');
    center.innerHTML = '';
  }
}

// ── Event-card activation (🗝️ steal / 🏡 protect / ⚔️ duel) ───────────────────
// The clash for a 🗝️ override: the owner's 🏡 protect card appears on the left and
// SHATTERS diagonally (it failed), then the 🗝️ steal card activates from the character
// and flies left big — reusing the same motion as the coin gain/loss activation.
async function animateEventCardClash(stealCard, brokeCard, origin) {
  if (brokeCard) await animateProtectShatter(brokeCard, origin);
  if (stealCard) await animateCardActivation(stealCard); // from the character → left, no amount
}

// The 🏡 protect card pops SMALL out of the house, flies left and grows BIG (same motion
// as the coin-card activation), holds, then cracks down a diagonal into two halves that
// spin apart and fall. (Used when a 🗝️ overrides it.)
async function animateProtectShatter(card, origin) {
  const leftX = 250, leftY = Math.round(window.innerHeight * 0.66);
  const o  = origin || { x: leftX + 220, y: leftY + 60 };
  const dx = Math.round(o.x - leftX), dy = Math.round(o.y - leftY);

  const layer = document.createElement('div');
  layer.className = 'evt-clash-layer';
  document.body.appendChild(layer);

  const slot = document.createElement('div');
  slot.className = 'evt-slot';
  slot.style.left = leftX + 'px';
  slot.style.top  = leftY + 'px';
  slot.style.transform = 'translate(-50%,-50%)';
  slot.style.setProperty('--rarity-color', card.color || '#7ed492');

  const mover = document.createElement('div');
  mover.className = 'evt-mover';

  const lab = document.createElement('div');
  lab.className = 'evt-label';
  lab.innerHTML = `<span>${card.icon || card.effectIcon || '🏡'} ${card.effectLabel || card.name || 'Protected'}</span>`;

  const frame = renderCardFrame(card, {});
  frame.classList.add('mini', 'activation-card');

  mover.appendChild(lab);
  mover.appendChild(frame);
  slot.appendChild(mover);
  layer.appendChild(slot);

  // Fly out of the house (small) and grow big on the left.
  const fly = mover.animate([
    { transform: `translate(${dx}px,${dy}px) scale(0.45)`,                                   opacity: 0 },
    { transform: `translate(${dx}px,${dy}px) scale(0.62)`,                                   opacity: 1, offset: .12 },
    { transform: `translate(${Math.round(dx * 0.4)}px,${Math.round(dy * 0.4 - 40)}px) scale(1.15)`, opacity: 1, offset: .5 },
    { transform: `translate(0px,0px) scale(1.62)`,                                           opacity: 1 },
  ], { duration: 1050, easing: 'cubic-bezier(.2,.85,.25,1)', fill: 'forwards' });
  playCardActivate(card.rarity || 2);
  await fly.finished.catch(() => {});
  await _csleep(800); // hold so the shield reads before it breaks

  // Crack: swap the intact frame for two diagonally-clipped halves that split + fall.
  playCardShatter();
  spawnBreakFlash(layer, leftX, leftY, card.color || '#fff');
  lab.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 280, fill: 'forwards' });

  const top = frame.cloneNode(true), bot = frame.cloneNode(true);
  top.classList.add('evt-half', 'evt-half-top');
  bot.classList.add('evt-half', 'evt-half-bot');
  frame.replaceWith(top);
  mover.appendChild(bot);

  const opt = { duration: 880, easing: 'cubic-bezier(.25,.45,.25,1)', fill: 'forwards' };
  top.animate([
    { transform: 'translate(0,0) rotate(0deg)',              opacity: 1 },
    { transform: 'translate(-22px,-12px) rotate(-13deg)',    opacity: 1, offset: .22 },
    { transform: 'translate(-58px,160px) rotate(-27deg)',    opacity: 0 },
  ], opt);
  bot.animate([
    { transform: 'translate(0,0) rotate(0deg)',              opacity: 1 },
    { transform: 'translate(22px,12px) rotate(13deg)',       opacity: 1, offset: .22 },
    { transform: 'translate(72px,190px) rotate(29deg)',      opacity: 0 },
  ], opt);
  await _csleep(opt.duration);
  layer.remove();
}

// The 🏡 protect card flies out of the house and grows big on the left, holds (it WON —
// blocked a die-6), then fades. Same entrance as the shatter, minus the break.
async function animateProtectActivate(card, origin) {
  const leftX = 250, leftY = Math.round(window.innerHeight * 0.66);
  const o  = origin || { x: leftX + 220, y: leftY + 60 };
  const dx = Math.round(o.x - leftX), dy = Math.round(o.y - leftY);

  const layer = document.createElement('div');
  layer.className = 'evt-clash-layer';
  document.body.appendChild(layer);

  const slot = document.createElement('div');
  slot.className = 'evt-slot';
  slot.style.left = leftX + 'px'; slot.style.top = leftY + 'px';
  slot.style.transform = 'translate(-50%,-50%)';
  slot.style.setProperty('--rarity-color', card.color || '#7ed492');

  const mover = document.createElement('div');
  mover.className = 'evt-mover';
  const lab = document.createElement('div');
  lab.className = 'evt-label';
  lab.innerHTML = `<span>${card.icon || card.effectIcon || '🏡'} ${card.effectLabel || card.name || 'Protected'}</span>`;
  const frame = renderCardFrame(card, {});
  frame.classList.add('mini', 'activation-card');
  mover.appendChild(lab); mover.appendChild(frame);
  slot.appendChild(mover); layer.appendChild(slot);

  // Holds at FULL opacity until 0.88, then a quick ease-in fade — stays readable the
  // whole time instead of lingering half-transparent. Duration trimmed to 3100.
  const fly = mover.animate([
    { transform: `translate(${dx}px,${dy}px) scale(0.45)`,                                   opacity: 0 },
    { transform: `translate(${dx}px,${dy}px) scale(0.62)`,                                   opacity: 1, offset: .10 },
    { transform: `translate(${Math.round(dx * 0.4)}px,${Math.round(dy * 0.4 - 40)}px) scale(1.15)`, opacity: 1, offset: .40 },
    { transform: `translate(0px,0px) scale(1.62)`,                                           opacity: 1, offset: .62 },
    { transform: `translate(0px,0px) scale(1.62)`,                                           opacity: 1, offset: .88, easing: 'ease-in' },
    { transform: `translate(0px,0px) scale(1.62)`,                                           opacity: 0 },
  ], { duration: 3100, easing: 'cubic-bezier(.2,.85,.25,1)', fill: 'forwards' });
  playCardActivate(card.rarity || 2);
  setTimeout(() => { const sp = document.createElement('div'); sp.className = 'activation-sparkles'; mover.appendChild(sp); spawnSparkles(sp, 18, card.color || '#fff', 150); playCardActivate((card.rarity || 2) + 1); }, 950);
  await fly.finished.catch(() => {});
  layer.remove();
}

// A quick radial flash + a few shards at the break point.
function spawnBreakFlash(layer, x, y, color) {
  const f = document.createElement('div');
  f.className = 'evt-flash';
  f.style.left = x + 'px'; f.style.top = y + 'px';
  f.style.setProperty('--c', color);
  layer.appendChild(f);
  f.animate([
    { transform: 'translate(-50%,-50%) scale(0.3)', opacity: 0.9 },
    { transform: 'translate(-50%,-50%) scale(2.6)', opacity: 0 },
  ], { duration: 460, easing: 'ease-out', fill: 'forwards' });
  for (let i = 0; i < 8; i++) {
    const s = document.createElement('div');
    s.className = 'evt-shard';
    s.style.left = x + 'px'; s.style.top = y + 'px';
    s.style.setProperty('--c', color);
    layer.appendChild(s);
    const ang = (Math.PI * 2 * i) / 8 + Math.random() * 0.5;
    const dist = 70 + Math.random() * 60;
    s.animate([
      { transform: 'translate(-50%,-50%) translate(0,0) rotate(0deg)', opacity: 1 },
      { transform: `translate(-50%,-50%) translate(${Math.cos(ang) * dist}px,${Math.sin(ang) * dist + 60}px) rotate(${(Math.random() * 360) | 0}deg)`, opacity: 0 },
    ], { duration: 620, easing: 'cubic-bezier(.2,.6,.3,1)', fill: 'forwards' });
    setTimeout(() => s.remove(), 640);
  }
  setTimeout(() => f.remove(), 480);
}

// Glassy crack: a short noise burst with a downward pitch sweep.
function playCardShatter() {
  const ctx = getCtx(); const master = masterGain(ctx);
  const dur = 0.5;
  const buf = ctx.createBuffer(1, ctx.sampleRate * dur, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 2);
  const src = ctx.createBufferSource(); src.buffer = buf;
  const bp = ctx.createBiquadFilter(); bp.type = 'bandpass';
  bp.frequency.setValueAtTime(2600, ctx.currentTime);
  bp.frequency.exponentialRampToValueAtTime(600, ctx.currentTime + dur);
  bp.Q.value = 1.2;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.18, ctx.currentTime);
  g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);
  src.connect(bp); bp.connect(g); g.connect(master);
  src.start(); src.stop(ctx.currentTime + dur);
}

// ── Inventory / collection popups ─────────────────────────────────────────────
let _cardsHideTimer = null;

function showInventory(msg) {
  const header = document.getElementById('cards-header');
  const grid   = document.getElementById('cards-grid');
  header.innerHTML = `<span class="cards-title">🎴 ${msg.displayName}'s Cards</span>` +
                     `<span class="cards-sub">${msg.distinct} unique · ${msg.totalCount} total</span>`;
  grid.className = '';           // inventory: normal-size cards, keep ×count
  grid.innerHTML = '';
  if (!msg.cards.length) {
    grid.innerHTML = '<div class="cards-empty">No cards yet — land on a 🎴 tile!</div>';
  } else {
    for (const c of msg.cards) grid.appendChild(renderCardFrame(c, { count: c.count }));
  }
  openCardsPanel();
}

function showCollection(msg) {
  const header = document.getElementById('cards-header');
  const grid   = document.getElementById('cards-grid');
  header.innerHTML = `<span class="cards-title">📖 ${msg.displayName} · Collection</span>` +
                     `<span class="cards-sub">${msg.owned}/${msg.total} · ${msg.percent}% complete</span>`;
  grid.className = 'compact';    // collection: smaller cards (fit more), no ×count
  grid.innerHTML = '';
  for (const e of msg.entries) grid.appendChild(renderCardFrame(e, { locked: !e.owned }));
  openCardsPanel();
}

let _scrollRAF = null;
let _scrollStartTimer = null;

function openCardsPanel() {
  const panel = document.getElementById('cards-panel');
  const grid  = document.getElementById('cards-grid');
  panel.classList.remove('hidden');
  void panel.offsetWidth;
  panel.classList.add('visible');
  clearTimeout(_cardsHideTimer);
  clearTimeout(_scrollStartTimer);
  if (_scrollRAF) { cancelAnimationFrame(_scrollRAF); _scrollRAF = null; }
  grid.scrollTop = 0;

  // After the panel slides in, gently auto-scroll top→bottom over ~10s so the viewer
  // can read every card, then hold a beat and close. If it all fits, just hold normally.
  _scrollStartTimer = setTimeout(() => {
    const max = grid.scrollHeight - grid.clientHeight;
    const SCROLL_MS = 10000;
    const willScroll = max > 6;
    if (willScroll) _autoScrollGrid(grid, max, SCROLL_MS);
    const holdMs = willScroll ? SCROLL_MS + 1600 : 8400;
    _cardsHideTimer = setTimeout(() => {
      panel.classList.remove('visible');
      if (_scrollRAF) { cancelAnimationFrame(_scrollRAF); _scrollRAF = null; }
      setTimeout(() => panel.classList.add('hidden'), 400);
    }, holdMs);
  }, 560);
}

// Smoothly animate scrollTop 0→max with a gentle ease-in-out (steady, not jerky).
function _autoScrollGrid(grid, max, durationMs) {
  const start = performance.now();
  const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
  function step(now) {
    const t = Math.min(1, (now - start) / durationMs);
    grid.scrollTop = max * ease(t);
    if (t < 1) _scrollRAF = requestAnimationFrame(step);
    else _scrollRAF = null;
  }
  _scrollRAF = requestAnimationFrame(step);
}

// ── Sounds (reuse the Web Audio context from sounds.js) ───────────────────────
function playRipCharge(ms) {
  const ctx = getCtx(); const master = masterGain(ctx);
  const osc = ctx.createOscillator(); const gain = ctx.createGain();
  const dur = ms / 1000;
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(80, ctx.currentTime);
  osc.frequency.exponentialRampToValueAtTime(420, ctx.currentTime + dur);
  gain.gain.setValueAtTime(0.0001, ctx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.06, ctx.currentTime + dur);
  osc.connect(gain); gain.connect(master);
  osc.start(); osc.stop(ctx.currentTime + dur + 0.05);
}

function playPackPop() {
  const ctx = getCtx(); const master = masterGain(ctx);
  const osc = ctx.createOscillator(); const gain = ctx.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(700, ctx.currentTime);
  osc.frequency.exponentialRampToValueAtTime(180, ctx.currentTime + 0.15);
  gain.gain.setValueAtTime(0.18, ctx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.2);
  osc.connect(gain); gain.connect(master);
  osc.start(); osc.stop(ctx.currentTime + 0.22);
}

function playRip() {
  const ctx = getCtx(); const master = masterGain(ctx);
  const len = Math.floor(ctx.sampleRate * 0.3);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = ctx.createBufferSource(); src.buffer = buf;
  const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1200;
  const gain = ctx.createGain(); gain.gain.setValueAtTime(0.22, ctx.currentTime);
  src.connect(hp); hp.connect(gain); gain.connect(master);
  src.start();
}

function playReveal(rarity) {
  const ctx = getCtx(); const master = masterGain(ctx);
  // Brighter, fuller chord for higher rarities
  const base = 380 + rarity * 60;
  const notes = rarity >= 4 ? [base, base * 1.25, base * 1.5, base * 2] : [base, base * 1.25, base * 1.5];
  notes.forEach((f, i) => {
    const osc = ctx.createOscillator(); const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f, ctx.currentTime + i * 0.05);
    gain.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.05);
    gain.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + i * 0.05 + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.05 + 0.9);
    osc.connect(gain); gain.connect(master);
    osc.start(ctx.currentTime + i * 0.05); osc.stop(ctx.currentTime + i * 0.05 + 1.0);
  });
}

function playCardActivate(rarity) {
  const ctx = getCtx(); const master = masterGain(ctx);
  const base = 520 + (rarity || 1) * 40;
  [0, 0.09].forEach((t, i) => {
    const osc = ctx.createOscillator(); const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(base * (i ? 1.5 : 1), ctx.currentTime + t);
    gain.gain.setValueAtTime(0.0001, ctx.currentTime + t);
    gain.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + t + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.5);
    osc.connect(gain); gain.connect(master);
    osc.start(ctx.currentTime + t); osc.stop(ctx.currentTime + t + 0.55);
  });
}
