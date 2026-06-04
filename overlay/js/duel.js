// ── Duel: dice roll → attacker tackles the rival → winner is crowned ──────────
// Attacker (the roller) must roll HIGHER to steal 25% of the rival's coins.
// NOTE: all side motion uses inline styles + CSS transitions (NOT the Web Animations
// API). WAAPI fill:forwards animations sit above inline styles in the cascade and
// don't reliably clear via cancel() in OBS/CEF, which left faded characters stuck
// transparent across duels. Inline styles are overwritten cleanly by the reset.
const _DICE_FACES = { 1: '⚀', 2: '⚁', 3: '⚂', 4: '⚃', 5: '⚄', 6: '⚅' };
const _dsleep = (ms) => new Promise((r) => setTimeout(r, ms));
const _rface = () => _DICE_FACES[Math.floor(Math.random() * 6) + 1];

async function animateDuel(duel, attackerName, attackerImg, onResolved, cardWillShow) {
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
    s.style.transition = 'none';
    s.style.opacity = '1';
    s.style.transform = 'none';
    s.querySelector('.duel-label').textContent = '';
  });
  atkDie.classList.remove('rolling');
  defDie.classList.remove('rolling');
  vs.style.opacity = '';
  result.className = 'hidden';
  result.textContent = '';

  atkSide.querySelector('.duel-avatar').src = attackerImg || 'assets/avatar-fallback.svg';
  atkSide.querySelector('.duel-name').textContent = attackerName || 'You';
  defSide.querySelector('.duel-avatar').src = duel.opponent.profileImage || 'assets/avatar-fallback.svg';
  defSide.querySelector('.duel-name').textContent = duel.opponent.displayName || 'Rival';
  atkFace.textContent = '🎲';
  defFace.textContent = '🎲';

  // ── Enter (force the entrance to restart every time, not just the first) ──
  overlay.getAnimations().forEach((an) => an.cancel());
  overlay.classList.remove('hidden', 'closing');
  void overlay.offsetWidth;
  overlay.classList.add('active');
  playDuelStart();
  await _dsleep(650);

  // ── Both dice tumble + cycle faces (3D spin via CSS, same as the move die) ──
  atkDie.classList.add('rolling');
  defDie.classList.add('rolling');
  const spin = setInterval(() => { atkFace.textContent = _rface(); defFace.textContent = _rface(); }, 80);
  await _dsleep(1300);
  clearInterval(spin);
  atkDie.classList.remove('rolling');
  defDie.classList.remove('rolling');
  atkFace.textContent = _DICE_FACES[duel.attackerDie];
  defFace.textContent = _DICE_FACES[duel.defenderDie];
  playDieHit();
  await _dsleep(800);

  // ── Geometry for the charge/glide ──
  const a = atkSide.getBoundingClientRect();
  const d = defSide.getBoundingClientRect();
  const dx = (d.left + d.width / 2) - (a.left + a.width / 2); // attacker → defender
  const lungeX = dx * 0.72;

  // ── Tackle: wind up, then charge into the defender (inline + transition) ──
  vs.style.transition = 'opacity 0.2s ease';
  vs.style.opacity = '0';
  playWhoosh();
  atkSide.style.transition = 'transform 0.16s ease-in';
  atkSide.style.transform = 'translateX(-40px)';
  await _dsleep(160);
  atkSide.style.transition = 'transform 0.26s cubic-bezier(.5,0,.85,1)';
  atkSide.style.transform = `translateX(${lungeX}px) scale(1.06)`;
  await _dsleep(260);
  playImpact();
  atkSide.style.transition = 'transform 0.1s ease-out';
  atkSide.style.transform = `translateX(${lungeX}px) scale(1.0)`; // holds at impact (inline)

  if (duel.win) {
    // Defender is knocked back + fades out
    defSide.style.transition = 'transform 0.6s cubic-bezier(.3,0,.7,1), opacity 0.6s ease';
    defSide.style.transform = 'translateX(260px) rotate(16deg)';
    defSide.style.opacity = '0';
    await _dsleep(1000); // ~1s standoff before claiming the centre
    // Winner glides to centre FROM the impact point and grows (smoothly, within the
    // 0.6s transition — the result banner is absolutely positioned so it no longer
    // shoves the stage upward).
    atkSide.style.transition = 'transform 0.6s cubic-bezier(.2,1.1,.4,1)';
    atkSide.style.transform = `translateX(${dx / 2}px) scale(1.12)`;
    await _dsleep(430);
    atkSide.classList.add('winner');
    crown(atkSide, 'WINNER');
    duelSparkles(atkSide);
    playLapComplete();
    result.className = 'win';
    // Won the roll. When a card will activate, it shows the amount — so the banner omits
    // the number here (no redundant "💰X"). If the rival's broke, say so.
    result.textContent = duel.amount > 0
      ? (cardWillShow ? `⚔️ ${attackerName} wins the duel!` : `⚔️ ${attackerName} steals 💰${duel.amount}!`)
      : `⚔️ ${attackerName} won — but ${duel.opponent.displayName} is broke. Nothing to steal!`;
  } else {
    // Defender holds firm — NOT pushed back. Attacker is repelled (fast, 0.5s) and
    // fades; from here the standoff + glide timing mirrors the win branch exactly.
    atkSide.style.transition = 'transform 0.6s cubic-bezier(.3,0,.7,1), opacity 0.6s ease';
    atkSide.style.transform = 'translateX(-260px) rotate(-16deg)';
    atkSide.style.opacity = '0';
    await _dsleep(1000); // same standoff as the win branch (repel plays within it)
    // Defender glides to centre and grows (smooth, within the transition)
    defSide.style.transition = 'transform 0.6s cubic-bezier(.2,1.1,.4,1)';
    defSide.style.transform = `translateX(${-dx / 2}px) scale(1.12)`;
    await _dsleep(430);
    defSide.classList.add('winner');
    crown(defSide, 'DEFENDED');
    duelSparkles(defSide);
    playTax();
    result.className = 'safe';
    result.textContent = `🛡️ ${duel.opponent.displayName} defended! No coins lost.`;
  }

  // 2nd phase is resolved (loser faded, winner centred + crowned) — NOW a card may
  // activate (it flies in over the held result screen).
  if (typeof onResolved === 'function') onResolved();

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
