// ── Jackpot tile (💰) ──────────────────────────────────────────────────────────
// Landing wins the whole hidden pot. Plays inline on the roll strip: a money bag drops
// above the character, shakes, bursts, and a shower of coins rains down — clearly bigger
// than a normal coin/bonus payout. No pot meter; the amount is a surprise on the payout.

const _jsleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A shower of coins falling over the CHARACTER's column (≈ one tile wide), not the
// whole board. `centerX` is relative to #strip-area; `width` is the rain band.
function _coinRain(n, centerX, width) {
  const area = document.getElementById('strip-area');
  if (!area) return;
  const host = document.createElement('div');
  host.className = 'jackpot-rain';
  area.appendChild(host);
  const fallH = area.offsetHeight; // LOCAL height (host is inside the scaled panel)
  const left = centerX - width / 2;
  for (let i = 0; i < n; i++) {
    const c = document.createElement('div');
    c.className = 'jackpot-coin';
    c.textContent = Math.random() < 0.82 ? '🪙' : '💰';
    c.style.left = (left + Math.random() * width) + 'px';
    c.style.setProperty('--fall', (fallH + 40) + 'px'); // ends ~tile level (coins fade out by then)
    c.style.setProperty('--rot', (((Math.random() * 2) - 1) * 420) + 'deg');
    c.style.fontSize = (24 + Math.random() * 16) + 'px';
    c.style.animationDuration = (1.1 + Math.random() * 0.9) + 's';
    c.style.animationDelay = (Math.random() * 0.7) + 's';
    host.appendChild(c);
  }
  setTimeout(() => host.remove(), 3200);
}

function _jackpotSparkle(token, color = '#ffd24a', n = 30) {
  if (typeof spawnSparkles !== 'function' || !token) return;
  const r = token.getBoundingClientRect();
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed; width:0; height:0; z-index:60; pointer-events:none;';
  host.style.left = (r.left + r.width / 2) + 'px';
  host.style.top = (r.top + r.height * 0.3) + 'px';
  document.body.appendChild(host);
  spawnSparkles(host, n, color, 230);
  setTimeout(() => host.remove(), 1500);
}

async function animateJackpot(jackpot, displayName, suppressText) {
  const token = document.getElementById('strip-token');
  const area = document.getElementById('strip-area');
  if (!token || !area) return;
  const ar = area.getBoundingClientRect();
  const tr = token.getBoundingClientRect();
  const s  = (typeof panelScale === 'function') ? panelScale() : 1; // scaled delta → local

  // 1. Money bag drops in above the character.
  const bag = document.createElement('div');
  bag.className = 'jackpot-bag';
  bag.textContent = '💰';
  bag.style.left = ((tr.left - ar.left + tr.width / 2) / s) + 'px';
  bag.style.bottom = ((ar.bottom - tr.top) / s + 24) + 'px';
  area.appendChild(bag);
  if (typeof playTileEffect === 'function') playTileEffect('jackpot');
  bag.animate([
    { transform: 'translate(-50%,-70px) scale(0.4)', opacity: 0 },
    { transform: 'translate(-50%,0) scale(1.18)', opacity: 1, offset: 0.6 },
    { transform: 'translate(-50%,0) scale(1)', opacity: 1 },
  ], { duration: 520, easing: 'cubic-bezier(.3,1.5,.5,1)', fill: 'forwards' });
  await _jsleep(560);

  // 2. It shakes (stuffed with coins).
  bag.animate([
    { transform: 'translate(-50%,0) rotate(0)' }, { transform: 'translate(-50%,0) rotate(-13deg)' },
    { transform: 'translate(-50%,0) rotate(13deg)' }, { transform: 'translate(-50%,0) rotate(-9deg)' },
    { transform: 'translate(-50%,0) rotate(9deg)' }, { transform: 'translate(-50%,0) rotate(0)' },
  ], { duration: 520 });
  await _jsleep(520);

  // 3. Burst → coins rain down + sparkles + the payout banner.
  bag.animate([
    { transform: 'translate(-50%,0) scale(1)', opacity: 1 },
    { transform: 'translate(-50%,-14px) scale(2.4)', opacity: 0 },
  ], { duration: 360, easing: 'ease-out', fill: 'forwards' });
  // Rain over the character's column only (≈ a tile + a little spill), not the whole board.
  const centerX = (tr.left - ar.left + tr.width / 2) / s;
  const tileEl = document.querySelector('.strip-tile.landing') || document.querySelector('.strip-tile');
  const bandW = (tileEl ? tileEl.getBoundingClientRect().width / s : 180) + 60;
  _coinRain(30, centerX, bandW);
  _jackpotSparkle(token, '#ffd24a', 34);
  setTimeout(() => bag.remove(), 400);
  // Skip the "JACKPOT! +N" text when a card activation will show the amount itself.
  if (!suppressText && typeof showEffectResult === 'function') {
    showEffectResult({ type: 'jackpot', message: `💰 JACKPOT! +${jackpot.amount} coins!` });
  }
  await _jsleep(2300);
}
