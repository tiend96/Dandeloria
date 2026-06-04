export type TileType = 'start' | 'coin' | 'tax' | 'bonus' | 'skip' | 'roll-again' | 'gamble' | 'booster' | 'duel' | 'house' | 'jackpot';

export interface Tile {
  id: number;
  type: TileType;
  label: string;
  color: string;
  shadowColor: string;
  coins?: number;    // positive = gain, negative = lose
  salary?: number;  // for start tile only
}

export interface TileEffect {
  type: TileType;
  coins?: number;
  message: string;
}

// Icy crystal-palace palette — all cool-toned (frost blues, icy lavender/blush,
// champagne-gold), distinguished by hue/value PLUS each tile's label/icon:
//   start  champagne · coin  icy mint · tax  frosted blush · bonus  bright sky-cyan
//   house  periwinkle · booster  pale blue (card-pack art) · roll-again (Die +1)  teal
//   gamble  icy lavender · skip  slate frost · jackpot  champagne-gold · duel  cool rose
export const BOARD: Tile[] = [
  { id: 0,  type: 'start',      label: 'START',    color: '#EDE2C4', shadowColor: '#CFC094', salary: 100 },
  { id: 1,  type: 'coin',       label: '+50',      color: '#BFE6DC', shadowColor: '#8FC8BB', coins: 50 },
  { id: 2,  type: 'tax',        label: '-30',      color: '#E6C5D5', shadowColor: '#BE93A7', coins: -30 },
  { id: 3,  type: 'house',      label: '🏠',       color: '#C4CDEE', shadowColor: '#959FD4' },
  { id: 4,  type: 'bonus',      label: '+150',     color: '#A6DCF0', shadowColor: '#74B4D2', coins: 150 },
  { id: 5,  type: 'booster',    label: '🎴',       color: '#CDE7FF', shadowColor: '#9BC4E8' },
  { id: 6,  type: 'coin',       label: '+40',      color: '#BFE6DC', shadowColor: '#8FC8BB', coins: 40 },
  { id: 7,  type: 'tax',        label: '-50',      color: '#E6C5D5', shadowColor: '#BE93A7', coins: -50 },
  { id: 8,  type: 'roll-again', label: '🎲 +1',    color: '#ABD7E8', shadowColor: '#7AADC4' },
  { id: 9,  type: 'house',      label: '🏠',       color: '#C4CDEE', shadowColor: '#959FD4' },
  { id: 10, type: 'gamble',     label: '?',        color: '#D4C5F0', shadowColor: '#AB92D6' },
  { id: 11, type: 'skip',       label: 'SKIP',     color: '#BEC8D8', shadowColor: '#929EB2' },
  { id: 12, type: 'jackpot',    label: '💰',       color: '#F0D88C', shadowColor: '#D2B85E' },
  { id: 13, type: 'duel',       label: '⚔️',       color: '#E3ABC0', shadowColor: '#BF839A' },
  { id: 14, type: 'tax',        label: '-45',      color: '#E6C5D5', shadowColor: '#BE93A7', coins: -45 },
  { id: 15, type: 'roll-again', label: '🎲 +1',    color: '#ABD7E8', shadowColor: '#7AADC4' },
  { id: 16, type: 'booster',    label: '🎴',       color: '#CDE7FF', shadowColor: '#9BC4E8' },
  { id: 17, type: 'house',      label: '🏠',       color: '#C4CDEE', shadowColor: '#959FD4' },
  { id: 18, type: 'tax',        label: '-35',      color: '#E6C5D5', shadowColor: '#BE93A7', coins: -35 },
  { id: 19, type: 'coin',       label: '+90',      color: '#BFE6DC', shadowColor: '#8FC8BB', coins: 90 },
  { id: 20, type: 'skip',       label: 'SKIP',     color: '#BEC8D8', shadowColor: '#929EB2' },
  { id: 21, type: 'house',      label: '🏠',       color: '#C4CDEE', shadowColor: '#959FD4' },
  { id: 22, type: 'bonus',      label: '+120',     color: '#A6DCF0', shadowColor: '#74B4D2', coins: 120 },
  { id: 23, type: 'tax',        label: '-40',      color: '#E6C5D5', shadowColor: '#BE93A7', coins: -40 },
];

export const BOARD_SIZE = BOARD.length; // 24

// Tile center positions (x, y) for a 1380x1080 board area (used by the overlay too)
// Rectangular loop: top row → right col → bottom row → left col
export const TILE_POSITIONS: { x: number; y: number }[] = [
  // Top row (0-7): left → right, y=110
  { x: 130, y: 110 }, { x: 300, y: 110 }, { x: 470, y: 110 }, { x: 640, y: 110 },
  { x: 810, y: 110 }, { x: 980, y: 110 }, { x: 1150, y: 110 }, { x: 1290, y: 110 },
  // Right col (8-11): top → bottom, x=1290
  { x: 1290, y: 288 }, { x: 1290, y: 466 }, { x: 1290, y: 644 }, { x: 1290, y: 822 },
  // Bottom row (12-19): right → left, y=970
  { x: 1290, y: 970 }, { x: 1150, y: 970 }, { x: 980, y: 970 }, { x: 810, y: 970 },
  { x: 640, y: 970 }, { x: 470, y: 970 }, { x: 300, y: 970 }, { x: 130, y: 970 },
  // Left col (20-23): bottom → top, x=130
  { x: 130, y: 822 }, { x: 130, y: 644 }, { x: 130, y: 466 }, { x: 130, y: 288 },
];

export const DAILY_DICE = 3;                     // dice granted each day — accumulates, capped at DICE_CAP
export const WATCH_BONUS_INTERVAL_MINUTES = 30;  // earn 1 bonus die per this many minutes present in chat
export const DICE_CAP = 6;                       // per-bucket cap; daily and watchtime each cap here (12 max held)
export const DAILY_GRANT_HOUR = 10;              // local hour (24h) the daily dice grant lands each day
export const START_SALARY = 100;
export const WELCOME_DICE = 7;                   // one-time first-timer bag (separate bucket, ignores DICE_CAP)

// ── House Rent tiles (4 on the board) ──────────────────────────────────────────
// First visitor builds + owns the house. Owner landing on it collects flat rent.
// A different visitor rolls a die: 1–5 pays HOUSE_RENT_PERCENT of THEIR OWN coins
// to the owner; HOUSE_STEAL_ROLL (6) seizes the house (it's destroyed + rebuilt).
export const HOUSE_RENT_PERCENT = 0.15;          // share of the visitor's own coins paid as rent (rolls 1–5)
export const HOUSE_OWNER_RENT = 50;              // flat coins the owner collects on their own house
export const HOUSE_STEAL_ROLL = 6;               // die value that steals the house

// ── Gamble tile (the `?` tile) ─────────────────────────────────────────────────
// On landing, a SECOND die is rolled; the outcome is that share of the player's
// CURRENT coins. The losses (50+20+10) exactly equal the gains (10+20+50) → a
// fair, neutral-EV gamble with big swings both ways and no dead "nothing" face.
export const GAMBLE_OUTCOMES: Record<number, number> = {
  1: -0.50, // bust
  2: -0.20,
  3: -0.10,
  4: 0.10,
  5: 0.20,
  6: 0.50,  // jackpot
};
// A win is never trivial — broke players still get at least this flat payout on a
// 4/5/6 (also a gentle catch-up for trailing players). Losses just clamp at 0.
export const GAMBLE_MIN_GAIN = 40;

// ── Jackpot tile (the 💰 tile) ──────────────────────────────────────────────────
// A hidden pot that starts at JACKPOT_MIN and grows by JACKPOT_TAX_SHARE of every
// tax paid by anyone. Landing on the 💰 tile wins the WHOLE pot, then it reseeds to
// JACKPOT_MIN. (No on-screen pot meter — the size is a surprise on the payout.)
export const JACKPOT_MIN = 250;       // floor / reseed value — a reasonable guaranteed win
export const JACKPOT_TAX_SHARE = 1.0; // share of each tax loss that feeds the pot (1.0 = all of it)

export function rollDice(): number {
  return Math.floor(Math.random() * 6) + 1;
}

export function advancePosition(currentPos: number, steps: number): {
  newPos: number;
  passedStart: boolean;
  lapsGained: number;
} {
  const raw = currentPos + steps;
  const newPos = raw % BOARD_SIZE;
  const lapsGained = Math.floor(raw / BOARD_SIZE);
  return { newPos, passedStart: lapsGained > 0, lapsGained };
}

export function resolveTileEffect(tile: Tile): TileEffect {
  switch (tile.type) {
    case 'start':
      return { type: 'start', message: `Passed START — collected ${START_SALARY} salary!` };
    case 'coin':
      return { type: 'coin', coins: tile.coins!, message: `+${tile.coins} coins!` };
    case 'tax':
      return { type: 'tax', coins: tile.coins!, message: `Tax time! ${tile.coins} coins` };
    case 'bonus':
      return { type: 'bonus', coins: tile.coins!, message: `BONUS! +${tile.coins} coins!` };
    case 'skip':
      return { type: 'skip', message: `Skipped! Miss your next turn.` };
    case 'roll-again':
      return { type: 'roll-again', message: `🎲 +1 Die — roll again!` };
    case 'booster':
      return { type: 'booster', message: `🎴 Card Booster!` };
    case 'duel':
      return { type: 'duel', message: `⚔️ Duel!` };
    case 'house':
      // Ownership/rent/steal is resolved in processRoll (needs DB state); this is the base.
      return { type: 'house', message: `🏠 House!` };
    case 'gamble':
      // The win/loss (% of the player's coins) is rolled in processRoll; this is the base.
      return { type: 'gamble', message: `🎲 Gamble!` };
    case 'jackpot':
      // The payout (the whole hidden pot) is read from the DB in processRoll; base only.
      return { type: 'jackpot', message: `💰 JACKPOT!` };
    default:
      return { type: tile.type, message: '' };
  }
}
