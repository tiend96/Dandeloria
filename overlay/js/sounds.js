// ── Web Audio SFX ─────────────────────────────────────────────────────────────
// All sounds generated programmatically — no audio files needed.

let _ctx = null;
let SFX_VOLUME = 0.8;
let SFX_ENABLED = true;

function getCtx() {
  if (!_ctx) _ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (_ctx.state === 'suspended') _ctx.resume();
  return _ctx;
}

function masterGain(ctx) {
  const g = ctx.createGain();
  g.gain.setValueAtTime(SFX_ENABLED ? SFX_VOLUME : 0, ctx.currentTime);
  g.connect(ctx.destination);
  return g;
}

// ── Die spinning (wobbling tone for ~1.8s) ────────────────────────────────────
function playDieSpin() {
  const ctx = getCtx();
  const master = masterGain(ctx);

  const osc = ctx.createOscillator();
  const lfo = ctx.createOscillator();
  const lfoGain = ctx.createGain();
  const gain = ctx.createGain();

  lfo.type = 'sine';
  lfo.frequency.setValueAtTime(6, ctx.currentTime);
  lfo.frequency.linearRampToValueAtTime(14, ctx.currentTime + 1.8);
  lfoGain.gain.setValueAtTime(40, ctx.currentTime);

  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(160, ctx.currentTime);

  lfo.connect(lfoGain);
  lfoGain.connect(osc.frequency);
  osc.connect(gain);
  gain.connect(master);

  gain.gain.setValueAtTime(0, ctx.currentTime);
  gain.gain.linearRampToValueAtTime(0.05, ctx.currentTime + 0.1);
  gain.gain.setValueAtTime(0.05, ctx.currentTime + 1.5);
  gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 1.85);

  lfo.start(ctx.currentTime); osc.start(ctx.currentTime);
  lfo.stop(ctx.currentTime + 1.9); osc.stop(ctx.currentTime + 1.9);
}

// ── Character jumps toward die ────────────────────────────────────────────────
function playJump() {
  const ctx = getCtx();
  const master = masterGain(ctx);
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = 'sine';
  osc.frequency.setValueAtTime(180, ctx.currentTime);
  osc.frequency.exponentialRampToValueAtTime(780, ctx.currentTime + 0.22);

  gain.gain.setValueAtTime(0.18, ctx.currentTime);
  gain.gain.setValueAtTime(0.18, ctx.currentTime + 0.18);
  gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);

  osc.connect(gain); gain.connect(master);
  osc.start(ctx.currentTime); osc.stop(ctx.currentTime + 0.32);
}

// ── Die bumps when hit ────────────────────────────────────────────────────────
function playDieHit() {
  const ctx = getCtx();
  const master = masterGain(ctx);

  // Low thud
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(200, ctx.currentTime);
  osc.frequency.exponentialRampToValueAtTime(55, ctx.currentTime + 0.18);
  gain.gain.setValueAtTime(0.5, ctx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.22);
  osc.connect(gain); gain.connect(master);
  osc.start(ctx.currentTime); osc.stop(ctx.currentTime + 0.25);

  // Short snap on top
  const snap = ctx.createOscillator();
  const snapGain = ctx.createGain();
  snap.type = 'square';
  snap.frequency.setValueAtTime(900, ctx.currentTime);
  snapGain.gain.setValueAtTime(0.08, ctx.currentTime);
  snapGain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.04);
  snap.connect(snapGain); snapGain.connect(master);
  snap.start(ctx.currentTime); snap.stop(ctx.currentTime + 0.05);
}

// ── Jail bars slam shut (skip turn) ───────────────────────────────────────────
function playJailShut() {
  const ctx = getCtx();
  const master = masterGain(ctx);
  const t = ctx.currentTime;

  // 1. Heavy low slam (the impact)
  const thud = ctx.createOscillator();
  const thudGain = ctx.createGain();
  thud.type = 'triangle';
  thud.frequency.setValueAtTime(190, t);
  thud.frequency.exponentialRampToValueAtTime(52, t + 0.22);
  thudGain.gain.setValueAtTime(0.0001, t);
  thudGain.gain.exponentialRampToValueAtTime(0.3, t + 0.006);   // sharp attack
  thudGain.gain.exponentialRampToValueAtTime(0.001, t + 0.34);
  thud.connect(thudGain); thudGain.connect(master);
  thud.start(t); thud.stop(t + 0.36);

  // 2. Bright metallic clang — inharmonic partials that ring out
  [392, 587, 932, 1397, 1980].forEach((freq, i) => {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = i < 2 ? 'triangle' : 'square';
    osc.frequency.setValueAtTime(freq * (1 + (i % 2 ? 0.015 : -0.012)), t);
    const peak = 0.09 / (i * 0.45 + 1);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + 0.004);        // hard metallic attack
    g.gain.exponentialRampToValueAtTime(0.0008, t + 0.45 + i * 0.05);
    osc.connect(g); g.connect(master);
    osc.start(t); osc.stop(t + 0.55);
  });

  // 3. Metallic rattle/scrape — noise burst through a high bandpass
  const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.18), ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  const noise = ctx.createBufferSource();
  noise.buffer = buf;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.setValueAtTime(3000, t);
  bp.Q.setValueAtTime(0.9, t);
  const nGain = ctx.createGain();
  nGain.gain.setValueAtTime(0.17, t);
  nGain.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
  noise.connect(bp); bp.connect(nGain); nGain.connect(master);
  noise.start(t); noise.stop(t + 0.18);
}

// ── Tile hop "tok" ────────────────────────────────────────────────────────────
function playTok() {
  const ctx = getCtx();
  const master = masterGain(ctx);
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = 'sine';
  osc.frequency.setValueAtTime(720, ctx.currentTime);
  osc.frequency.exponentialRampToValueAtTime(320, ctx.currentTime + 0.055);

  gain.gain.setValueAtTime(0.22, ctx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.07);

  osc.connect(gain); gain.connect(master);
  osc.start(ctx.currentTime); osc.stop(ctx.currentTime + 0.08);
}

// ── Tile effects ──────────────────────────────────────────────────────────────
function playCoin() {
  const ctx = getCtx();
  const master = masterGain(ctx);
  [523, 659, 784].forEach((freq, i) => {
    const t = ctx.currentTime + i * 0.09;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, t);
    gain.gain.setValueAtTime(0.18, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
    osc.connect(gain); gain.connect(master);
    osc.start(t); osc.stop(t + 0.2);
  });
}

function playBonus() {
  const ctx = getCtx();
  const master = masterGain(ctx);
  [523, 659, 784, 1047, 1319].forEach((freq, i) => {
    const t = ctx.currentTime + i * 0.075;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(freq, t);
    gain.gain.setValueAtTime(0.09, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    osc.connect(gain); gain.connect(master);
    osc.start(t); osc.stop(t + 0.24);
  });
}

function playTax() {
  const ctx = getCtx();
  const master = masterGain(ctx);
  [440, 370, 277].forEach((freq, i) => {
    const t = ctx.currentTime + i * 0.11;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, t);
    gain.gain.setValueAtTime(0.1, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    osc.connect(gain); gain.connect(master);
    osc.start(t); osc.stop(t + 0.24);
  });
}

function playSkip() {
  const ctx = getCtx();
  const master = masterGain(ctx);
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(320, ctx.currentTime);
  osc.frequency.exponentialRampToValueAtTime(90, ctx.currentTime + 0.35);
  gain.gain.setValueAtTime(0.14, ctx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
  osc.connect(gain); gain.connect(master);
  osc.start(ctx.currentTime); osc.stop(ctx.currentTime + 0.42);
}

function playRollAgain() {
  const ctx = getCtx();
  const master = masterGain(ctx);
  [440, 587, 784, 1047].forEach((freq, i) => {
    const t = ctx.currentTime + i * 0.065;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(freq, t);
    gain.gain.setValueAtTime(0.1, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
    osc.connect(gain); gain.connect(master);
    osc.start(t); osc.stop(t + 0.14);
  });
}

function playMystery() {
  const ctx = getCtx();
  const master = masterGain(ctx);
  [523, 415, 622, 466, 698].forEach((freq, i) => {
    const t = ctx.currentTime + i * 0.075;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, t);
    gain.gain.setValueAtTime(0.14, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
    osc.connect(gain); gain.connect(master);
    osc.start(t); osc.stop(t + 0.18);
  });
}

function playLapComplete() {
  const ctx = getCtx();
  const master = masterGain(ctx);
  // Triumphant fanfare
  [392, 523, 659, 784, 1047, 784, 1047].forEach((freq, i) => {
    const t = ctx.currentTime + i * 0.1;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(freq, t);
    gain.gain.setValueAtTime(0.1, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
    osc.connect(gain); gain.connect(master);
    osc.start(t); osc.stop(t + 0.27);
  });
}

// ── Jackpot — big ascending fanfare + coin shimmer ────────────────────────────
function playJackpot() {
  const ctx = getCtx();
  const master = masterGain(ctx);
  [523, 659, 784, 1047, 1319, 1568, 2093].forEach((freq, i) => {
    const t = ctx.currentTime + i * 0.08;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(freq, t);
    gain.gain.setValueAtTime(0.09, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    osc.connect(gain); gain.connect(master);
    osc.start(t); osc.stop(t + 0.32);
  });
  // raining-coin shimmer
  for (let i = 0; i < 10; i++) {
    const t = ctx.currentTime + 0.5 + i * 0.07;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1700 + Math.random() * 1400, t);
    gain.gain.setValueAtTime(0.05, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    osc.connect(gain); gain.connect(master);
    osc.start(t); osc.stop(t + 0.24);
  }
}

// ── Dispatch by tile effect type ──────────────────────────────────────────────
function playTileEffect(type) {
  switch (type) {
    case 'coin':       playCoin();      break;
    case 'bonus':      playBonus();     break;
    case 'tax':        playTax();       break;
    case 'tax-percent':playTax();       break;
    case 'cafe':       playBonus();     break;
    case 'skip':       playSkip();      break;
    case 'roll-again': playRollAgain(); break;
    case 'gamble':     playMystery();   break;
    case 'start':      playBonus();     break;
    case 'booster':    playMystery();   break;
    case 'duel':       playSkip();      break;
    case 'house':      playBonus();     break;
    case 'jackpot':    playJackpot();   break;
  }
}
