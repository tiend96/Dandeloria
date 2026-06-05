// Board data — populated from server on connect
let BOARD = [];
let BOARD_SIZE = 24;

function initBoard(board) {
  BOARD = board;
  BOARD_SIZE = board.length;
}

// ── Tile strip builder ────────────────────────────────────────────────────────
// Builds the tile strip for a roll event and returns the number of tiles built.
// Tiles are inserted into #tile-strip.
// Layout: ALWAYS the character's tile (index 0) + STRIP_FORWARD tiles ahead — a FIXED
// width regardless of the roll, so nobody can tell from the strip whether they'll move
// 1 or 6. No tile-before is shown. The landing tile is `dice` steps in (index 1–6).
const STRIP_FORWARD = 6;
function buildTileStrip(fromTile, toTile) {
  const strip = document.getElementById('tile-strip');
  strip.innerHTML = '';

  const tileIndices = [];
  for (let i = 0; i <= STRIP_FORWARD; i++) {
    tileIndices.push((fromTile + i) % BOARD_SIZE);
  }

  // Build DOM
  tileIndices.forEach((tileId, i) => {
    const tile = BOARD[tileId];

    // Shadow (3D depth)
    const shadow = document.createElement('div');
    shadow.className = 'strip-tile-shadow';
    shadow.style.background = tile.shadowColor;

    // Tile
    const el = document.createElement('div');
    el.className = 'strip-tile';
    el.dataset.stripIndex = i;
    el.dataset.tileId = tileId;
    el.style.background = tile.color;

    const label = document.createElement('span');
    label.textContent = tile.label;
    el.appendChild(label);

    // House tiles hide the 🏠 label — a house is drawn behind the tile instead.
    if (tile.type === 'house') label.style.display = 'none';
    // Jackpot tile shows a big 💰 money bag instead of a small icon.
    if (tile.type === 'jackpot') label.classList.add('jackpot-label');
    // Booster tile shows a big 🎴 card icon.
    if (tile.type === 'booster') label.classList.add('booster-label');
    // Cafe tile shows a big ☕ icon (until it's built/owned, when a storefront replaces it).
    if (tile.type === 'cafe') label.classList.add('cafe-label');
    // Duel tile shows a big ⚔️ icon. (distinct class — `.duel-label` is the overlay's
    // WINNER label and is opacity:0, which would hide the tile icon.)
    if (tile.type === 'duel') label.classList.add('duel-tile-label');

    // Only the character's own tile (index 0) starts revealed; the 6 forward tiles
    // stay dimmed until hopped onto, so the roll length is hidden.
    if (i === 0) el.classList.add('is-from', 'revealed');

    // Wrap shadow + tile together
    const wrap = document.createElement('div');
    wrap.style.position = 'relative';
    wrap.style.flexShrink = '0';
    wrap.appendChild(shadow);
    wrap.appendChild(el);

    strip.appendChild(wrap);

    // Draw the house BEHIND the tile (owner's avatar + name on the roof when owned,
    // an empty "for sale" plot otherwise). It persists across rolls via HOUSES.
    if (tile.type === 'house' && typeof renderStripHouse === 'function') {
      renderStripHouse(wrap, el, tileId);
    }
    // Cafe tiles draw the built storefront + owner badge behind the tile when owned
    // (an ☕ on the tile when not yet owned). Persists across rolls via CAFES.
    if (tile.type === 'cafe' && typeof renderStripCafe === 'function') {
      renderStripCafe(wrap, el, tileId);
    }
  });

  return tileIndices.length;
}

// ── Tile position measurement ─────────────────────────────────────────────────
// Returns array of {centerX, centerY} for each tile in the strip,
// relative to #strip-area top-left.
function getStripTilePositions() {
  const stripArea = document.getElementById('strip-area');
  const areaRect = stripArea.getBoundingClientRect();
  const tileEls = document.querySelectorAll('.strip-tile');
  // Panel is CSS-scaled; convert scaled screen deltas back to the panel's local space so the
  // token (positioned in local space) lands exactly on the tile.
  const s = (areaRect.width / stripArea.offsetWidth) || 1;

  return Array.from(tileEls).map((el) => {
    const r = el.getBoundingClientRect();
    return {
      centerX: (r.left - areaRect.left + r.width / 2) / s,
      tileTop: (r.top - areaRect.top) / s,
      tileHeight: r.height / s,
    };
  });
}

// ── Reveal a tile (player has reached it) ────────────────────────────────────
function revealStripTile(stripIndex) {
  const tileEls = document.querySelectorAll('.strip-tile');
  const el = tileEls[stripIndex];
  if (el) {
    el.classList.add('revealed');
    if (stripIndex === tileEls.length - 2) {
      // Landing tile
      el.classList.add('landing');
    }
  }
}
