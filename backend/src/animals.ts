// ── Fat Animal character sprites (the !skin system) ──────────────────────────────
// Scans overlay/assets/FatAnimals/ once at startup and builds a manifest the overlay uses
// to animate a player's chosen animal. We use the FIRST skin's NUDE frames per animal (the
// "naked" look — outfits ignored for now) and the per-animal thrown object (Carrot, Banana…).
// Frames are individual PNGs (562×607, smooth art — scales down crisply); each animation is a
// folder of zero-padded frames, sometimes nested (Idle→01-Idle, Jump→01-Jump_Up/02-Jump_Fall…).
import fs from 'fs';
import path from 'path';

const ROOT = path.join(__dirname, '..', '..', 'overlay');
const ANIMALS_DIR = path.join(ROOT, 'assets', 'FatAnimals');

// folder name → logical animation key. Leading "NN-" is stripped first (01-Jump_Up → jump_up).
const ANIM_MAP: Record<string, string> = {
  idle: 'idle', throw: 'throw', walk: 'walk', run: 'run',
  jump_up: 'jumpUp', jump_fall: 'jumpFall', jump_throw: 'jumpThrow',
  hurt: 'hurt', hurt_dizzy: 'hurtDizzy', dead: 'dead',
};

export interface AnimalSkin {
  key: string;                          // 'bunny'
  name: string;                         // 'Bunny'
  frames: Record<string, string[]>;     // logical anim → [web urls]
  thrown: string | null;                // thrown-object url (Carrot, Banana…) or null
}

function canon(folder: string): string {
  return folder.replace(/^\d+[\s_-]+/, '').trim().toLowerCase().replace(/\s+/g, '_');
}
function webUrl(absPath: string): string {
  return encodeURI(path.relative(ROOT, absPath).replace(/\\/g, '/'));
}
function collectFrames(nudeDir: string): Record<string, string[]> {
  const groups: Record<string, string[]> = {};
  (function rec(dir: string) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) rec(full);
      else if (/\.png$/i.test(e.name)) {
        const logical = ANIM_MAP[canon(path.basename(dir))];
        if (logical) (groups[logical] ||= []).push(full);
      }
    }
  })(nudeDir);
  for (const k of Object.keys(groups)) groups[k] = groups[k].sort().map(webUrl);
  return groups;
}

let _cache: AnimalSkin[] | null = null;

/** Scan the FatAnimals folder into the ordered manifest (cached after first call). */
export function getAnimals(): AnimalSkin[] {
  if (_cache) return _cache;
  const out: AnimalSkin[] = [];
  let dirs: string[] = [];
  try { dirs = fs.readdirSync(ANIMALS_DIR).filter((d) => fs.statSync(path.join(ANIMALS_DIR, d)).isDirectory()).sort(); } catch { /* no folder */ }
  for (const d of dirs) {
    const animPng = path.join(ANIMALS_DIR, d, 'Animation PNG');
    if (!fs.existsSync(animPng)) continue;
    const subs = fs.readdirSync(animPng).filter((s) => { try { return fs.statSync(path.join(animPng, s)).isDirectory(); } catch { return false; } });
    const skinDir = subs.find((s) => fs.existsSync(path.join(animPng, s, 'NUDE')));
    if (!skinDir) continue;
    // thrown object = a sibling dir without a NUDE subfolder → its first PNG
    let thrown: string | null = null;
    const thrownDir = subs.find((s) => !fs.existsSync(path.join(animPng, s, 'NUDE')) && !fs.existsSync(path.join(animPng, s, 'OUTFIT')));
    if (thrownDir) {
      const png = fs.readdirSync(path.join(animPng, thrownDir)).find((f) => /\.png$/i.test(f));
      if (png) thrown = webUrl(path.join(animPng, thrownDir, png));
    }
    const key = d.replace(/^FAT\s+ANIMAL\s+/i, '').trim().toLowerCase();
    out.push({
      key,
      name: key.charAt(0).toUpperCase() + key.slice(1),
      frames: collectFrames(path.join(animPng, skinDir, 'NUDE')),
      thrown,
    });
  }
  _cache = out;
  return out;
}

/** 1-based lookup used by `!skinN`. */
export function getAnimalByIndex(n: number): AnimalSkin | undefined {
  const list = getAnimals();
  return (n >= 1 && n <= list.length) ? list[n - 1] : undefined;
}

/** Is `key` a valid animal skin id? */
export function isAnimalKey(key: string): boolean {
  return getAnimals().some((a) => a.key === key);
}
