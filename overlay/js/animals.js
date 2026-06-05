// ── Fat Animal character sprites (the !skin system) ──────────────────────────────
// Loads the manifest (/api/animals), preloads frames, and animates a player's chosen animal
// by swapping a div's background-image per frame (preloaded → no flicker). One AnimalSprite
// instance per on-screen character (the roll-strip token; the two duelists).

let _ANIMALS = null;                 // manifest array (from /api/animals)
const _ANIMAL_BY_KEY = {};           // key → manifest entry
const _PRELOADED = {};               // url → Image (shared cache so frames load once)
const PLAYER_SKINS = {};             // twitchId → skin key (synced from state + skin-set)

async function loadAnimals() {
  if (_ANIMALS) return _ANIMALS;
  try {
    const r = await fetch('/api/animals');
    const j = await r.json();
    _ANIMALS = j.animals || [];
    _ANIMALS.forEach((a) => { _ANIMAL_BY_KEY[a.key] = a; });
  } catch { _ANIMALS = []; }
  return _ANIMALS;
}
loadAnimals(); // warm the manifest on load

function animalData(key) { return key ? _ANIMAL_BY_KEY[key] || null : null; }
function hasAnimal(key) { return !!animalData(key); }
function preloadFrames(urls) {
  (urls || []).forEach((u) => { if (u && !_PRELOADED[u]) { const im = new Image(); im.src = u; _PRELOADED[u] = im; } });
}
// Warm EVERY frame of a skin (all animations) — call as soon as a player is known to use
// it, so the first clip (jump/throw/hurt/dead) is already cached and never flickers.
function preloadSkin(key) {
  const go = () => { const a = animalData(key); if (a) Object.values(a.frames).forEach((u) => preloadFrames(u)); };
  if (_ANIMALS) go(); else loadAnimals().then(go);
}
// Sync the per-player skin map (from a `state` broadcast's viewer list).
function syncSkins(viewers) {
  for (const k of Object.keys(PLAYER_SKINS)) delete PLAYER_SKINS[k];
  if (!viewers) return;
  Object.values(viewers).forEach((v) => { if (v && v.skin) { PLAYER_SKINS[v.twitchId] = v.skin; preloadSkin(v.skin); } });
}
function skinFor(twitchId, fallback) {
  const k = (fallback != null) ? fallback : PLAYER_SKINS[twitchId];
  return hasAnimal(k) ? k : null;
}

// Frames for a (possibly virtual) animation name. 'jump' = jumpUp + jumpFall concatenated.
function framesFor(a, name) {
  if (!a) return [];
  if (name === 'jump') return [...(a.frames.jumpUp || []), ...(a.frames.jumpFall || [])];
  return (a.frames[name] && a.frames[name].length) ? a.frames[name] : (a.frames.idle || []);
}

// A controller bound to a DOM element (background-image gets swapped each frame).
class AnimalSprite {
  constructor(el) { this.el = el; this.key = null; this.raf = null; this.token = 0; }
  setAnimal(key) {
    this.key = key;
    const a = animalData(key);
    // Warm EVERY animation's frames up front, so the first time a clip plays (jump, throw,
    // hurt, dead…) it doesn't flicker while the browser fetches frames mid-playback.
    if (a) Object.values(a.frames).forEach((urls) => preloadFrames(urls));
  }
  _frame(url) { if (url) this.el.style.backgroundImage = `url("${url}")`; }
  stop() { this.token++; if (this.raf) { clearTimeout(this.raf); this.raf = null; } }
  // Play a named animation. loop:true cycles forever; otherwise resolves when it finishes.
  play(name, opts = {}) {
    const a = animalData(this.key);
    const frames = framesFor(a, name);
    if (!frames.length) return Promise.resolve();
    preloadFrames(frames);
    const fps = opts.fps || 14, loop = !!opts.loop;
    const myToken = ++this.token;
    return new Promise((resolve) => {
      let i = 0;
      const tick = () => {
        if (myToken !== this.token) return;       // superseded by another play()/stop()
        this._frame(frames[i]);
        i++;
        if (i >= frames.length) {
          if (loop) { i = 0; }
          else { this.raf = null; resolve(); return; }
        }
        this.raf = setTimeout(tick, 1000 / fps);
      };
      tick();
    });
  }
  idle() { return this.play('idle', { loop: true, fps: 10 }); }
}
