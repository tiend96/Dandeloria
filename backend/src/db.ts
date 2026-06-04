import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import { DAILY_DICE, DICE_CAP, JACKPOT_MIN } from './game';

const DATA_DIR = path.join(__dirname, '..', 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

// Which SQLite file to use. `npm start` (live stream) → game.db (the REAL player DB to
// back up). `npm run dev` sets GAME_DB=game.dev.db → a throwaway dev DB, so working on the
// next version never touches real players. Override with any GAME_DB value if you want.
const DB_FILE = process.env.GAME_DB || 'game.db';
const DB_PATH = path.join(DATA_DIR, DB_FILE);
console.log(`🗄️  Database: ${DB_FILE}${DB_FILE === 'game.db' ? '  (REAL — back this up!)' : '  (dev/test)'}`);

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS viewers (
    twitch_id       TEXT PRIMARY KEY,
    username        TEXT NOT NULL,
    display_name    TEXT NOT NULL,
    profile_image   TEXT,
    coins           INTEGER DEFAULT 0,
    weekly_coins    INTEGER DEFAULT 0,
    total_tiles     INTEGER DEFAULT 0,
    laps            INTEGER DEFAULT 0,
    position        INTEGER DEFAULT 0,
    daily_dice      INTEGER DEFAULT 3,
    watch_dice      INTEGER DEFAULT 0,
    skip_next       INTEGER DEFAULT 0,
    watch_minutes   INTEGER DEFAULT 0,
    lifetime_earned INTEGER DEFAULT 0,
    dice_used       INTEGER DEFAULT 0,
    welcome_dice    INTEGER DEFAULT 0,
    welcomed        INTEGER DEFAULT 0,
    created_at      TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS auth_tokens (
    id            INTEGER PRIMARY KEY CHECK (id = 1),
    access_token  TEXT NOT NULL,
    refresh_token TEXT NOT NULL,
    expires_in    INTEGER,
    updated_at    TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS viewer_cards (
    twitch_id  TEXT NOT NULL,
    card_id    TEXT NOT NULL,
    count      INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (twitch_id, card_id)
  );

  CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE TABLE IF NOT EXISTS houses (
    tile_id      INTEGER PRIMARY KEY,
    owner_id     TEXT NOT NULL,
    owner_name   TEXT NOT NULL,
    owner_image  TEXT,
    built_at     TEXT DEFAULT (datetime('now'))
  );
`);

// ── Migrations ─────────────────────────────────────────────────────────────
// CREATE TABLE IF NOT EXISTS does not add columns to an existing game.db, so add
// the two dice buckets here for databases created before the split. (The old
// single `dice_available` column, if present, is left in place but unused.)
const viewerCols = new Set(
  (db.prepare(`PRAGMA table_info(viewers)`).all() as { name: string }[]).map((c) => c.name),
);
if (!viewerCols.has('daily_dice')) {
  db.exec(`ALTER TABLE viewers ADD COLUMN daily_dice INTEGER NOT NULL DEFAULT 3`);
}
if (!viewerCols.has('watch_dice')) {
  db.exec(`ALTER TABLE viewers ADD COLUMN watch_dice INTEGER NOT NULL DEFAULT 0`);
}
// All-time leaderboard stats (never reset by the season): total money earned + dice used.
if (!viewerCols.has('lifetime_earned')) {
  db.exec(`ALTER TABLE viewers ADD COLUMN lifetime_earned INTEGER NOT NULL DEFAULT 0`);
}
if (!viewerCols.has('dice_used')) {
  db.exec(`ALTER TABLE viewers ADD COLUMN dice_used INTEGER NOT NULL DEFAULT 0`);
}
// One-time first-timer welcome: a separate dice bucket (ignores the cap) + a "have they
// been welcomed yet" flag.
if (!viewerCols.has('welcome_dice')) {
  db.exec(`ALTER TABLE viewers ADD COLUMN welcome_dice INTEGER NOT NULL DEFAULT 0`);
}
if (!viewerCols.has('welcomed')) {
  db.exec(`ALTER TABLE viewers ADD COLUMN welcomed INTEGER NOT NULL DEFAULT 0`);
  // Players who already exist (have rolled / moved) must NOT be retro-welcomed — that
  // would hand them the bag AND teleport them to START. Only truly-new viewers get it.
  db.exec(`UPDATE viewers SET welcomed = 1 WHERE total_tiles > 0 OR position > 0 OR laps > 0`);
}

export interface Viewer {
  twitch_id: string;
  username: string;
  display_name: string;
  profile_image: string | null;
  coins: number;
  weekly_coins: number;
  total_tiles: number;
  laps: number;
  position: number;
  daily_dice: number;
  watch_dice: number;
  skip_next: number;
  watch_minutes: number;
  lifetime_earned: number;
  dice_used: number;
  welcome_dice: number;
  welcomed: number;
}

const stmts = {
  upsertViewer: db.prepare(`
    INSERT INTO viewers (twitch_id, username, display_name, profile_image)
    VALUES (@twitch_id, @username, @display_name, @profile_image)
    ON CONFLICT(twitch_id) DO UPDATE SET
      username = excluded.username,
      display_name = excluded.display_name,
      -- keep the existing avatar if the incoming one is missing/blank (a failed fetch
      -- passes '' which is not NULL, so COALESCE alone would wipe a good avatar).
      profile_image = COALESCE(NULLIF(excluded.profile_image, ''), profile_image)
  `),

  getViewer: db.prepare(`SELECT * FROM viewers WHERE twitch_id = ?`),

  updateViewer: db.prepare(`
    UPDATE viewers SET
      coins          = @coins,
      weekly_coins   = @weekly_coins,
      total_tiles    = @total_tiles,
      laps           = @laps,
      position       = @position,
      daily_dice     = @daily_dice,
      watch_dice     = @watch_dice,
      welcome_dice   = @welcome_dice,
      skip_next      = @skip_next
    WHERE twitch_id = @twitch_id
  `),

  // One-time first-timer welcome: stamp the bag + flag + park them on START.
  grantWelcome: db.prepare(
    `UPDATE viewers SET welcome_dice = @dice, welcomed = 1, position = 0 WHERE twitch_id = @twitch_id`,
  ),

  // Daily grant: accumulates +DAILY_DICE per day, capped per bucket.
  grantDailyDice: db.prepare(`UPDATE viewers SET daily_dice = MIN(daily_dice + ${DAILY_DICE}, ${DICE_CAP})`),

  // Season (weekly) reset: wipe the coin leaderboard AND zero every dice bucket.
  resetSeason: db.prepare(`UPDATE viewers SET weekly_coins = 0, coins = 0, daily_dice = 0, watch_dice = 0, welcome_dice = 0`),

  addWatchMinutes: db.prepare(`
    UPDATE viewers SET watch_minutes = watch_minutes + @minutes WHERE twitch_id = @twitch_id
  `),

  addWatchDice: db.prepare(`
    UPDATE viewers SET watch_dice = MIN(watch_dice + @amount, ${DICE_CAP}) WHERE twitch_id = @twitch_id
  `),

  getAllViewers: db.prepare(`SELECT * FROM viewers`),

  weeklyLeaderboard: db.prepare(`
    SELECT twitch_id, display_name, profile_image, weekly_coins
    FROM viewers
    ORDER BY weekly_coins DESC
    LIMIT 10
  `),

  allTimeMoneyLeaderboard: db.prepare(`
    SELECT twitch_id, display_name, profile_image, lifetime_earned
    FROM viewers
    ORDER BY lifetime_earned DESC
    LIMIT 10
  `),

  allTimeDiceLeaderboard: db.prepare(`
    SELECT twitch_id, display_name, profile_image, dice_used
    FROM viewers
    ORDER BY dice_used DESC
    LIMIT 10
  `),

  addRollStats: db.prepare(`
    UPDATE viewers SET lifetime_earned = lifetime_earned + @earned, dice_used = dice_used + @dice
    WHERE twitch_id = @twitch_id
  `),

  saveTokens: db.prepare(`
    INSERT INTO auth_tokens (id, access_token, refresh_token, expires_in)
    VALUES (1, @access_token, @refresh_token, @expires_in)
    ON CONFLICT(id) DO UPDATE SET
      access_token  = excluded.access_token,
      refresh_token = excluded.refresh_token,
      expires_in    = excluded.expires_in,
      updated_at    = datetime('now')
  `),

  getTokens: db.prepare(`SELECT * FROM auth_tokens WHERE id = 1`),
};

export function getOrCreateViewer(
  twitchId: string,
  username: string,
  displayName: string,
  profileImage: string | null,
): Viewer {
  stmts.upsertViewer.run({
    twitch_id: twitchId,
    username,
    display_name: displayName,
    profile_image: profileImage,
  });
  return stmts.getViewer.get(twitchId) as Viewer;
}

export function getViewer(twitchId: string): Viewer | undefined {
  return stmts.getViewer.get(twitchId) as Viewer | undefined;
}

export function updateViewerState(
  twitchId: string,
  fields: Pick<Viewer, 'coins' | 'weekly_coins' | 'total_tiles' | 'laps' | 'position' | 'daily_dice' | 'watch_dice' | 'welcome_dice' | 'skip_next'>,
): void {
  stmts.updateViewer.run({ twitch_id: twitchId, ...fields });
}

/** One-time first-timer welcome: grant the bag, set the flag, park them on START. */
export function grantWelcome(twitchId: string, dice: number): void {
  stmts.grantWelcome.run({ twitch_id: twitchId, dice });
}

export function grantDailyDice(): void {
  stmts.grantDailyDice.run();
}

export function resetDiceByUsername(username: string): boolean {
  const result = db.prepare(
    `UPDATE viewers SET daily_dice = ${DAILY_DICE} WHERE LOWER(username) = LOWER(?)`
  ).run(username.trim());
  return result.changes > 0;
}

export function resetSeason(): void {
  stmts.resetSeason.run();
  resetJackpotPot(); // fresh season → fresh pot
}

export function addWatchMinutes(twitchId: string, minutes: number): void {
  stmts.addWatchMinutes.run({ twitch_id: twitchId, minutes });
}

export function addWatchDice(twitchId: string, amount: number): void {
  stmts.addWatchDice.run({ twitch_id: twitchId, amount });
}

/** Add (or subtract, with negative delta) coins for a viewer; clamps at 0. Used by PvP duels. */
export function adjustCoins(twitchId: string, delta: number): void {
  db.prepare(
    `UPDATE viewers SET coins = MAX(0, coins + @delta), weekly_coins = MAX(0, weekly_coins + @delta) WHERE twitch_id = @twitch_id`
  ).run({ twitch_id: twitchId, delta });
}

export function getAllViewers(): Viewer[] {
  return stmts.getAllViewers.all() as Viewer[];
}

export function getWeeklyLeaderboard() {
  return stmts.weeklyLeaderboard.all();
}

export function getAllTimeMoneyLeaderboard() {
  return stmts.allTimeMoneyLeaderboard.all();
}

export function getAllTimeDiceLeaderboard() {
  return stmts.allTimeDiceLeaderboard.all();
}

/** Bump a viewer's all-time stats after a roll: money earned this roll + dice used. */
export function addRollStats(twitchId: string, earned: number, diceUsed: number): void {
  stmts.addRollStats.run({
    twitch_id: twitchId,
    earned: Math.max(0, Math.round(earned)),
    dice: Math.max(0, Math.round(diceUsed)),
  });
}

export function saveTokens(accessToken: string, refreshToken: string, expiresIn: number): void {
  stmts.saveTokens.run({ access_token: accessToken, refresh_token: refreshToken, expires_in: expiresIn });
}

export function getStoredTokens(): { access_token: string; refresh_token: string } | undefined {
  return stmts.getTokens.get() as { access_token: string; refresh_token: string } | undefined;
}

// ── Cards ─────────────────────────────────────────────────────────────────────

const cardStmts = {
  getCount: db.prepare(`SELECT count FROM viewer_cards WHERE twitch_id = ? AND card_id = ?`),
  upsert: db.prepare(`
    INSERT INTO viewer_cards (twitch_id, card_id, count) VALUES (?, ?, 1)
    ON CONFLICT(twitch_id, card_id) DO UPDATE SET count = count + 1
  `),
  allForViewer: db.prepare(`SELECT card_id, count FROM viewer_cards WHERE twitch_id = ?`),
};

/** Record a pulled card; returns the new total count and whether it was a first-time obtain. */
export function recordCardPull(twitchId: string, cardId: string): { count: number; isNew: boolean } {
  const existing = cardStmts.getCount.get(twitchId, cardId) as { count: number } | undefined;
  const isNew = !existing;
  cardStmts.upsert.run(twitchId, cardId);
  const after = cardStmts.getCount.get(twitchId, cardId) as { count: number };
  return { count: after.count, isNew };
}

/** card_id → owned count for a viewer (only cards they own appear). */
export function getViewerCardCounts(twitchId: string): Record<string, number> {
  const rows = cardStmts.allForViewer.all(twitchId) as { card_id: string; count: number }[];
  const map: Record<string, number> = {};
  for (const r of rows) map[r.card_id] = r.count;
  return map;
}

// ── Houses (House Rent tiles — ownership keyed by board tile id) ───────────────

export interface House {
  tile_id: number;
  owner_id: string;
  owner_name: string;
  owner_image: string | null;
  built_at: string;
}

const houseStmts = {
  get: db.prepare(`SELECT * FROM houses WHERE tile_id = ?`),
  all: db.prepare(`SELECT * FROM houses`),
  set: db.prepare(`
    INSERT INTO houses (tile_id, owner_id, owner_name, owner_image)
    VALUES (@tile_id, @owner_id, @owner_name, @owner_image)
    ON CONFLICT(tile_id) DO UPDATE SET
      owner_id    = excluded.owner_id,
      owner_name  = excluded.owner_name,
      owner_image = excluded.owner_image,
      built_at    = datetime('now')
  `),
};

export function getHouse(tileId: number): House | undefined {
  return houseStmts.get.get(tileId) as House | undefined;
}

export function getAllHouses(): House[] {
  return houseStmts.all.all() as House[];
}

/** Build or transfer a house on a tile to a new owner. */
export function setHouseOwner(tileId: number, ownerId: string, ownerName: string, ownerImage: string | null): void {
  houseStmts.set.run({ tile_id: tileId, owner_id: ownerId, owner_name: ownerName, owner_image: ownerImage });
}

export function clearAllHouses(): void {
  db.prepare(`DELETE FROM houses`).run();
}

// ── Meta (small key/value store, e.g. last daily-grant day) ───────────────────
export function getMeta(key: string): string | undefined {
  const row = db.prepare(`SELECT value FROM meta WHERE key = ?`).get(key) as { value: string } | undefined;
  return row?.value;
}
export function setMeta(key: string, value: string): void {
  db.prepare(`INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, value);
}

// ── Jackpot pot (hidden; floors at JACKPOT_MIN, grows from taxes, won whole) ─────
export function getJackpotPot(): number {
  const v = getMeta('jackpot_pot');
  const n = v ? parseInt(v, 10) : NaN;
  return Number.isFinite(n) ? Math.max(JACKPOT_MIN, n) : JACKPOT_MIN;
}
/** Add coins to the pot (tax feed); returns the new pot total. */
export function addToJackpotPot(amount: number): number {
  const next = getJackpotPot() + Math.max(0, Math.round(amount));
  setMeta('jackpot_pot', String(next));
  return next;
}
/** Reseed the pot to the floor (after a win, or on a season reset). */
export function resetJackpotPot(): void {
  setMeta('jackpot_pot', String(JACKPOT_MIN));
}

/** Delete every card owned by the viewer(s) matching this username. */
export function clearCardsByUsername(username: string): boolean {
  const result = db.prepare(
    `DELETE FROM viewer_cards WHERE twitch_id IN (SELECT twitch_id FROM viewers WHERE LOWER(username) = LOWER(?))`
  ).run(username.trim());
  return result.changes > 0;
}

/** Wipe ALL players: every viewer + their cards + their houses. Leaves auth tokens and meta intact. */
export function wipeAllUsers(): number {
  const tx = db.transaction(() => {
    db.prepare(`DELETE FROM viewer_cards`).run();
    db.prepare(`DELETE FROM houses`).run();
    return db.prepare(`DELETE FROM viewers`).run().changes;
  });
  return tx();
}

export default db;
