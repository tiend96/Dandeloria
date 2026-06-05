// ── Editable game config (board + cards + tunables) ──────────────────────────────
// The dashboard edits the BOARD, CARDS, and the live tunables without touching source.
// On startup we load `data/<db>.config.json` (if present) and apply it over the code
// defaults; saving from the dashboard writes the file AND applies it live. Mirrors the DB
// file naming so a dev run (GAME_DB=game.dev.db) keeps a separate config from live.
import fs from 'fs';
import path from 'path';
import { BOARD, applyBoardConfig, getTunables, applyTunables, type Tile } from './game';
import { CARDS, RARITIES, applyCardsConfig, applyRaritiesConfig, type Card, type Rarity } from './cards';

const DATA_DIR = path.join(__dirname, '..', 'data');
const CONFIG_FILE = (process.env.GAME_DB || 'game.db').replace(/\.db$/, '') + '.config.json';
const CONFIG_PATH = path.join(DATA_DIR, CONFIG_FILE);

export interface GameConfig {
  board: Tile[];
  cards: Card[];
  rarities: Record<number, Rarity>;
  tunables: Record<string, number>;
}

/** The live config = whatever's currently applied to BOARD/CARDS/RARITIES + the tunable getters. */
export function getConfig(): GameConfig {
  return {
    board: BOARD.map((t) => ({ ...t })),
    cards: CARDS.map((c) => ({ ...c, effect: { ...c.effect } })),
    rarities: Object.fromEntries(Object.entries(RARITIES).map(([k, v]) => [k, { ...v }])) as Record<number, Rarity>,
    tunables: getTunables(),
  };
}

function writeToDisk(): void {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(getConfig(), null, 2));
}

/** Apply `data/<db>.config.json` over the code defaults at startup (or seed it if absent). */
export function loadConfig(): void {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      if (Array.isArray(raw.board) && raw.board.length) applyBoardConfig(raw.board);
      if (Array.isArray(raw.cards) && raw.cards.length) applyCardsConfig(raw.cards);
      if (raw.rarities && typeof raw.rarities === 'object') applyRaritiesConfig(raw.rarities);
      if (raw.tunables && typeof raw.tunables === 'object') applyTunables(raw.tunables);
      console.log(`[CONFIG] Loaded ${CONFIG_FILE} (${BOARD.length} tiles, ${CARDS.length} cards)`);
    } else {
      writeToDisk(); // seed from code defaults so the dashboard has something to edit
      console.log(`[CONFIG] Seeded ${CONFIG_FILE} from code defaults`);
    }
  } catch (e) {
    console.error('[CONFIG] load failed (using code defaults):', e);
  }
}

// ── Mutators used by the dashboard API (apply live + persist) ────────────────────
export function setBoard(tiles: Tile[]): void { applyBoardConfig(tiles); writeToDisk(); }
export function setCards(cards: Card[]): void { applyCardsConfig(cards); writeToDisk(); }
export function setRarities(r: Record<string, number | Partial<Rarity>>): void { applyRaritiesConfig(r); writeToDisk(); }
export function setTunables(t: Record<string, number>): void { applyTunables(t); writeToDisk(); }
