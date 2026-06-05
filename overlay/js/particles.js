// ── Coin particles ────────────────────────────────────────────────────────────

function getCharacterCenter() {
  // Anchor to the AVATAR/body (which sits just above the tile), not the whole token box —
  // the box also spans the name row (and, for an animal skin, the tall sprite) above the
  // body, which pushed coins/dice too high. The body anchor keeps them low on every tile.
  const token = document.getElementById('strip-token');
  const body  = document.getElementById('strip-avatar-wrap') || token;
  const area  = document.getElementById('strip-area');
  const tr = body.getBoundingClientRect();
  const ar = area.getBoundingClientRect();
  // Coins are appended INTO strip-area (which is CSS-scaled) — convert the scaled screen
  // delta back to the panel's local space so they land on the character.
  const s = (typeof panelScale === 'function') ? panelScale() : 1;
  return {
    x: (tr.left - ar.left + tr.width  / 2) / s,
    y: (tr.top  - ar.top  + tr.height / 2) / s,
  };
}

function makeCoin(loss = false) {
  const el = document.createElement('div');
  el.className = loss ? 'coin-particle coin-loss' : 'coin-particle';
  return el;
}

// Coins drop straight DOWN onto the character, in a single line just above them
function spawnCoinGain(count = 4) {
  const area = document.getElementById('strip-area');
  const { x: cx, y: cy } = getCharacterCenter();

  // Gravity-style acceleration: starts slow, speeds up toward the bottom (easeInQuad)
  const GRAVITY = 'cubic-bezier(0.55, 0.085, 0.68, 0.53)';

  const landY  = cy - 22;   // rest just above the character's head
  const startY = cy - 150;  // all coins begin from the same line above

  for (let i = 0; i < count; i++) {
    const coin = makeCoin(false);

    // Same x for every coin → one straight vertical line above the character
    coin.style.left = cx + 'px';
    coin.style.top  = startY + 'px';

    const dy       = landY - startY;
    const rotation = (i % 2 === 0 ? 1 : -1) * (180 + Math.random() * 200);
    const delay    = i * 110;            // drop one after another down the same line
    const duration = 360 + Math.random() * 80;

    coin.animate([
      { transform: `translate(-50%, -50%) rotate(0deg) scale(1)`, opacity: 1, offset: 0 },
      // accelerate down and land
      { transform: `translate(-50%, calc(-50% + ${dy}px)) rotate(${rotation}deg) scale(1)`, opacity: 1, offset: 0.78 },
      // brief squash + fade on impact
      { transform: `translate(-50%, calc(-50% + ${dy}px)) rotate(${rotation}deg) scale(0.55)`, opacity: 0, offset: 1 },
    ], { duration, delay, easing: GRAVITY, fill: 'forwards' });

    area.appendChild(coin);
    setTimeout(() => coin.remove(), delay + duration + 50);
  }
}

// Coins FLY OUT from the character in 3 directions
function spawnCoinLoss(count = 3) {
  const area = document.getElementById('strip-area');
  const { x: cx, y: cy } = getCharacterCenter();

  // Spread outward: left, right, up-center
  const dirs = [
    { dx: -110, dy: -55 },
    { dx:  110, dy: -55 },
    { dx:    0, dy: -130 },
  ];

  dirs.slice(0, count).forEach((dir, i) => {
    const coin = makeCoin(true);
    coin.style.left = cx + 'px';
    coin.style.top  = cy + 'px';

    const rotation = (i % 2 === 0 ? 1 : -1) * (200 + Math.random() * 320);
    const delay    = i * 55;

    coin.animate([
      { transform: `translate(-50%,-50%) scale(1.2) rotate(0deg)`,                                                          opacity: 1 },
      { transform: `translate(calc(-50% + ${dir.dx * 0.45}px), calc(-50% + ${dir.dy * 0.45}px)) scale(1) rotate(${rotation * 0.4}deg)`, opacity: 1, offset: 0.35 },
      { transform: `translate(calc(-50% + ${dir.dx}px), calc(-50% + ${dir.dy}px)) scale(0.4) rotate(${rotation}deg)`,      opacity: 0 },
    ], { duration: 620, delay, easing: 'ease-out', fill: 'forwards' });

    area.appendChild(coin);
    setTimeout(() => coin.remove(), delay + 720);
  });
}

// A single die drops straight DOWN onto the character with gravity (Die +1 tile)
const DIE_FACES = ['⚀', '⚁', '⚂', '⚃', '⚄', '⚅'];

function spawnDieDrop(label = '+1') {
  const area = document.getElementById('strip-area');
  const { x: cx, y: cy } = getCharacterCenter();

  const GRAVITY = 'cubic-bezier(0.55, 0.085, 0.68, 0.53)'; // easeInQuad — accelerates down

  const landY  = cy - 26;   // rest just above the character's head
  const startY = cy - 165;

  const die = document.createElement('div');
  die.className = 'die-particle';
  die.textContent = DIE_FACES[Math.floor(Math.random() * 6)];
  die.style.left = cx + 'px';
  die.style.top  = startY + 'px';

  const dy       = landY - startY;
  const rotation = (Math.random() > 0.5 ? 1 : -1) * (160 + Math.random() * 140);
  const duration = 420;

  die.animate([
    { transform: `translate(-50%, -50%) rotate(0deg) scale(1)`, offset: 0 },
    // accelerate down and land
    { transform: `translate(-50%, calc(-50% + ${dy}px)) rotate(${rotation}deg) scale(1)`, offset: 0.8 },
    // squash on impact, then settle
    { transform: `translate(-50%, calc(-50% + ${dy + 6}px)) rotate(${rotation}deg) scale(1.12, 0.86)`, offset: 0.9 },
    { transform: `translate(-50%, calc(-50% + ${dy}px)) rotate(${rotation}deg) scale(1)`, offset: 1 },
  ], { duration, easing: GRAVITY, fill: 'forwards' });
  // After it lands, fade away (it falls BEHIND the character now, so it shouldn't just sit).
  die.animate([
    { opacity: 1 }, { opacity: 1, offset: 0.55 }, { opacity: 0 },
  ], { duration: 620, delay: duration + 250, easing: 'ease-in', fill: 'forwards' });

  // "+1" floats up off the die after it lands, then fades
  const plus = document.createElement('div');
  plus.className = 'die-plus';
  plus.textContent = label;
  plus.style.left = cx + 'px';
  plus.style.top  = landY + 'px';
  plus.animate([
    { transform: 'translate(-50%, -50%) scale(0.6)',           opacity: 0 },
    { transform: 'translate(-50%, -110%) scale(1)',            opacity: 1, offset: 0.4 },
    { transform: 'translate(-50%, -190%) scale(1)',            opacity: 0 },
  ], { duration: 900, delay: duration, easing: 'ease-out', fill: 'forwards' });

  area.appendChild(die);
  area.appendChild(plus);
  setTimeout(() => die.remove(),  duration + 900); // covers the fade-out
  setTimeout(() => plus.remove(), duration + 950);
}

// ── Dispatch by tile effect type ──────────────────────────────────────────────
function triggerCoinParticles(effect) {
  switch (effect.type) {
    case 'coin':       spawnCoinGain(4); break;
    case 'bonus':      spawnCoinGain(8); break;
    case 'start':      spawnCoinGain(5); break;
    case 'tax':        spawnCoinLoss(3); break;
    case 'roll-again': spawnDieDrop(); break;
    case 'gamble':
      if (effect.coins > 0) spawnCoinGain(effect.coins >= 150 ? 8 : 5);
      else if (effect.coins < 0) spawnCoinLoss(4);
      break;
  }
}
