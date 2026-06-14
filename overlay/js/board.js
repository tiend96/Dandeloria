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

// Build ONE tile wrap (shadow + tile + any house/cafe drawn behind it). `isFrom` marks the
// character's current tile (revealed; the forward tiles stay dimmed to hide the roll length).
// Shared by buildTileStrip and appendStripTiles (the pan between throws).
function makeStripTileWrap(tileId, stripIndex, isFrom) {
  const tile = BOARD[tileId];

  // Shadow (3D depth)
  const shadow = document.createElement('div');
  shadow.className = 'strip-tile-shadow';
  shadow.style.background = tile.shadowColor;

  // Tile
  const el = document.createElement('div');
  el.className = 'strip-tile';
  el.dataset.stripIndex = stripIndex;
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

  if (isFrom) el.classList.add('is-from', 'revealed');

  // Wrap shadow + tile together
  const wrap = document.createElement('div');
  wrap.style.position = 'relative';
  wrap.style.flexShrink = '0';
  wrap.appendChild(shadow);
  wrap.appendChild(el);

  // Draw the house/cafe BEHIND the tile (owner badge when owned, "for sale" plot / ☕ icon
  // otherwise). Persists across rolls via the HOUSES / CAFES maps.
  if (tile.type === 'house' && typeof renderStripHouse === 'function') renderStripHouse(wrap, el, tileId);
  if (tile.type === 'cafe' && typeof renderStripCafe === 'function') renderStripCafe(wrap, el, tileId);
  // Draw any OTHER players resting on this tile as small profile pics (Layer A).
  if (typeof renderStripResidents === 'function') renderStripResidents(wrap, el, tileId);

  return wrap;
}

function buildTileStrip(fromTile, toTile) {
  const strip = document.getElementById('tile-strip');
  // A fresh strip always starts un-scrolled (the character's tile at the left anchor). Clearing
  // any leftover camera-scroll transform here is what makes the between-throws swap seamless.
  strip.style.transition = 'none';
  strip.style.transform = 'none';
  strip.innerHTML = '';
  for (let i = 0; i <= STRIP_FORWARD; i++) {
    const tileId = (fromTile + i) % BOARD_SIZE;
    strip.appendChild(makeStripTileWrap(tileId, i, i === 0));
  }
  return STRIP_FORWARD + 1;
}

// Append `count` dimmed forward tiles to the RIGHT of the current strip, continuing the
// board sequence after `afterTileId`. Used to extend the strip so a pan between throws has
// fresh tiles to slide in from the side.
function appendStripTiles(afterTileId, count) {
  const strip = document.getElementById('tile-strip');
  const base = strip.querySelectorAll('.strip-tile').length;
  for (let k = 1; k <= count; k++) {
    const tileId = (afterTileId + k) % BOARD_SIZE;
    strip.appendChild(makeStripTileWrap(tileId, base + k - 1, false));
  }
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
// `isLanding` marks the destination tile (caller knows it — with the camera-scroll the strip
// has extra appended tiles, so the old "second-to-last tile" heuristic no longer holds).
function revealStripTile(stripIndex, isLanding) {
  const tileEls = document.querySelectorAll('.strip-tile');
  const el = tileEls[stripIndex];
  if (el) {
    el.classList.add('revealed');
    if (isLanding) el.classList.add('landing');
  }
}
