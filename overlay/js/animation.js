const DICE_FACES = ['', '⚀', '⚁', '⚂', '⚃', '⚄', '⚅'];
let _spinInterval = null;

// ── 1. Dice drops in above the character ─────────────────────────────────────
function spawnDice() {
  // Position die directly above the character token
  const token    = document.getElementById('strip-token');
  const diceWrap = document.getElementById('dice-wrap');
  const stripArea = document.getElementById('strip-area');

  const tokenRect = token.getBoundingClientRect();
  const areaRect  = stripArea.getBoundingClientRect();
  const s = panelScale(); // panel is CSS-scaled; convert scaled deltas → local space

  // Center X on character
  diceWrap.style.left = ((tokenRect.left - areaRect.left + tokenRect.width / 2) / s) + 'px';
  // Just above the token top (from strip-area bottom)
  diceWrap.style.bottom = ((areaRect.bottom - tokenRect.top) / s + 10) + 'px';

  // Show + spawn animation
  const dice  = document.getElementById('dice');
  const face  = document.getElementById('dice-face');
  const label = document.getElementById('dice-label');

  face.textContent = '🎲';
  label.classList.add('hidden');
  dice.className = '';
  diceWrap.classList.remove('hidden');
  void dice.offsetWidth;
  dice.classList.add('spawning');
}

// ── 2. Dice spins continuously (call landDice to stop it) ────────────────────
function startDiceSpin() {
  const dice = document.getElementById('dice');
  dice.classList.remove('spawning');
  void dice.offsetWidth;
  dice.classList.add('spinning');

  _spinInterval = setInterval(() => {
    document.getElementById('dice-face').textContent =
      DICE_FACES[Math.floor(Math.random() * 6) + 1];
  }, 90);
}

// ── 3. Character jumps up to hit the die ─────────────────────────────────────
function jumpCharacterUp() {
  const bounce = document.getElementById('strip-bounce');
  bounce.classList.remove('hopping', 'jumping-up');
  void bounce.offsetWidth;
  bounce.classList.add('jumping-up');
  // Auto-remove after animation
  setTimeout(() => bounce.classList.remove('jumping-up'), 560);
}

// ── 4. Die stops, shows result, bumps from the hit ───────────────────────────
function landDice(result) {
  clearInterval(_spinInterval);

  const dice  = document.getElementById('dice');
  const face  = document.getElementById('dice-face');

  face.textContent = DICE_FACES[result];
  dice.classList.remove('spinning');
  void dice.offsetWidth;
  dice.classList.add('bumping');
  // The rolled value is shown as the "🎲 Rolled N" badge on the character
  // (above the "×N left" badge), so the floating die label is no longer used.
}

// The roll panel is CSS-scaled by var(--game-scale). getBoundingClientRect() returns SCALED
// viewport pixels, but elements appended INSIDE the panel (token, coins, jail cage, bag) are
// positioned in its UNSCALED local space — so divide any screen-space delta by this to convert.
// Returns 1 when the panel isn't scaled.
function panelScale() {
  const area = document.getElementById('strip-area');
  if (!area || !area.offsetWidth) return 1;
  return (area.getBoundingClientRect().width / area.offsetWidth) || 1;
}

// ── Token positioning helpers ─────────────────────────────────────────────────
function snapTokenX(centerX) {
  const token = document.getElementById('strip-token');
  token.style.transition = 'none';
  token.style.left = centerX + 'px';
  void token.offsetWidth;
  token.style.transition = '';
}

function setTokenX(centerX) {
  document.getElementById('strip-token').style.left = centerX + 'px';
}

function positionTokenVertically(tilePos) {
  const stripArea = document.getElementById('strip-area');
  const areaH     = stripArea.offsetHeight; // LOCAL (unscaled) height, matches local tilePos
  const token     = document.getElementById('strip-token');
  // Avatar bottom sits 8px above tile top edge
  token.style.bottom = (areaH - tilePos.tileTop + 8) + 'px';
  token.style.top    = 'auto';
}

// ── Hop across strip tiles (CAMERA-FOLLOW) ────────────────────────────────────
// The character stays put at the LEFT anchor and the BOARD scrolls left under it, one tile
// per hop — so old tiles slide off the left and fresh tiles slide in from the right, and the
// character never "teleports" back to the left between throws (it's always at the anchor).
// onReveal(idx) fires the instant a tile is about to be revealed — use it for things that must
// happen just BEFORE the reveal (e.g. clearing a house plot, marking the landing tile).
function hopTokenAcrossStrip(tilePositions, fromIdx, toIdx, onEachStep, onDone, onReveal) {
  const inner = document.getElementById('strip-bounce');
  const strip = document.getElementById('tile-strip');
  // px per tile, from the measured (un-scrolled) layout.
  const tileStep = (tilePositions.length > 1)
    ? (tilePositions[1].centerX - tilePositions[0].centerX)
    : 194;
  let current = fromIdx;

  function step() {
    if (current >= toIdx) { if (onDone) onDone(); return; }
    current++;

    if (onReveal) onReveal(current);
    revealStripTile(current);
    playTok();
    // Scroll the board left so tile `current` slides under the fixed anchor (the token's X
    // never changes — only the world moves).
    strip.style.transition = 'transform 0.42s cubic-bezier(0.33, 1, 0.68, 1)';
    strip.style.transform = `translateX(${-current * tileStep}px)`;

    // The character still does its vertical hop in place (squash/jump) on each step.
    inner.classList.remove('hopping');
    void inner.offsetWidth;
    inner.classList.add('hopping');

    setTimeout(() => {
      inner.classList.remove('hopping');
      if (onEachStep) onEachStep(current);
      setTimeout(step, 70);
    }, 420);
  }

  step();
}

// ── Jail bars (skip turn) ─────────────────────────────────────────────────────
function clearJailBars() {
  const old = document.getElementById('jail-cage');
  if (old) old.remove();
}

function dropJailBars(displayName) {
  const area = document.getElementById('strip-area');
  const wrap = document.getElementById('strip-avatar-wrap');
  const ar = area.getBoundingClientRect();
  const wr = wrap.getBoundingClientRect();
  const s  = panelScale();                            // convert scaled deltas → local space

  clearJailBars();

  // Anchor to the avatar itself, with headroom above (cat-ear frame) and a bit below
  const TOP_PAD = 36;
  const BOT_PAD = 18;
  const cx     = (wr.left - ar.left + wr.width / 2) / s;   // centre on the avatar
  const bottom = (ar.bottom - wr.bottom) / s - BOT_PAD;     // bottom rail below the avatar
  const height = wr.height / s + TOP_PAD + BOT_PAD;         // cover the whole character
  const width  = 150;

  const cage = document.createElement('div');
  cage.id = 'jail-cage';
  cage.style.left   = cx + 'px';
  cage.style.bottom = bottom + 'px';
  cage.style.width  = width + 'px';
  cage.style.height = height + 'px';

  // Top + bottom rails
  const railTop = document.createElement('div');
  railTop.className = 'jail-rail jail-rail-top';
  const railBot = document.createElement('div');
  railBot.className = 'jail-rail jail-rail-bottom';
  cage.appendChild(railTop);
  cage.appendChild(railBot);

  // Vertical bars
  const BARS = 5;
  for (let i = 0; i < BARS; i++) {
    const bar = document.createElement('div');
    bar.className = 'jail-bar';
    bar.style.left = (((i + 0.5) / BARS) * 100) + '%';
    cage.appendChild(bar);
  }

  // "SKIPPED" stamp
  const label = document.createElement('div');
  label.className = 'jail-label';
  label.textContent = 'SKIPPED';
  cage.appendChild(label);

  area.appendChild(cage);

  // Slam down from above with a hard bounce on impact
  cage.animate([
    { transform: 'translate(-50%, -135%)', offset: 0    },
    { transform: 'translate(-50%, 4%)',    offset: 0.62 },
    { transform: 'translate(-50%, -6%)',   offset: 0.78 },
    { transform: 'translate(-50%, 2%)',    offset: 0.9  },
    { transform: 'translate(-50%, 0%)',    offset: 1    },
  ], { duration: 480, easing: 'cubic-bezier(0.5, 0, 0.5, 1)', fill: 'forwards' });

  // Stamp pops in after the bars land
  label.animate([
    { opacity: 0, transform: 'translate(-50%, -50%) scale(1.8) rotate(-12deg)' },
    { opacity: 1, transform: 'translate(-50%, -50%) scale(1)   rotate(-9deg)'  },
  ], { duration: 260, delay: 420, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)', fill: 'both' });
}

// ── Effect display ────────────────────────────────────────────────────────────
const EFFECT_COLORS = {
  coin: '#B5E8B0', tax: '#F7B7B7', 'tax-percent': '#F2A6C4', bonus: '#FFD9A0',
  skip: '#FFC39A', 'roll-again': '#AAC8FF', gamble: '#D9B8FF', start: '#FBEAA7',
  booster: '#7FC0FF',
  duel: '#FF8FA3',
  house: '#F3C98A',
  cafe: '#E7C98A',
  jackpot: '#FFD24A',
};

function showEffectResult(effect) {
  const content = document.getElementById('effect-content');
  const text    = document.getElementById('effect-text');
  text.textContent = effect.message;
  text.style.color = EFFECT_COLORS[effect.type] ?? '#fff';
  content.classList.remove('hidden', 'popping');
  void content.offsetWidth;
  content.classList.add('popping');
}

function hideEffectResult() {
  document.getElementById('effect-content').classList.add('hidden');
  const wrap = document.getElementById('dice-wrap');
  wrap.classList.add('hidden');
  document.getElementById('dice-label').classList.add('hidden');
  clearInterval(_spinInterval);
}
