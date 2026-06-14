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

  -- The PERMANENT collection (every card ever pulled). The usable inventory above
  -- (viewer_cards) wipes on the weekly season reset + decrements on use; this set never
  -- does — it backs the !collection book + % completion. Membership only (no count).
  CREATE TABLE IF NOT EXISTS viewer_collection (
    twitch_id  TEXT NOT NULL,
    card_id    TEXT NOT NULL,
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
    level        INTEGER NOT NULL DEFAULT 1,
    progress     INTEGER NOT NULL DEFAULT 0,
    built_at     TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS cafes (
    tile_id      INTEGER PRIMARY KEY,
    owner_id     TEXT NOT NULL,
    owner_name   TEXT NOT NULL,
    owner_image  TEXT,
    level        INTEGER NOT NULL DEFAULT 1,
    progress     INTEGER NOT NULL DEFAULT 0,
    built_at     TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS events (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    ts           TEXT DEFAULT (datetime('now')),
    twitch_id    TEXT,
    display_name TEXT,
    type         TEXT NOT NULL,   -- 'roll' | 'duel' | 'house' | 'cafe' | 'jackpot' | 'admin' | …
    summary      TEXT NOT NULL,   -- human-readable one-liner for the dashboard log
    detail       TEXT             -- optional JSON for drill-down
  );
  CREATE INDEX IF NOT EXISTS idx_events_id ON events(id DESC);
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
// Watchtime-die progress toward the NEXT bonus die (0…WATCH_BONUS_INTERVAL_MINUTES) plus
// the timestamp of the last 5-min poll that counted the viewer present. Together they let
// `!dice` show a live "~N min to next die" (interpolating between polls) and make the
// award itself survive restarts.
if (!viewerCols.has('watch_progress_minutes')) {
  db.exec(`ALTER TABLE viewers ADD COLUMN watch_progress_minutes INTEGER NOT NULL DEFAULT 0`);
}
if (!viewerCols.has('last_watch_poll_at')) {
  db.exec(`ALTER TABLE viewers ADD COLUMN last_watch_poll_at TEXT`);
}
// Chosen character skin (a Fat Animal key like 'bunny'). NULL = no animal → profile pic only.
if (!viewerCols.has('skin')) {
  db.exec(`ALTER TABLE viewers ADD COLUMN skin TEXT`);
}

// Property leveling: houses/cafes upgrade by USE (rent/toll collected + the owner visiting).
// `level` (1..PROPERTY_MAX_LEVEL) raises the rent/toll; `progress` is the count toward the
// next level (resets to 0 on level-up AND on a steal — a steal inherits the level, not the
// partial bar). Added to pre-existing house/cafe tables here (CREATE TABLE doesn't migrate).
for (const tbl of ['houses', 'cafes'] as const) {
  const cols = new Set(
    (db.prepare(`PRAGMA table_info(${tbl})`).all() as { name: string }[]).map((c) => c.name),
  );
  if (!cols.has('level'))    db.exec(`ALTER TABLE ${tbl} ADD COLUMN level INTEGER NOT NULL DEFAULT 1`);
  if (!cols.has('progress')) db.exec(`ALTER TABLE ${tbl} ADD COLUMN progress INTEGER NOT NULL DEFAULT 0`);
}

// One-time backfill: seed the permanent collection from whatever cards players currently hold,
// so existing DBs don't lose their collection book the first time the weekly reset wipes the
// inventory. Only runs while the collection is still empty (recordCardPull populates it after).
if ((db.prepare(`SELECT COUNT(*) AS n FROM viewer_collection`).get() as { n: number }).n === 0) {
  db.exec(`INSERT OR IGNORE INTO viewer_collection (twitch_id, card_id) SELECT twitch_id, card_id FROM viewer_cards`);
}

export interface Viewer {
  skin: string | null;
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
  watch_progress_minutes: number;
  last_watch_poll_at: string | null;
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

  // One-time first-timer welcome: stamp the bag + flag + park them on START + a starting
  // balance (so House Rent — a % of the visitor's own coins — actually has bite day one).
  grantWelcome: db.prepare(
    `UPDATE viewers SET welcome_dice = @dice, welcomed = 1, position = 0, coins = @balance, weekly_coins = @balance WHERE twitch_id = @twitch_id`,
  ),

  // Daily grant: accumulates +DAILY_DICE per day, capped per bucket.
  grantDailyDice: db.prepare(`UPDATE viewers SET daily_dice = MIN(daily_dice + ${DAILY_DICE}, ${DICE_CAP})`),

  // Season (weekly) reset: wipe the coin leaderboard AND zero every dice bucket, AND re-arm the
  // first-timer welcome (`welcomed = 0`) so EVERY player — old ones too — gets the welcome again on
  // their FIRST roll of the new week: the 7-die welcome bag + a welcome pack + parked on START with
  // the starting balance. Combined with the +DAILY_DICE startup grant → 3 daily + 7 welcome, watch 0.
  resetSeason: db.prepare(`UPDATE viewers SET weekly_coins = 0, coins = 0, daily_dice = 0, watch_dice = 0, welcome_dice = 0, welcomed = 0, laps = 0`),

  addWatchMinutes: db.prepare(`
    UPDATE viewers SET watch_minutes = watch_minutes + @minutes WHERE twitch_id = @twitch_id
  `),

  addWatchDice: db.prepare(`
    UPDATE viewers SET watch_dice = MIN(watch_dice + @amount, ${DICE_CAP}) WHERE twitch_id = @twitch_id
  `),

  // Watchtime-die progress: set the accumulated minutes + stamp the last poll time.
  setWatchProgress: db.prepare(`
    UPDATE viewers SET watch_progress_minutes = @minutes, last_watch_poll_at = @at WHERE twitch_id = @twitch_id
  `),

  // Competition rank on this week's money board (1 = top). Counts players strictly above.
  weeklyRank: db.prepare(`
    SELECT COUNT(*) + 1 AS rank FROM viewers
    WHERE weekly_coins > (SELECT weekly_coins FROM viewers WHERE twitch_id = @twitch_id)
  `),
  playerCount: db.prepare(`SELECT COUNT(*) AS n FROM viewers`),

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

/** Resolve a viewer by login username OR display name (case-insensitive). Used by the
 *  targeted `!rank <name>` / `!dice <name>` commands. Returns undefined if no such player. */
export function getViewerByName(name: string): Viewer | undefined {
  const n = name.trim().replace(/^@/, ''); // tolerate a leading @ from "@name" mentions
  if (!n) return undefined;
  return db.prepare(
    `SELECT * FROM viewers WHERE LOWER(username) = LOWER(?) OR LOWER(display_name) = LOWER(?) LIMIT 1`
  ).get(n, n) as Viewer | undefined;
}

/** Set (or clear with null) a viewer's chosen character skin. */
export function setViewerSkin(twitchId: string, skin: string | null): void {
  db.prepare(`UPDATE viewers SET skin = @skin WHERE twitch_id = @twitch_id`).run({ twitch_id: twitchId, skin });
}

export function updateViewerState(
  twitchId: string,
  fields: Pick<Viewer, 'coins' | 'weekly_coins' | 'total_tiles' | 'laps' | 'position' | 'daily_dice' | 'watch_dice' | 'welcome_dice' | 'skip_next'>,
): void {
  stmts.updateViewer.run({ twitch_id: twitchId, ...fields });
}

/** One-time first-timer welcome: grant the bag, set the flag, park them on START, and
 *  seed their starting balance. */
export function grantWelcome(twitchId: string, dice: number, balance: number): void {
  stmts.grantWelcome.run({ twitch_id: twitchId, dice, balance });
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
  // Monday-10am season wipe. stmts.resetSeason zeros every viewer's weekly + all-time coins
  // and all three dice buckets and re-arms the welcome. A fresh season ALSO puts every
  // property back on the market (houses + cafes demolished) and wipes the usable card
  // INVENTORY (viewer_cards) so cards are earned anew each week — but the permanent
  // COLLECTION (viewer_collection, the !collection book / % completion) is left intact.
  // Wrapped in one transaction so a crash mid-reset can't leave a half-wiped season behind.
  db.transaction(() => {
    stmts.resetSeason.run();
    db.prepare(`DELETE FROM viewer_cards`).run(); // usable inventory → wiped (collection kept)
    clearAllHouses();
    clearAllCafes();
  })();
  resetJackpotPot(); // fresh season → fresh pot
}

export function addWatchMinutes(twitchId: string, minutes: number): void {
  stmts.addWatchMinutes.run({ twitch_id: twitchId, minutes });
}

export function addWatchDice(twitchId: string, amount: number): void {
  stmts.addWatchDice.run({ twitch_id: twitchId, amount });
}

/** Persist watchtime-die progress (minutes toward the next die) + the poll timestamp. */
export function setWatchProgress(twitchId: string, minutes: number, at: string): void {
  stmts.setWatchProgress.run({ twitch_id: twitchId, minutes, at });
}

/** This viewer's 1-based rank on the weekly money board (1 = leader). */
export function getWeeklyRank(twitchId: string): number {
  return (stmts.weeklyRank.get({ twitch_id: twitchId }) as { rank: number }).rank;
}

/** Total number of known players. */
export function getPlayerCount(): number {
  return (stmts.playerCount.get() as { n: number }).n;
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

/** Other players currently RESTING on a board position (their persisted position), richest first.
 *  Excludes the given player. Used by the tile-bump (pickpocket) on landing. */
export function getViewersAtPosition(position: number, excludeId: string): Viewer[] {
  return db.prepare(
    `SELECT * FROM viewers WHERE position = @pos AND twitch_id != @id ORDER BY coins DESC, weekly_coins DESC`
  ).all({ pos: position, id: excludeId }) as Viewer[];
}

/** Wrap any out-of-range player positions into the new board size (after the board is resized
 *  smaller in the dashboard). Returns how many viewers were moved. */
export function clampPositionsToBoard(size: number): number {
  if (!Number.isFinite(size) || size <= 0) return 0;
  return db.prepare(`UPDATE viewers SET position = position % @size WHERE position >= @size`).run({ size }).changes;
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
  decrement: db.prepare(`UPDATE viewer_cards SET count = count - 1 WHERE twitch_id = ? AND card_id = ? AND count > 0`),
  deleteEmpty: db.prepare(`DELETE FROM viewer_cards WHERE twitch_id = ? AND card_id = ? AND count <= 0`),
  recordOwned: db.prepare(`INSERT OR IGNORE INTO viewer_collection (twitch_id, card_id) VALUES (?, ?)`),
  collectionForViewer: db.prepare(`SELECT card_id FROM viewer_collection WHERE twitch_id = ?`),
};

/** Record a pulled card. Adds to the usable inventory AND the permanent collection (the latter
 *  is never wiped by the weekly reset). Returns the new inventory count + first-time-obtain flag. */
export function recordCardPull(twitchId: string, cardId: string): { count: number; isNew: boolean } {
  const existing = cardStmts.getCount.get(twitchId, cardId) as { count: number } | undefined;
  const isNew = !existing;
  cardStmts.upsert.run(twitchId, cardId);
  cardStmts.recordOwned.run(twitchId, cardId); // permanent collection (ever-owned)
  const after = cardStmts.getCount.get(twitchId, cardId) as { count: number };
  return { count: after.count, isNew };
}

/** card_id → 1 for every card the viewer has EVER owned (the permanent collection set). Drives
 *  the !collection book + % completion, independent of the weekly-wiped usable inventory. */
export function getViewerCollection(twitchId: string): Record<string, number> {
  const rows = cardStmts.collectionForViewer.all(twitchId) as { card_id: string }[];
  const map: Record<string, number> = {};
  for (const r of rows) map[r.card_id] = 1;
  return map;
}

/** Consume ONE copy of a card when its effect activates (one-time use). Returns true if a
 *  copy was actually removed (the row is deleted once the count hits 0). */
export function consumeCard(twitchId: string, cardId: string): boolean {
  const before = cardStmts.getCount.get(twitchId, cardId) as { count: number } | undefined;
  if (!before || before.count <= 0) return false;
  cardStmts.decrement.run(twitchId, cardId);
  cardStmts.deleteEmpty.run(twitchId, cardId);
  return true;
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
  level: number;
  progress: number;
  built_at: string;
}

/** Result of crediting a property "use" — the new level/progress and whether it just leveled up. */
export interface PropertyUse { level: number; progress: number; leveledUp: boolean }

const houseStmts = {
  get: db.prepare(`SELECT * FROM houses WHERE tile_id = ?`),
  all: db.prepare(`SELECT * FROM houses`),
  // Build (or re-build) a level-1 house. Owner-landing/rent grow it later via addHouseUse.
  build: db.prepare(`
    INSERT INTO houses (tile_id, owner_id, owner_name, owner_image, level, progress)
    VALUES (@tile_id, @owner_id, @owner_name, @owner_image, 1, 0)
    ON CONFLICT(tile_id) DO UPDATE SET
      owner_id = excluded.owner_id, owner_name = excluded.owner_name, owner_image = excluded.owner_image,
      level = 1, progress = 0, built_at = datetime('now')
  `),
  // Transfer to a new owner KEEPING the level (a steal inherits the building) but resetting
  // the in-level progress — the thief must earn the next level themselves.
  steal: db.prepare(`
    UPDATE houses SET owner_id = @owner_id, owner_name = @owner_name, owner_image = @owner_image,
      progress = 0, built_at = datetime('now') WHERE tile_id = @tile_id
  `),
  setLevel: db.prepare(`UPDATE houses SET level = @level, progress = @progress WHERE tile_id = @tile_id`),
  // Full insert preserving level/progress — only for the board-edit remap.
  insertFull: db.prepare(`
    INSERT INTO houses (tile_id, owner_id, owner_name, owner_image, level, progress)
    VALUES (@tile_id, @owner_id, @owner_name, @owner_image, @level, @progress)
  `),
};

export function getHouse(tileId: number): House | undefined {
  return houseStmts.get.get(tileId) as House | undefined;
}

export function getAllHouses(): House[] {
  return houseStmts.all.all() as House[];
}

/** First visitor BUILDS a fresh level-1 house. */
export function buildHouse(tileId: number, ownerId: string, ownerName: string, ownerImage: string | null): void {
  houseStmts.build.run({ tile_id: tileId, owner_id: ownerId, owner_name: ownerName, owner_image: ownerImage });
}

/** A visitor SEIZES the house: new owner, level kept, progress reset (a steal is not a "use"). */
export function stealHouse(tileId: number, ownerId: string, ownerName: string, ownerImage: string | null): void {
  houseStmts.steal.run({ tile_id: tileId, owner_id: ownerId, owner_name: ownerName, owner_image: ownerImage });
}

/** Credit one "use" (rent paid in, or the owner visiting). Levels up at usesPerLevel, capped. */
export function addHouseUse(tileId: number, usesPerLevel: number, maxLevel: number): PropertyUse | null {
  const h = getHouse(tileId);
  if (!h) return null;
  if (h.level >= maxLevel) return { level: h.level, progress: h.progress, leveledUp: false };
  let level = h.level;
  let progress = h.progress + 1;
  let leveledUp = false;
  if (progress >= Math.max(1, usesPerLevel)) { level += 1; progress = 0; leveledUp = true; }
  houseStmts.setLevel.run({ tile_id: tileId, level, progress });
  return { level, progress, leveledUp };
}

/** Force a house's level/progress (test/admin only). */
export function setHouseLevel(tileId: number, level: number, progress = 0): void {
  houseStmts.setLevel.run({ tile_id: tileId, level, progress });
}

export function clearAllHouses(): void {
  db.prepare(`DELETE FROM houses`).run();
}

// ── Cafes (Cafe tiles — same ownership shape as houses) ────────────────────────

export interface Cafe {
  tile_id: number;
  owner_id: string;
  owner_name: string;
  owner_image: string | null;
  level: number;
  progress: number;
  built_at: string;
}

const cafeStmts = {
  get: db.prepare(`SELECT * FROM cafes WHERE tile_id = ?`),
  all: db.prepare(`SELECT * FROM cafes`),
  build: db.prepare(`
    INSERT INTO cafes (tile_id, owner_id, owner_name, owner_image, level, progress)
    VALUES (@tile_id, @owner_id, @owner_name, @owner_image, 1, 0)
    ON CONFLICT(tile_id) DO UPDATE SET
      owner_id = excluded.owner_id, owner_name = excluded.owner_name, owner_image = excluded.owner_image,
      level = 1, progress = 0, built_at = datetime('now')
  `),
  steal: db.prepare(`
    UPDATE cafes SET owner_id = @owner_id, owner_name = @owner_name, owner_image = @owner_image,
      progress = 0, built_at = datetime('now') WHERE tile_id = @tile_id
  `),
  setLevel: db.prepare(`UPDATE cafes SET level = @level, progress = @progress WHERE tile_id = @tile_id`),
  insertFull: db.prepare(`
    INSERT INTO cafes (tile_id, owner_id, owner_name, owner_image, level, progress)
    VALUES (@tile_id, @owner_id, @owner_name, @owner_image, @level, @progress)
  `),
};

export function getCafe(tileId: number): Cafe | undefined {
  return cafeStmts.get.get(tileId) as Cafe | undefined;
}

export function getAllCafes(): Cafe[] {
  return cafeStmts.all.all() as Cafe[];
}

/** First visitor BUILDS a fresh level-1 cafe. */
export function buildCafe(tileId: number, ownerId: string, ownerName: string, ownerImage: string | null): void {
  cafeStmts.build.run({ tile_id: tileId, owner_id: ownerId, owner_name: ownerName, owner_image: ownerImage });
}

/** A visitor SEIZES the cafe: new owner, level kept, progress reset. */
export function stealCafe(tileId: number, ownerId: string, ownerName: string, ownerImage: string | null): void {
  cafeStmts.steal.run({ tile_id: tileId, owner_id: ownerId, owner_name: ownerName, owner_image: ownerImage });
}

/** Credit one "use" (toll paid in, or the owner visiting). Levels up at usesPerLevel, capped. */
export function addCafeUse(tileId: number, usesPerLevel: number, maxLevel: number): PropertyUse | null {
  const c = getCafe(tileId);
  if (!c) return null;
  if (c.level >= maxLevel) return { level: c.level, progress: c.progress, leveledUp: false };
  let level = c.level;
  let progress = c.progress + 1;
  let leveledUp = false;
  if (progress >= Math.max(1, usesPerLevel)) { level += 1; progress = 0; leveledUp = true; }
  cafeStmts.setLevel.run({ tile_id: tileId, level, progress });
  return { level, progress, leveledUp };
}

/** Force a cafe's level/progress (test/admin only). */
export function setCafeLevel(tileId: number, level: number, progress = 0): void {
  cafeStmts.setLevel.run({ tile_id: tileId, level, progress });
}

export function clearAllCafes(): void {
  db.prepare(`DELETE FROM cafes`).run();
}

// ── Board-edit ownership remap (dashboard) ────────────────────────────────────
// When the board is reordered/inserted/deleted, ownership must FOLLOW the tile, not the
// index. `map` is oldTileId → newTileId; rows whose old id isn't in the map (the tile was
// deleted) are dropped. After remap, `pruneOwnership` removes any row that no longer sits on
// a matching tile type (e.g. a house tile retyped to coin in the editor).
export function remapHouses(map: Map<number, number>): void {
  const rows = houseStmts.all.all() as House[];
  const tx = db.transaction(() => {
    db.prepare(`DELETE FROM houses`).run();
    for (const r of rows) { const nid = map.get(r.tile_id); if (nid != null) houseStmts.insertFull.run({ tile_id: nid, owner_id: r.owner_id, owner_name: r.owner_name, owner_image: r.owner_image, level: r.level, progress: r.progress }); }
  });
  tx();
}
export function remapCafes(map: Map<number, number>): void {
  const rows = cafeStmts.all.all() as Cafe[];
  const tx = db.transaction(() => {
    db.prepare(`DELETE FROM cafes`).run();
    for (const r of rows) { const nid = map.get(r.tile_id); if (nid != null) cafeStmts.insertFull.run({ tile_id: nid, owner_id: r.owner_id, owner_name: r.owner_name, owner_image: r.owner_image, level: r.level, progress: r.progress }); }
  });
  tx();
}
/** Drop house/cafe ownership rows whose tile is no longer that type after a board edit. */
export function pruneOwnership(houseTileIds: Set<number>, cafeTileIds: Set<number>): void {
  for (const h of getAllHouses()) if (!houseTileIds.has(h.tile_id)) db.prepare(`DELETE FROM houses WHERE tile_id = ?`).run(h.tile_id);
  for (const c of getAllCafes()) if (!cafeTileIds.has(c.tile_id)) db.prepare(`DELETE FROM cafes WHERE tile_id = ?`).run(c.tile_id);
}

// ── Event log (human-readable activity feed for the dashboard) ─────────────────

export interface GameEvent {
  id: number;
  ts: string;
  twitch_id: string | null;
  display_name: string | null;
  type: string;
  summary: string;
  detail: string | null;
}

const eventStmts = {
  insert: db.prepare(`
    INSERT INTO events (twitch_id, display_name, type, summary, detail)
    VALUES (@twitch_id, @display_name, @type, @summary, @detail)
  `),
  recent: db.prepare(`SELECT * FROM events ORDER BY id DESC LIMIT @limit`),
  recentByType: db.prepare(`SELECT * FROM events WHERE type = @type ORDER BY id DESC LIMIT @limit`),
  recentByUser: db.prepare(`SELECT * FROM events WHERE LOWER(display_name) = LOWER(@user) ORDER BY id DESC LIMIT @limit`),
  sinceId: db.prepare(`SELECT * FROM events WHERE id > @afterId ORDER BY id DESC LIMIT @limit`),
};

/** Append one human-readable event to the log. `detail` (any object) is stored as JSON. */
export function recordEvent(e: { twitchId?: string | null; displayName?: string | null; type: string; summary: string; detail?: unknown }): void {
  eventStmts.insert.run({
    twitch_id: e.twitchId ?? null,
    display_name: e.displayName ?? null,
    type: e.type,
    summary: e.summary,
    detail: e.detail === undefined ? null : JSON.stringify(e.detail),
  });
}

/** Most-recent events (newest first). Optional filter by type or user, or only those after an id. */
export function getRecentEvents(opts: { limit?: number; type?: string; user?: string; afterId?: number } = {}): GameEvent[] {
  const limit = Math.max(1, Math.min(500, opts.limit ?? 100));
  if (opts.afterId) return eventStmts.sinceId.all({ afterId: opts.afterId, limit }) as GameEvent[];
  if (opts.type) return eventStmts.recentByType.all({ type: opts.type, limit }) as GameEvent[];
  if (opts.user) return eventStmts.recentByUser.all({ user: opts.user, limit }) as GameEvent[];
  return eventStmts.recent.all({ limit }) as GameEvent[];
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

// The admin "clear cards" actions are a TRUE wipe (moderation/testing) → they clear both the
// usable inventory AND the permanent collection. (The weekly reset, by contrast, keeps the
// collection — see resetSeason.)
/** Delete every card owned by the viewer(s) matching this username (inventory + collection). */
export function clearCardsByUsername(username: string): boolean {
  const sub = `SELECT twitch_id FROM viewers WHERE LOWER(username) = LOWER(@u)`;
  const tx = db.transaction(() => {
    const r = db.prepare(`DELETE FROM viewer_cards WHERE twitch_id IN (${sub})`).run({ u: username.trim() });
    db.prepare(`DELETE FROM viewer_collection WHERE twitch_id IN (${sub})`).run({ u: username.trim() });
    return r.changes > 0;
  });
  return tx();
}

/** Clear ONE viewer's cards by twitch id (inventory + collection). Returns true if any removed. */
export function clearCardsByTwitchId(twitchId: string): boolean {
  const changed = db.prepare(`DELETE FROM viewer_cards WHERE twitch_id = ?`).run(twitchId).changes > 0;
  db.prepare(`DELETE FROM viewer_collection WHERE twitch_id = ?`).run(twitchId);
  return changed;
}

/** Wipe EVERY viewer's cards (inventory + collection; keeps the players). Returns rows deleted. */
export function clearAllCards(): number {
  const n = db.prepare(`DELETE FROM viewer_cards`).run().changes;
  db.prepare(`DELETE FROM viewer_collection`).run();
  return n;
}

/** Wipe ALL players: every viewer + their cards + their houses + cafes. Leaves auth tokens and meta intact. */
export function wipeAllUsers(): number {
  const tx = db.transaction(() => {
    db.prepare(`DELETE FROM viewer_cards`).run();
    db.prepare(`DELETE FROM viewer_collection`).run();
    db.prepare(`DELETE FROM houses`).run();
    db.prepare(`DELETE FROM cafes`).run();
    return db.prepare(`DELETE FROM viewers`).run().changes;
  });
  return tx();
}

export default db;
