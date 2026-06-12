export type TileType = 'start' | 'coin' | 'tax' | 'tax-percent' | 'bonus' | 'skip' | 'roll-again' | 'gamble' | 'booster' | 'duel' | 'house' | 'cafe' | 'jackpot';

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
  { id: 11, type: 'tax-percent',label: '-25%',     color: '#DDA9C0', shadowColor: '#B0809A' },
  { id: 12, type: 'jackpot',    label: '💰',       color: '#F0D88C', shadowColor: '#D2B85E' },
  { id: 13, type: 'duel',       label: '⚔️',       color: '#E3ABC0', shadowColor: '#BF839A' },
  { id: 14, type: 'tax',        label: '-45',      color: '#E6C5D5', shadowColor: '#BE93A7', coins: -45 },
  { id: 15, type: 'roll-again', label: '🎲 +1',    color: '#ABD7E8', shadowColor: '#7AADC4' },
  { id: 16, type: 'coin',       label: '+70',      color: '#BFE6DC', shadowColor: '#8FC8BB', coins: 70 },
  { id: 17, type: 'house',      label: '🏠',       color: '#C4CDEE', shadowColor: '#959FD4' },
  { id: 18, type: 'tax',        label: '-35',      color: '#E6C5D5', shadowColor: '#BE93A7', coins: -35 },
  { id: 19, type: 'coin',       label: '+90',      color: '#BFE6DC', shadowColor: '#8FC8BB', coins: 90 },
  { id: 20, type: 'cafe',       label: '☕',       color: '#E8D8B0', shadowColor: '#C2A86E' },
  { id: 21, type: 'house',      label: '🏠',       color: '#C4CDEE', shadowColor: '#959FD4' },
  { id: 22, type: 'bonus',      label: '+120',     color: '#A6DCF0', shadowColor: '#74B4D2', coins: 120 },
  { id: 23, type: 'tax',        label: '-40',      color: '#E6C5D5', shadowColor: '#BE93A7', coins: -40 },
];

export let BOARD_SIZE = BOARD.length; // kept in sync by applyBoardConfig

// Tile center positions (x, y) for a 1380x1080 board area, distributed clockwise around a
// rectangular loop. Regenerated when the board changes size (applyBoardConfig). NOTE: the
// overlay roll uses DOM-measured strip positions and the `!map` builds its own ring layout,
// so this is mainly for buildState/legend completeness.
export function computeTilePositions(n: number): { x: number; y: number }[] {
  const left = 130, right = 1290, top = 110, bottom = 970;
  const wTop = right - left, wRight = bottom - top, wBot = right - left, wLeft = bottom - top;
  const perim = wTop + wRight + wBot + wLeft;
  const pts: { x: number; y: number }[] = [];
  for (let i = 0; i < n; i++) {
    const d = (i / Math.max(1, n)) * perim;
    let x: number, y: number;
    if (d < wTop) { x = left + d; y = top; }
    else if (d < wTop + wRight) { x = right; y = top + (d - wTop); }
    else if (d < wTop + wRight + wBot) { x = right - (d - wTop - wRight); y = bottom; }
    else { x = left; y = bottom - (d - wTop - wRight - wBot); }
    pts.push({ x: Math.round(x), y: Math.round(y) });
  }
  return pts;
}
export let TILE_POSITIONS: { x: number; y: number }[] = computeTilePositions(BOARD_SIZE);

// Replace the whole board (dashboard editor): swap BOARD's contents in place so every
// `import { BOARD }` consumer sees the new tiles, then refresh BOARD_SIZE + TILE_POSITIONS.
// Tile `id` is normalised to the array index (positions/houses/cafes key off the index).
export function applyBoardConfig(tiles: Tile[]): void {
  const fixed = tiles.map((t, i) => ({ ...t, id: i }));
  BOARD.length = 0;
  BOARD.push(...fixed);
  BOARD_SIZE = BOARD.length;
  TILE_POSITIONS = computeTilePositions(BOARD_SIZE);
}

// NOTE: the `let` tunables below are LIVE-editable from the dashboard (config.ts applies them
// at runtime). DAILY_DICE / WATCH_BONUS_INTERVAL_MINUTES / DICE_CAP / DAILY_GRANT_HOUR stay
// `const` — they're baked into SQL / cron schedules at startup, so editing them needs a restart.
export const DAILY_DICE = 3;                     // dice granted each day — accumulates, capped at DICE_CAP
export const WATCH_BONUS_INTERVAL_MINUTES = 30;  // earn 1 bonus die per this many minutes present in chat
export const DICE_CAP = 6;                       // per-bucket cap; daily and watchtime each cap here (12 max held)
export const DAILY_GRANT_HOUR = 10;              // local hour (24h) the daily dice grant lands each day
export let START_SALARY = 100;                   // base salary for completing your FIRST lap
export let SALARY_LAP_BONUS = 25;                // each lap already completed adds this to the salary
export let START_BALANCE = 200;                  // coins a brand-new player starts with (so rent has bite)
export let WELCOME_DICE = 7;                     // one-time first-timer bag (separate bucket, ignores DICE_CAP)

// Salary paid when a player passes START. Escalates with how many laps they've ALREADY
// completed (an all-time, persisted count — so it carries across seasons and rewards
// veterans). `lapsDone` = viewer.laps BEFORE this lap is counted: 0 laps → START_SALARY,
// 1 → +bonus, 2 → +2·bonus, … (uncapped).
export function salaryFor(lapsDone: number): number {
  return START_SALARY + Math.max(0, lapsDone) * SALARY_LAP_BONUS;
}

// Landing EXACTLY on START (a "bullseye") pays this much extra ON TOP of the normal
// salary — a 50% bonus (so it scales with laps too, rather than a flat amount).
export let START_LAND_BONUS = 0.5;

// ── House Rent tiles (4 on the board) ──────────────────────────────────────────
// First visitor builds + owns the house. Owner landing on it collects flat rent.
// A different visitor rolls a die: 1–5 pays HOUSE_RENT_PERCENT of THEIR OWN coins
// to the owner; HOUSE_STEAL_ROLL (6) seizes the house (it's destroyed + rebuilt).
export let HOUSE_RENT_PERCENT = 0.15;            // share of the visitor's own coins paid as rent (rolls 1–5)
export let HOUSE_STEAL_ROLL = 6;                 // die value that steals the house
// Owner landing on their OWN property (house or cafe) gets free dice instead of coins —
// a real reward for owning + visiting your own property (a "Dice ×2" pop).
export let PROPERTY_OWNER_DICE = 2;              // dice granted when you land on your own house/cafe

// ── Percent-tax tile (the `-25%` tile) ──────────────────────────────────────────
// A wealth-scaling tax: takes this share of the player's CURRENT coins (vs the flat
// tax tiles). Hurts the leader, barely touches a broke player → gentle catch-up. Like
// the flat taxes, what's removed feeds the hidden jackpot pot.
export let TAX_PERCENT_SHARE = 0.25;             // share of current coins taken by the `-25%` tile

// ── Cafe tiles (own + toll-on-pass + steal-on-land) ─────────────────────────────
// Landing on an unowned cafe BUILDS + owns it. Whenever a DIFFERENT player's move PASSES
// OVER an owned cafe (not landing — landing steals it), they buy a coffee: CAFE_TOLL_PERCENT
// of the passer's own coins, floored at MIN and capped at CAP (the cap stops a rich passer
// being robbed on an involuntary toll). Landing on someone else's cafe SEIZES it. The owner
// LANDING on their own cafe gets a free die (see PROPERTY_OWNER_DICE).
export let CAFE_TOLL_PERCENT = 0.07;             // share of the passer's coins paid as toll on pass-by
export let CAFE_TOLL_MIN = 5;                    // a pass-by toll is never trivial
export let CAFE_TOLL_CAP = 50;                   // …but never a robbery either (caps an involuntary hit)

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
export let GAMBLE_MIN_GAIN = 40;

// ── Jackpot tile (the 💰 tile) ──────────────────────────────────────────────────
// A hidden pot that starts at JACKPOT_MIN and grows by JACKPOT_TAX_SHARE of every
// tax paid by anyone. Landing on the 💰 tile wins the WHOLE pot, then it reseeds to
// JACKPOT_MIN. (No on-screen pot meter — the size is a surprise on the payout.)
export let JACKPOT_MIN = 250;         // floor / reseed value — a reasonable guaranteed win
export let JACKPOT_TAX_SHARE = 1.0;   // share of each tax loss that feeds the pot (1.0 = all of it)

// ── Duel tile (rival selection) ─────────────────────────────────────────────────
// The duel rival is drawn from the weekly Top-10 with a bias toward the HIGHER ranks
// (rank 1 = most likely). weight[i] = (N − i)^DUEL_RANK_BIAS (i=0 is rank 1):
//   0   = uniform (every rival equally likely)
//   1   = gentle linear lean (default — rank 1 ≈ 18% with 10 rivals, last ≈ 2%)
//   2+  = steeper (top ranks dominate). Keep it modest so it's never ALWAYS the same person.
export let DUEL_RANK_BIAS = 1;

// ── Live-editable tunables (dashboard) ──────────────────────────────────────────
// getTunables() → current values; applyTunables(obj) sets any provided keys. Only the
// `let` knobs above are here (the const ones need a restart). Used by config.ts.
export function getTunables(): Record<string, number> {
  return {
    START_SALARY, SALARY_LAP_BONUS, START_BALANCE, WELCOME_DICE, START_LAND_BONUS,
    HOUSE_RENT_PERCENT, HOUSE_STEAL_ROLL, PROPERTY_OWNER_DICE, TAX_PERCENT_SHARE,
    CAFE_TOLL_PERCENT, CAFE_TOLL_MIN, CAFE_TOLL_CAP, GAMBLE_MIN_GAIN, JACKPOT_MIN, JACKPOT_TAX_SHARE,
    DUEL_RANK_BIAS,
  };
}
export function applyTunables(t: Record<string, number | undefined>): void {
  if (t.START_SALARY != null) START_SALARY = t.START_SALARY;
  if (t.SALARY_LAP_BONUS != null) SALARY_LAP_BONUS = t.SALARY_LAP_BONUS;
  if (t.START_BALANCE != null) START_BALANCE = t.START_BALANCE;
  if (t.WELCOME_DICE != null) WELCOME_DICE = t.WELCOME_DICE;
  if (t.START_LAND_BONUS != null) START_LAND_BONUS = t.START_LAND_BONUS;
  if (t.HOUSE_RENT_PERCENT != null) HOUSE_RENT_PERCENT = t.HOUSE_RENT_PERCENT;
  if (t.HOUSE_STEAL_ROLL != null) HOUSE_STEAL_ROLL = t.HOUSE_STEAL_ROLL;
  if (t.PROPERTY_OWNER_DICE != null) PROPERTY_OWNER_DICE = t.PROPERTY_OWNER_DICE;
  if (t.TAX_PERCENT_SHARE != null) TAX_PERCENT_SHARE = t.TAX_PERCENT_SHARE;
  if (t.CAFE_TOLL_PERCENT != null) CAFE_TOLL_PERCENT = t.CAFE_TOLL_PERCENT;
  if (t.CAFE_TOLL_MIN != null) CAFE_TOLL_MIN = t.CAFE_TOLL_MIN;
  if (t.CAFE_TOLL_CAP != null) CAFE_TOLL_CAP = t.CAFE_TOLL_CAP;
  if (t.GAMBLE_MIN_GAIN != null) GAMBLE_MIN_GAIN = t.GAMBLE_MIN_GAIN;
  if (t.JACKPOT_MIN != null) JACKPOT_MIN = t.JACKPOT_MIN;
  if (t.JACKPOT_TAX_SHARE != null) JACKPOT_TAX_SHARE = t.JACKPOT_TAX_SHARE;
  if (t.DUEL_RANK_BIAS != null) DUEL_RANK_BIAS = Math.max(0, t.DUEL_RANK_BIAS);
}

// Pick an index 0..n-1 from a rank-sorted list (index 0 = rank 1), biased toward the FRONT by
// DUEL_RANK_BIAS. weight[i] = (n − i)^bias → bias 0 = uniform, higher = steeper toward rank 1.
export function pickRankWeightedIndex(n: number): number {
  if (n <= 1) return 0;
  const bias = Math.max(0, DUEL_RANK_BIAS);
  const weights: number[] = [];
  let total = 0;
  for (let i = 0; i < n; i++) { const w = Math.pow(n - i, bias); weights.push(w); total += w; }
  let r = Math.random() * total;
  for (let i = 0; i < n; i++) { r -= weights[i]; if (r < 0) return i; }
  return n - 1;
}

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
    case 'tax-percent':
      // The amount is a share of the player's CURRENT coins, so it's computed in
      // processRoll (needs DB state); this is only the base label.
      return { type: 'tax-percent', message: `Border Tax — ${Math.round(TAX_PERCENT_SHARE * 100)}%` };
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
    case 'cafe':
      // Build/steal (on landing) + toll (on pass-by) all resolve in processRoll; base only.
      return { type: 'cafe', message: `☕ Cafe!` };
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
