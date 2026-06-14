// ── Duel: an HP fight — both start with hearts, each round both roll, higher lands a hit
//    (loser loses a heart), tie = parry. First to 0 hearts loses; the loser pays coins.
// NOTE: all side motion uses inline styles + CSS transitions (NOT the Web Animations
// API). WAAPI fill:forwards animations sit above inline styles in the cascade and
// don't reliably clear via cancel() in OBS/CEF, which left faded characters stuck
// transparent across duels. Inline styles are overwritten cleanly by the reset.
const _DICE_FACES = { 1: '⚀', 2: '⚁', 3: '⚂', 4: '⚃', 5: '⚄', 6: '⚅' };
const _dsleep = (ms) => new Promise((r) => setTimeout(r, ms));
const _rface = () => _DICE_FACES[Math.floor(Math.random() * 6) + 1];

// One sprite controller per duel side (lazy — AnimalSprite is defined in animals.js,
// which loads after this file, so we build these on first use, not at parse time).
let _duelAtkSprite = null, _duelDefSprite = null;
function _duelSprite(which) {
  if (typeof AnimalSprite !== 'function') return null;
  const side = document.getElementById(which === 'atk' ? 'duel-attacker' : 'duel-defender');
  const el = side && side.querySelector('.duel-animal');
  if (!el) return null;
  if (which === 'atk') return (_duelAtkSprite ||= new AnimalSprite(el));
  return (_duelDefSprite ||= new AnimalSprite(el));
}
// Bind a side to an animal skin (or clear it). Returns the live sprite if it has one.
// When skinned, the round avatar is hidden — so show the profile pic as a small portrait
// beside the name (like the roll-strip token).
function _setupDuelAnimal(which, skin, profileImg) {
  const side = document.getElementById(which === 'atk' ? 'duel-attacker' : 'duel-defender');
  if (!side) return null;
  const key = (typeof hasAnimal === 'function' && hasAnimal(skin)) ? skin : null;
  if (!key) { side.classList.remove('has-animal'); return null; }
  const sp = _duelSprite(which);
  if (!sp) { side.classList.remove('has-animal'); return null; }
  side.classList.add('has-animal');
  const port = side.querySelector('.duel-portrait');
  if (port) port.src = profileImg || 'assets/avatar-fallback.svg';
  sp.stop();
  sp.setAnimal(key);
  sp.idle();
  return sp;
}
// One real vertical hop for a duel sprite: the sprite plays its jump clip AND the
// .duel-animal physically rises + falls (like the roll strip). We use a WAAPI
// `composite:'add'` translateY so it LAYERS on top of the element's static base transform
// (the x/y nudge + the attacker's scaleX(-1)) without overwriting it, and reverts cleanly
// (no fill) so nothing sticks. Returns the sprite-clip promise.
function _duelHop(sp, side, { fps = 20, height = 84, dur = 560 } = {}) {
  const el = side && side.querySelector('.duel-animal');
  if (el && el.animate) {
    el.animate([
      { transform: 'translateY(0)',                easing: 'cubic-bezier(0.33,0.66,0.66,1)' }, // up: decelerate
      { transform: `translateY(${-height}px)`, offset: 0.5, easing: 'cubic-bezier(0.33,0,0.66,0.33)' }, // down: gravity
      { transform: 'translateY(0)' },
    ], { duration: dur, composite: 'add' });
  }
  return sp ? sp.play('jump', { fps }) : Promise.resolve();
}
// Winner's celebration: the same 3-hop cheer as the roll strip — three real hops, then idle.
function _duelVictoryCheer(sp, side) {
  if (!sp) return;
  const hop = () => _duelHop(sp, side, { fps: 22, height: 56, dur: 460 });
  hop()
    .then(() => { if (side.classList.contains('winner')) return hop(); })
    .then(() => { if (side.classList.contains('winner')) return hop(); })
    .then(() => { if (side.classList.contains('winner')) sp.idle(); });
}
// Arc the winner's thrown object (carrot/banana…) from one side to the other.
function _throwDuelObject(fromSide, toSide, skin) {
  const a = (typeof animalData === 'function') ? animalData(skin) : null;
  const url = a && a.thrown;
  const proj = document.getElementById('duel-projectile');
  if (!url || !proj || !fromSide || !toSide) return;
  const f = fromSide.getBoundingClientRect();
  const t = toSide.getBoundingClientRect();
  const x0 = f.left + f.width / 2 - 32, y0 = f.top + f.height * 0.4 - 32;
  const x1 = t.left + t.width / 2 - 32, y1 = t.top + t.height * 0.4 - 32;
  proj.style.backgroundImage = `url("${url}")`;
  proj.style.transition = 'none';
  proj.style.left = x0 + 'px'; proj.style.top = y0 + 'px';
  proj.style.transform = 'rotate(0deg) scale(0.7)';
  proj.classList.remove('hidden');
  void proj.offsetWidth;
  proj.style.transition = 'left 0.28s linear, top 0.28s cubic-bezier(.3,-0.4,.7,1), transform 0.28s linear';
  proj.style.left = x1 + 'px'; proj.style.top = y1 + 'px';
  proj.style.transform = 'rotate(540deg) scale(1)';
  setTimeout(() => { proj.classList.add('hidden'); }, 320);
}

// ── Hearts UI ───────────────────────────────────────────────────────────────────
function _heartsEl(which) {
  const side = document.getElementById(which === 'atk' ? 'duel-attacker' : 'duel-defender');
  return side && side.querySelector('.duel-hearts');
}
function _renderHearts(which, n) {
  const host = _heartsEl(which);
  if (!host) return;
  host.innerHTML = '';
  for (let i = 0; i < n; i++) {
    const h = document.createElement('span');
    h.className = 'duel-heart'; h.textContent = '❤️';
    host.appendChild(h);
  }
}
// Break the heart just lost (`remaining` = hearts left → the heart at that index pops + empties).
function _breakHeart(which, remaining) {
  const host = _heartsEl(which);
  if (!host) return;
  const h = host.querySelectorAll('.duel-heart')[remaining];
  if (!h) return;
  h.classList.add('broken');
  h.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.55)', offset: 0.4 }, { transform: 'scale(0.85)' }],
    { duration: 380, easing: 'cubic-bezier(.3,1.4,.5,1)' });
  setTimeout(() => { h.textContent = '🤍'; }, 160);
}
// A duelist takes a hit: animal plays hurt; the whole side recoils sideways (composite add → no stick).
function _hitReact(sp, side, dir) {
  if (sp) sp.play('hurt', { fps: 16 }).then(() => { if (sp && !side.classList.contains('winner')) sp.idle(); });
  if (side && side.animate) side.animate(
    [{ transform: 'translateX(0)' }, { transform: `translateX(${dir * 18}px) rotate(${dir * 5}deg)`, offset: 0.4 }, { transform: 'translateX(0)' }],
    { duration: 340, easing: 'ease-out', composite: 'add' });
}
// A parry — both clash, no damage: a bright flash on the ⚔️.
function _parryFlash(vs) {
  if (!vs || !vs.animate) return;
  vs.animate(
    [{ transform: 'scale(1) rotate(0)', filter: 'brightness(1)' }, { transform: 'scale(1.5) rotate(-12deg)', filter: 'brightness(2.2)', offset: 0.4 }, { transform: 'scale(1) rotate(0)', filter: 'brightness(1)' }],
    { duration: 360, easing: 'ease-out' });
}

// The round WINNER charges into the loser (the tackle). `onImpact` fires at the hit (break a
// heart). Non-KO: the loser is hurt + recoils but STAYS, and the hitter returns to its spot.
// KO (the heart that hit 0): the loser is knocked flying + plays dead; the hitter holds forward
// (the caller then glides it to the centre to be crowned). `dxWL` = signed winner→loser distance.
async function _duelCharge(winnerSide, loserSide, winnerSp, loserSp, ko, dxWL, onImpact) {
  const dir = dxWL >= 0 ? 1 : -1;
  playWhoosh();
  if (winnerSp) winnerSp.play('run', { loop: true, fps: 16 });
  winnerSide.style.transition = 'transform 0.15s ease-in';
  winnerSide.style.transform = `translateX(${-dir * 32}px)`;                 // wind up
  await _dsleep(150);
  winnerSide.style.transition = 'transform 0.24s cubic-bezier(.5,0,.85,1)';
  winnerSide.style.transform = `translateX(${dxWL * 0.72}px) scale(1.06)`;   // charge in
  await _dsleep(240);
  playImpact();
  if (winnerSp) winnerSp.play('throw', { fps: 16 });
  if (loserSp) loserSp.play('hurt', { fps: 16 }).then(() => { if (loserSp && !ko && !loserSide.classList.contains('winner')) loserSp.idle(); });
  if (typeof onImpact === 'function') onImpact();
  if (ko) {
    loserSide.style.transition = 'transform 0.6s cubic-bezier(.3,0,.7,1), opacity 0.6s ease';
    loserSide.style.transform = `translateX(${dir * 270}px) rotate(${dir * 16}deg)`;
    loserSide.style.opacity = loserSp ? '0.92' : '0';
    if (loserSp) setTimeout(() => loserSp.play('dead', { fps: 12 }), 420);
    await _dsleep(320); // hold forward; caller glides the winner to centre
  } else {
    if (loserSide.animate) loserSide.animate(                                // a small recoil, NOT knocked away
      [{ transform: 'translateX(0)' }, { transform: `translateX(${dir * 16}px) rotate(${dir * 4}deg)`, offset: 0.4 }, { transform: 'translateX(0)' }],
      { duration: 360, easing: 'ease-out', composite: 'add' });
    await _dsleep(210);
    winnerSide.style.transition = 'transform 0.32s cubic-bezier(.3,1,.5,1)';
    winnerSide.style.transform = 'translateX(0) scale(1)';                   // hitter returns home
    if (winnerSp) winnerSp.idle();
    await _dsleep(320);
  }
}
// A parry round — both lunge to the centre and clash (no damage), then bounce back.
async function _duelClash(atkSide, defSide, atkSp, defSp, vs, dxAD) {
  playWhoosh();
  if (atkSp) atkSp.play('run', { fps: 16 });
  if (defSp) defSp.play('run', { fps: 16 });
  atkSide.style.transition = defSide.style.transition = 'transform 0.18s ease-in';
  atkSide.style.transform = `translateX(${dxAD * 0.34}px)`;
  defSide.style.transform = `translateX(${-dxAD * 0.34}px)`;
  await _dsleep(180);
  playImpact(); _parryFlash(vs);
  atkSide.style.transition = defSide.style.transition = 'transform 0.32s cubic-bezier(.3,1.2,.5,1)';
  atkSide.style.transform = 'translateX(0)';
  defSide.style.transform = 'translateX(0)';
  if (atkSp) atkSp.idle();
  if (defSp) defSp.idle();
  await _dsleep(300);
}

async function animateDuel(duel, attackerName, attackerImg, onResolved, cardWillShow, attackerSkin) {
  const overlay = document.getElementById('duel-overlay');
  const atkSide = document.getElementById('duel-attacker');
  const defSide = document.getElementById('duel-defender');
  const vs      = document.getElementById('duel-vs');
  const result  = document.getElementById('duel-result');
  if (!overlay || !duel || !duel.opponent) return;
  const atkDie = atkSide.querySelector('.duel-die');
  const defDie = defSide.querySelector('.duel-die');
  const atkFace = atkDie.querySelector('span');
  const defFace = defDie.querySelector('span');

  // ── Reset to a clean, fully-visible base (inline styles win over anything stale) ──
  [atkSide, defSide].forEach((s) => {
    s.getAnimations().forEach((an) => an.cancel());
    s.classList.remove('winner', 'crowned');
    s.style.transition = 'none'; s.style.opacity = '1'; s.style.transform = 'none';
    s.querySelector('.duel-label').textContent = '';
  });
  atkDie.classList.remove('rolling'); defDie.classList.remove('rolling');
  vs.style.opacity = ''; vs.style.transition = ''; vs.style.transform = '';
  result.className = 'hidden'; result.textContent = '';

  atkSide.querySelector('.duel-avatar').src = attackerImg || 'assets/avatar-fallback.svg';
  atkSide.querySelector('.duel-name').textContent = attackerName || 'You';
  defSide.querySelector('.duel-avatar').src = duel.opponent.profileImage || 'assets/avatar-fallback.svg';
  defSide.querySelector('.duel-name').textContent = duel.opponent.displayName || 'Rival';
  atkFace.textContent = '🎲'; defFace.textContent = '🎲';

  // Each duelist who picked a !skin fights as their animal (profile pic → small portrait by the name).
  const atkSp = _setupDuelAnimal('atk', attackerSkin, attackerImg);
  const defSp = _setupDuelAnimal('def', duel.opponentSkin, duel.opponent.profileImage);

  // ── Money/rank badge under each duelist (same pill as the roll strip) ──
  const atkMoney = atkSide.querySelector('.duel-money');
  const defMoney = defSide.querySelector('.duel-money');
  const hasMoney = typeof duel.attackerCoins === 'number' && typeof duel.defenderCoins === 'number';
  const setBadge = (typeof setBadgeRank === 'function') ? setBadgeRank : null;
  if (atkMoney) {
    if (hasMoney) {
      atkMoney.querySelector('.coin-val').textContent = duel.attackerCoinsBefore ?? duel.attackerCoins;
      if (setBadge) setBadge(atkMoney, duel.attackerRankBefore);
      atkMoney.classList.remove('hidden');
    } else atkMoney.classList.add('hidden');
  }
  if (defMoney) {
    if (hasMoney) {
      defMoney.querySelector('.coin-val').textContent = duel.defenderCoinsBefore ?? duel.defenderCoins;
      if (setBadge) setBadge(defMoney, duel.defenderRankBefore);
      defMoney.classList.remove('hidden');
    } else defMoney.classList.add('hidden');
  }

  // ── Hearts (the HP bars). Defender may have +1 from a ⚔️ shield. ──
  const atkHearts0 = duel.attackerHearts || 3;
  const defHearts0 = duel.defenderHearts || 3;
  _renderHearts('atk', atkHearts0);
  _renderHearts('def', defHearts0);

  // ── Enter ──
  overlay.getAnimations().forEach((an) => an.cancel());
  overlay.classList.remove('hidden', 'closing');
  void overlay.offsetWidth;
  overlay.classList.add('active');
  playDuelStart();
  await _dsleep(650);

  // ⚔️ shield (rival held duel-protect → that last heart is the bonus). Pop it + a toast.
  if (duel.defenderCard) {
    if (typeof showToast === 'function') showToast(`🛡️ ${duel.opponent.displayName}'s shield — +1 heart!`, 2600);
    const last = _heartsEl('def') && _heartsEl('def').lastElementChild;
    if (last && last.animate) last.animate([{ transform: 'scale(0)' }, { transform: 'scale(1.4)', offset: 0.6 }, { transform: 'scale(1)' }], { duration: 500, easing: 'cubic-bezier(.3,1.5,.5,1)' });
    await _dsleep(550);
  }

  // ── THE FIGHT: round by round. Both roll; the round WINNER tackles the loser. While the loser
  //    still has hearts it just takes the hit (hurt + recoil) and the hitter charges back home; the
  //    round that drops the loser to 0 is the KO — it's knocked flying like the classic duel. ──
  let aH = atkHearts0, dH = defHearts0;
  const win = duel.win;
  const aRect = atkSide.getBoundingClientRect(), dRect = defSide.getBoundingClientRect();
  const dxAD = (dRect.left + dRect.width / 2) - (aRect.left + aRect.width / 2); // attacker → defender (>0)
  const rounds = duel.rounds || [];
  for (let i = 0; i < rounds.length; i++) {
    const r = rounds[i];
    // Both dice spin + reveal.
    atkDie.classList.add('rolling'); defDie.classList.add('rolling');
    const spin = setInterval(() => { atkFace.textContent = _rface(); defFace.textContent = _rface(); }, 80);
    await _dsleep(540);
    clearInterval(spin);
    atkDie.classList.remove('rolling'); defDie.classList.remove('rolling');
    atkFace.textContent = _DICE_FACES[r.a]; defFace.textContent = _DICE_FACES[r.d];
    playDieHit();
    await _dsleep(340);

    if (r.hit === 'parry') { await _duelClash(atkSide, defSide, atkSp, defSp, vs, dxAD); continue; }
    const atkWon = r.hit === 'a';
    if (atkWon) dH--; else aH--;
    const remaining = atkWon ? dH : aH;
    const ko = remaining <= 0;
    const winnerSide = atkWon ? atkSide : defSide, loserSide = atkWon ? defSide : atkSide;
    const winnerSp = atkWon ? atkSp : defSp, loserSp = atkWon ? defSp : atkSp;
    if (ko) { vs.style.transition = 'opacity 0.25s ease'; vs.style.opacity = '0'; }
    await _duelCharge(winnerSide, loserSide, winnerSp, loserSp, ko, atkWon ? dxAD : -dxAD,
      () => _breakHeart(atkWon ? 'def' : 'atk', remaining));
    if (ko) break;
    await _dsleep(180);
  }

  // ── KO done (loser knocked flying) — the winner claims the centre + crown ──
  const winnerSide = win ? atkSide : defSide;
  const winnerSp = win ? atkSp : defSp;
  await _dsleep(700);
  winnerSide.style.transition = 'transform 0.6s cubic-bezier(.2,1.1,.4,1)';
  winnerSide.style.transform = `translateX(${win ? dxAD / 2 : -dxAD / 2}px) scale(1.12)`;
  await _dsleep(430);
  winnerSide.classList.add('winner');
  _duelVictoryCheer(winnerSp, winnerSide);
  crown(winnerSide, duel.flawless ? 'FLAWLESS!' : 'WINNER');
  duelSparkles(winnerSide);
  playLapComplete();

  // Banner text. A coin card (cardWillShow) takes precedence — it shows the amount/effect
  // itself, so the banner just announces the winner (avoids a redundant "💰X" or a wrong
  // "broke" when a card softened/blocked the swing to 0).
  const opp = duel.opponent.displayName || 'Rival';
  if (win) {
    result.className = 'win';
    result.textContent = cardWillShow ? `⚔️ ${attackerName} wins the duel!`
      : duel.amount > 0 ? (duel.flawless ? `⚔️ FLAWLESS! ${attackerName} steals 💰${duel.amount}!` : `⚔️ ${attackerName} steals 💰${duel.amount}!`)
      : `⚔️ ${attackerName} won — but ${opp} is broke. Nothing to steal!`;
  } else {
    result.className = 'lose';
    result.textContent = cardWillShow ? `⚔️ ${opp} wins the duel!`
      : duel.amount > 0 ? `⚔️ ${opp} wins — ${attackerName} loses 💰${duel.amount}!`
      : `⚔️ ${opp} won — but ${attackerName} is broke. Nothing lost!`;
  }

  // The duel resolved — NOW a coin card may activate (flies in over the held result screen).
  if (typeof onResolved === 'function') onResolved();

  // Both money badges slot-roll to their AFTER balance CONCURRENTLY (winner ↑, loser ↓).
  if (hasMoney && typeof slotRollCoins === 'function') {
    if (atkMoney) slotRollCoins(atkMoney.querySelector('.coin-val'), duel.attackerCoins)
      .then(() => { if (setBadge) setBadge(atkMoney, duel.attackerRank); });
    if (defMoney) slotRollCoins(defMoney.querySelector('.coin-val'), duel.defenderCoins)
      .then(() => { if (setBadge) setBadge(defMoney, duel.defenderRank); });
  }

  await _dsleep(3000); // hold the winner screen ~3s (card activation plays within it)

  // ── Exit ──
  overlay.classList.add('closing');
  await _dsleep(450);
  overlay.classList.remove('active', 'closing');
  overlay.classList.add('hidden');
}

function crown(side, label) {
  side.querySelector('.duel-label').textContent = label;
  side.classList.add('crowned');
}

function duelSparkles(sideEl) {
  if (typeof spawnSparkles !== 'function' || !sideEl) return;
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed; width:0; height:0; z-index:120; pointer-events:none;';
  const r = sideEl.getBoundingClientRect();
  host.style.left = (r.left + r.width / 2) + 'px';
  host.style.top  = (r.top + r.height / 2) + 'px';
  document.body.appendChild(host);
  spawnSparkles(host, 24, '#ffd24a', 190);
  setTimeout(() => host.remove(), 1300);
}

// ── Sounds (reuse the shared Web Audio context) ──
function playDuelStart() {
  const ctx = getCtx(); const m = masterGain(ctx);
  const o = ctx.createOscillator(); const g = ctx.createGain();
  o.type = 'sawtooth';
  o.frequency.setValueAtTime(220, ctx.currentTime);
  o.frequency.exponentialRampToValueAtTime(90, ctx.currentTime + 0.4);
  g.gain.setValueAtTime(0.13, ctx.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
  o.connect(g); g.connect(m); o.start(); o.stop(ctx.currentTime + 0.5);
}

function playWhoosh() {
  const ctx = getCtx(); const m = masterGain(ctx);
  const o = ctx.createOscillator(); const g = ctx.createGain();
  o.type = 'sawtooth';
  o.frequency.setValueAtTime(170, ctx.currentTime);
  o.frequency.exponentialRampToValueAtTime(540, ctx.currentTime + 0.18);
  g.gain.setValueAtTime(0.0001, ctx.currentTime);
  g.gain.exponentialRampToValueAtTime(0.08, ctx.currentTime + 0.08);
  g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.2);
  o.connect(g); g.connect(m); o.start(); o.stop(ctx.currentTime + 0.22);
}

function playImpact() {
  const ctx = getCtx(); const m = masterGain(ctx);
  const o = ctx.createOscillator(); const g = ctx.createGain();
  o.type = 'triangle';
  o.frequency.setValueAtTime(160, ctx.currentTime);
  o.frequency.exponentialRampToValueAtTime(50, ctx.currentTime + 0.18);
  g.gain.setValueAtTime(0.22, ctx.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
  o.connect(g); g.connect(m); o.start(); o.stop(ctx.currentTime + 0.27);
  const len = Math.floor(ctx.sampleRate * 0.12);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = ctx.createBufferSource(); src.buffer = buf;
  const ng = ctx.createGain(); ng.gain.setValueAtTime(0.16, ctx.currentTime);
  src.connect(ng); ng.connect(m); src.start();
}
