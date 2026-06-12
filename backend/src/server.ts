import 'dotenv/config';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyCors from '@fastify/cors';
import fastifyWebSocket, { type WebsocketHandler } from '@fastify/websocket';
import path from 'path';
import fs from 'fs';
import { WebSocket } from 'ws';

import db from './db';
import {
  getOrCreateViewer,
  getViewer,
  getViewerByName,
  updateViewerState,
  getAllViewers,
  getWeeklyLeaderboard,
  getAllTimeMoneyLeaderboard,
  getAllTimeDiceLeaderboard,
  addRollStats,
  saveTokens,
  adjustCoins,
  grantDailyDice,
  resetDiceByUsername,
  recordCardPull,
  getViewerCardCounts,
  consumeCard,
  clearCardsByUsername,
  clearCardsByTwitchId,
  clearAllCards,
  wipeAllUsers,
  getHouse,
  getAllHouses,
  setHouseOwner,
  clearAllHouses,
  getCafe,
  getAllCafes,
  setCafeOwner,
  clearAllCafes,
  getJackpotPot,
  addToJackpotPot,
  resetJackpotPot,
  grantWelcome,
  getWeeklyRank,
  getPlayerCount,
  recordEvent,
  getRecentEvents,
  clampPositionsToBoard,
  remapHouses,
  remapCafes,
  pruneOwnership,
  setViewerSkin,
  type Viewer,
} from './db';
import { getAnimals, getAnimalByIndex } from './animals';
import {
  BOARD,
  BOARD_SIZE,
  TILE_POSITIONS,
  DICE_CAP,
  DAILY_DICE,
  HOUSE_RENT_PERCENT,
  HOUSE_STEAL_ROLL,
  PROPERTY_OWNER_DICE,
  TAX_PERCENT_SHARE,
  CAFE_TOLL_PERCENT,
  CAFE_TOLL_MIN,
  CAFE_TOLL_CAP,
  GAMBLE_OUTCOMES,
  GAMBLE_MIN_GAIN,
  JACKPOT_TAX_SHARE,
  WELCOME_DICE,
  START_BALANCE,
  START_SALARY,
  START_LAND_BONUS,
  SALARY_LAP_BONUS,
  WATCH_BONUS_INTERVAL_MINUTES,
  salaryFor,
  rollDice,
  pickRankWeightedIndex,
  advancePosition,
  resolveTileEffect,
} from './game';
import { CARDS, CARD_BY_ID, RARITIES, rollCard, rollBoosterSize, decorate, buildInventory, buildCollection, applyCardEffects, ownsEffectKind, effectLabel, eventCard } from './cards';
import { setupTwitch, exchangeCode, listRewards, createRollReward } from './twitch';
import { startCrons } from './cron';
import { loadConfig, getConfig, setBoard, setCards, setRarities, setTunables } from './config';

// Apply any saved board/card/tunable edits over the code defaults BEFORE anything reads them.
loadConfig();

const PORT = Number(process.env.PORT ?? 3000);
const CLIENT_ID = process.env.TWITCH_CLIENT_ID ?? '';
const CLIENT_SECRET = process.env.TWITCH_CLIENT_SECRET ?? '';
const BROADCASTER_ID = process.env.TWITCH_BROADCASTER_ID ?? '';
const REWARD_ID = process.env.TWITCH_REWARD_ID ?? null;
const REWARD_TITLE = process.env.TWITCH_REWARD_TITLE ?? null; // bind a redeem by name (default: any reward containing "roll")

// ── WebSocket broadcast ──────────────────────────────────────────────────────

const clients = new Set<WebSocket>();

function broadcast(msg: object): void {
  const data = JSON.stringify(msg);
  for (const ws of clients) {
    if (ws.readyState === WebSocket.OPEN) ws.send(data);
  }
}

function handleResetCommand(username: string): void {
  const found = resetDiceByUsername(username);
  console.log(`[RESET] ${username}: ${found ? 'dice reset to 3' : 'user not found'}`);
}

// The three leaderboard sections: this-week money, all-time money, all-time dice used.
function lbPayload() {
  return {
    weekly: getWeeklyLeaderboard(),
    allTimeMoney: getAllTimeMoneyLeaderboard(),
    allTimeDice: getAllTimeDiceLeaderboard(),
  };
}

function broadcastShowLeaderboard(): void {
  broadcast({ type: 'show-leaderboard', ...lbPayload() });
}

function buildState() {
  const viewers = getAllViewers();
  const viewerMap: Record<string, object> = {};
  for (const v of viewers) {
    viewerMap[v.twitch_id] = {
      twitchId: v.twitch_id,
      username: v.username,
      displayName: v.display_name,
      profileImage: v.profile_image,
      coins: v.coins,
      weeklyCoins: v.weekly_coins,
      totalTiles: v.total_tiles,
      laps: v.laps,
      position: v.position,
      diceAvailable: v.daily_dice + v.watch_dice + v.welcome_dice,
      dailyDice: v.daily_dice,
      watchDice: v.watch_dice,
      welcomeDice: v.welcome_dice,
      skipNext: !!v.skip_next,
      skin: v.skin ?? null,
    };
  }
  return {
    type: 'state',
    board: BOARD,
    tilePositions: TILE_POSITIONS,
    viewers: viewerMap,
    cards: CARDS.map(decorate),
    rarities: RARITIES,
    houses: getAllHouses().map((h) => ({
      tileId: h.tile_id,
      owner: { displayName: h.owner_name, profileImage: h.owner_image },
    })),
    cafes: getAllCafes().map((c) => ({
      tileId: c.tile_id,
      owner: { displayName: c.owner_name, profileImage: c.owner_image },
    })),
    jackpotPot: getJackpotPot(), // included for completeness; the overlay shows no meter
    leaderboard: lbPayload(),
  };
}

// Simulate the dice a viewer would have after one roll, for accurate test previews:
// spend one die (DAILY first), then refund it on a roll-again tile.
function previewDiceAfterRoll(v: { daily_dice: number; watch_dice: number }, isRollAgain: boolean) {
  let daily = v.daily_dice;
  let watch = v.watch_dice;
  const spentDaily = daily > 0;
  if (spentDaily) daily -= 1;
  else watch = Math.max(0, watch - 1);
  if (isRollAgain) {
    if (spentDaily) daily = Math.min(daily + 1, DICE_CAP);
    else watch = Math.min(watch + 1, DICE_CAP);
  }
  return { daily, watch, total: daily + watch };
}

// ── Inventory / collection broadcasts (triggered by chat commands) ────────────

function broadcastInventory(twitchId: string): void {
  const viewer = getViewer(twitchId);
  if (!viewer) return;
  const inv = buildInventory(getViewerCardCounts(twitchId));
  broadcast({ type: 'show-inventory', displayName: viewer.display_name, ...inv });
}

function broadcastCollection(twitchId: string): void {
  const viewer = getViewer(twitchId);
  if (!viewer) return;
  const col = buildCollection(getViewerCardCounts(twitchId));
  broadcast({ type: 'show-collection', displayName: viewer.display_name, ...col });
}

// The per-bucket dice cap for a viewer (a seam for the subscriber-cap perk in Phase E).
function diceCapFor(_viewer: Viewer): number {
  return DICE_CAP;
}

// Live "minutes until the next watchtime die": the persisted progress (set every 5-min
// poll) plus an interpolation of the time elapsed since that last poll IF the viewer looks
// still-present (last poll within ~1.2 intervals). null when their watch bucket is full.
function watchMinutesToNext(viewer: Viewer): number | null {
  if (viewer.watch_dice >= diceCapFor(viewer)) return null; // bucket full → no "next" yet
  const interval = WATCH_BONUS_INTERVAL_MINUTES;
  let progress = viewer.watch_progress_minutes ?? 0;
  const lastPoll = viewer.last_watch_poll_at ? Date.parse(viewer.last_watch_poll_at) : NaN;
  if (!Number.isNaN(lastPoll)) {
    const sinceMin = (Date.now() - lastPoll) / 60000;
    if (sinceMin >= 0 && sinceMin <= 6) progress = Math.min(interval, progress + sinceMin);
  }
  return Math.max(1, Math.ceil(interval - progress));
}

// !dice [name] — a player's dice. With no name → the requester; with `!dice name` / `!dice @name`
// → that named player (resolved by login or display name; silent no-op if not found).
function broadcastDice(requesterId: string, targetName?: string): void {
  const viewer = targetName ? getViewerByName(targetName) : getViewer(requesterId);
  if (!viewer) return;
  const cap = diceCapFor(viewer);
  broadcast({
    type: 'dice-info',
    twitchId: viewer.twitch_id,
    displayName: viewer.display_name,
    profileImage: viewer.profile_image ?? '',
    daily: viewer.daily_dice,
    watch: viewer.watch_dice,
    welcome: viewer.welcome_dice,
    total: viewer.daily_dice + viewer.watch_dice + viewer.welcome_dice,
    cap,                                   // per-bucket cap → "X/CAP" in the popup
    minutesToNextWatch: watchMinutesToNext(viewer), // ~min to the next watch die (null = bucket full)
  });
}

// !money / !rank / !coins [name] — weekly rank, weekly coins, balance, all-time money. With no
// name → the requester; with `!rank name` / `!rank @name` → that named player (resolved by login
// or display name; silent no-op if not found).
function broadcastMoney(requesterId: string, targetName?: string): void {
  const viewer = targetName ? getViewerByName(targetName) : getViewer(requesterId);
  if (!viewer) return;
  broadcast({
    type: 'money-info',
    twitchId: viewer.twitch_id,
    displayName: viewer.display_name,
    profileImage: viewer.profile_image ?? '',
    coins: viewer.coins,
    weeklyCoins: viewer.weekly_coins,
    lifetimeEarned: viewer.lifetime_earned,
    rank: getWeeklyRank(viewer.twitch_id),
    totalPlayers: getPlayerCount(),
  });
}

// !houses / !house — who owns each BUILDING (House tiles + the Cafe), and which are "for sale".
function broadcastHouses(): void {
  const houseOwners = new Map(getAllHouses().map((h) => [h.tile_id, h]));
  const cafeOwners = new Map(getAllCafes().map((c) => [c.tile_id, c]));
  const houses = BOARD
    .filter((t) => t.type === 'house' || t.type === 'cafe')
    .map((t) => {
      const o = t.type === 'cafe' ? cafeOwners.get(t.id) : houseOwners.get(t.id);
      return {
        tileId: t.id,
        kind: t.type,                                  // 'house' | 'cafe' → emoji on the overlay
        emoji: t.type === 'cafe' ? '☕' : '🏠',
        owner: o ? { displayName: o.owner_name, profileImage: o.owner_image } : null,
      };
    });
  broadcast({ type: 'houses-info', houses });
}

// !map / !board — the whole board (drawn as a square loop) + where the caller is now +
// the current House owners (so the map shows who owns each 🏠).
function broadcastBoardMap(twitchId?: string): void {
  const viewer = twitchId ? getViewer(twitchId) : null;
  broadcast({
    type: 'board-map',
    board: BOARD,
    you: viewer
      ? { position: viewer.position, displayName: viewer.display_name, profileImage: viewer.profile_image ?? '' }
      : null,
    houses: getAllHouses().map((h) => ({
      tileId: h.tile_id,
      owner: { displayName: h.owner_name, profileImage: h.owner_image },
    })),
    cafes: getAllCafes().map((c) => ({
      tileId: c.tile_id,
      owner: { displayName: c.owner_name, profileImage: c.owner_image },
    })),
  });
}

// !rules — a rules screen (key tunables passed in so the text never drifts from the game).
function broadcastRules(): void {
  broadcast({
    type: 'rules-info',
    rules: {
      startBalance: START_BALANCE,
      salaryBase: START_SALARY,
      salaryLapBonus: SALARY_LAP_BONUS,
      startLandBonus: Math.round(START_LAND_BONUS * 100),
      dailyDice: DAILY_DICE,
      diceCap: DICE_CAP,
      welcomeDice: WELCOME_DICE,
      watchInterval: WATCH_BONUS_INTERVAL_MINUTES,
      houseRentPercent: Math.round(HOUSE_RENT_PERCENT * 100),
      cafeTollPercent: Math.round(CAFE_TOLL_PERCENT * 100),
      propertyDice: PROPERTY_OWNER_DICE,
      taxPercent: Math.round(TAX_PERCENT_SHARE * 100),
      gambleMinGain: GAMBLE_MIN_GAIN,
    },
  });
}

// !skins — the character-skin chooser (left panel, like the collection). Sends a light list
// (key/name/preview frame/thrown) + the `!skinN` index; the overlay loads full frames lazily.
function broadcastSkins(twitchId?: string): void {
  const viewer = twitchId ? getViewer(twitchId) : null;
  const animals = getAnimals().map((a, i) => ({
    index: i + 1,                       // → the !skinN command
    key: a.key,
    name: a.name,
    preview: (a.frames.idle && a.frames.idle[0]) || Object.values(a.frames)[0]?.[0] || '',
    frameCount: a.frames.idle ? a.frames.idle.length : 0,
  }));
  broadcast({ type: 'skins-info', animals, current: viewer?.skin ?? null });
}

// !skin<N> / !skin0 — set or clear a player's chosen animal. n=0 (or off) clears to profile-only.
function handleSetSkin(twitchId: string, username: string, displayName: string, profileImage: string, n: number): void {
  const viewer = getOrCreateViewer(twitchId, username, displayName, profileImage);
  if (n <= 0) {
    setViewerSkin(twitchId, null);
    broadcast({ type: 'skin-set', twitchId, displayName: viewer.display_name, profileImage: viewer.profile_image ?? '', skin: null });
    return;
  }
  const animal = getAnimalByIndex(n);
  if (!animal) return; // out of range — ignore
  setViewerSkin(twitchId, animal.key);
  broadcast({
    type: 'skin-set', twitchId, displayName: viewer.display_name, profileImage: viewer.profile_image ?? '',
    skin: animal.key, name: animal.name,
    idle: animal.frames.idle || [], // a little idle preview to celebrate the pick
  });
  recordEvent({ twitchId, displayName: viewer.display_name, type: 'skin', summary: `🐾 chose skin #${n} — ${animal.name}` });
}

// !<animal> — equip a skin by its NAME (e.g. !cat, !bunny). Resolves the key to its index and
// reuses handleSetSkin. Unknown names are ignored (it's only called for real animal keys).
function handleSetSkinByName(twitchId: string, username: string, displayName: string, profileImage: string, name: string): void {
  const idx = getAnimals().findIndex((a) => a.key === name.toLowerCase());
  if (idx < 0) return;
  handleSetSkin(twitchId, username, displayName, profileImage, idx + 1);
}

// The animal-name commands (!cat, !bunny, …) — handed to setupTwitch so it can match them.
function animalCommandNames(): string[] {
  return getAnimals().map((a) => a.key);
}

// Open a booster: roll 1–3 cards (each independently, dupes allowed), record each, and
// return the array payload the overlay fans out. `size`/`rarity` force the test previews.
function openBooster(twitchId: string, opts: { size?: number; rarity?: number; cardId?: string } = {}) {
  const size = opts.size ?? rollBoosterSize();
  const forced = opts.cardId ? CARD_BY_ID[opts.cardId] : null;
  const cards = [];
  for (let i = 0; i < size; i++) {
    const card = forced ?? rollCard(opts.rarity);
    const { count, isNew } = recordCardPull(twitchId, card.id);
    cards.push({ card: decorate(card), rarity: RARITIES[card.rarity], count, isNew });
  }
  return { cards };
}

// ── Core game logic ──────────────────────────────────────────────────────────

// Track recent rolls to swallow duplicate event deliveries (Twitch can deliver
// the same redeem twice). Short window so intentional rapid rolls still queue.
const ROLL_DEBOUNCE_MS = 350;
const recentRolls = new Map<string, number>();
// `!roll N` upper bound (a player can't realistically hold more than ~19 dice anyway; the
// turn loop also stops the moment they run out). Guards against a silly `!roll 9999`.
const MAX_ROLL_COUNT = 20;

// One throw of a single die. Debounce lives in processTurn (the caller). `seq` tags this throw's
// place within a multi-throw turn: `index` (0-based) and `multi` (is this a daily multi-roll?).
// The broadcast adds a computed `last` (no daily dice remain after this throw → the turn ends),
// which is what the overlay uses to keep the board UP between throws and drop it on the last.
// Returns true if a roll happened (so processTurn can keep looping while daily dice remain),
// false if the turn should stop (no dice / jailed-stay).
async function processRoll(
  twitchId: string,
  username: string,
  displayName: string,
  profileImage: string,
  seq: { index: number; multi: boolean; count: number; phase: 'daily' | 'watch' } | null = null,
): Promise<boolean> {
  const viewer = getOrCreateViewer(twitchId, username, displayName, profileImage);

  // ── First-timer welcome ─────────────────────────────────────────────────────
  // A brand-new player starts on START and gets a one-time bag of WELCOME_DICE (a
  // separate bucket that ignores the cap → 10 rolls day one) plus a generous welcome
  // pack. It plays BEFORE their first roll. Once welcomed, never again.
  let welcome: object | null = null;
  if (!viewer.welcomed) {
    grantWelcome(twitchId, WELCOME_DICE, START_BALANCE);
    const refreshed = getViewer(twitchId)!;
    viewer.welcome_dice = refreshed.welcome_dice;
    viewer.welcomed = refreshed.welcomed;
    viewer.coins = refreshed.coins;
    viewer.weekly_coins = refreshed.weekly_coins;
    viewer.position = 0;
    welcome = {
      dice: WELCOME_DICE,
      text: 'Welcome to Dandeloria!',
      booster: openBooster(twitchId, { size: rollBoosterSize() }),
    };
  }

  if (viewer.daily_dice + viewer.watch_dice + viewer.welcome_dice <= 0) {
    broadcast({
      type: 'no-dice',
      twitchId,
      displayName: viewer.display_name,
      profileImage: viewer.profile_image,
      minutesToNextWatch: watchMinutesToNext(viewer), // ~min to the next watch die (null = bucket full)
    });
    return false;
  }

  // ── Determine this turn's move ──────────────────────────────────────────────
  // Normal turn = a fresh die. A jailed player instead rolls to break out: 6 → move 6;
  // 4–5 → move 2; 1–3 → stay jailed this turn. On a SUCCESSFUL escape we do NOT return
  // early — the move falls through the same landing pipeline below so the destination
  // tile's effect (coins / booster / duel / house / gamble / jackpot) actually resolves.
  let dice: number;
  let escapeInfo: { escapeDie: number } | null = null;
  if (viewer.skip_next) {
    const escapeDie = rollDice();
    const escaped = escapeDie >= 4;
    const move = escapeDie === 6 ? 6 : escaped ? 2 : 0;
    if (!escaped) {
      // Stay jailed this turn: spend one die, free them for next turn, show the bars.
      let nDaily = viewer.daily_dice, nWatch = viewer.watch_dice, nWelcome = viewer.welcome_dice;
      if (nDaily > 0) nDaily -= 1; else if (nWatch > 0) nWatch -= 1; else nWelcome -= 1;
      updateViewerState(twitchId, {
        coins: viewer.coins,
        weekly_coins: viewer.weekly_coins,
        total_tiles: viewer.total_tiles,
        laps: viewer.laps,
        position: viewer.position,
        daily_dice: nDaily,
        watch_dice: nWatch,
        welcome_dice: nWelcome,
        skip_next: 0,
      });
      addRollStats(twitchId, 0, 1); // a failed escape still spends a die
      broadcast({
        type: 'jail-attempt',
        twitchId,
        displayName: viewer.display_name,
        profileImage: viewer.profile_image,
        escapeDie,
        escaped: false,
        move: 0,
        fromTile: viewer.position,
        toTile: viewer.position,
        passedStart: false,
        newCoins: viewer.coins,
        newLaps: viewer.laps,
        newDice: nDaily + nWatch + nWelcome,
      });
      broadcast({ type: 'leaderboard', ...lbPayload() });
      return false;
    }
    // Escaped → free them; the `move` runs through the normal landing pipeline below.
    escapeInfo = { escapeDie };
    viewer.skip_next = 0;
    dice = move;
  } else {
    dice = rollDice();
  }

  const fromTile = viewer.position;
  const { newPos, passedStart, lapsGained } = advancePosition(fromTile, dice);
  const tile = BOARD[newPos];
  const effect = resolveTileEffect(tile);

  // Rank ENTERING this roll (DB still holds pre-roll coins) → the overlay shows this first,
  // then refreshes to the post-roll rank once the money badge finishes its slot-roll.
  const weeklyRankBefore = getWeeklyRank(twitchId);

  let newCoins = viewer.coins;
  let newWeeklyCoins = viewer.weekly_coins;
  let newSkipNext = 0;
  let extraRoll = false;
  let propertyDie = 0; // dice granted for landing on your OWN house/cafe (free die, no coins)

  // Salary for passing start — escalates with laps already done (salaryFor) — plus a free
  // pack (same generous rates as the welcome pack).
  let startPack: object | null = null;
  let salary = 0;
  if (passedStart) {
    salary = salaryFor(viewer.laps); // viewer.laps = laps completed BEFORE this one
    // Landing EXACTLY on START (a bullseye) pays a START_LAND_BONUS (+50%) on top.
    const bullseye = effect.type === 'start'; // newPos === 0
    if (bullseye) salary = Math.round(salary * (1 + START_LAND_BONUS));
    newCoins += salary;
    newWeeklyCoins += salary;
    // A normal pass-START gives a free pack; a jailbreak that crosses START gets the
    // salary only (no pack) — matching the prior jail behaviour.
    if (!escapeInfo) startPack = openBooster(twitchId, { size: rollBoosterSize() });
    // Landing exactly ON START shows the tile message — reflect the real (bonus) amount.
    if (bullseye) effect.message = `🎯 BULLSEYE on START — +💰${salary} (incl. +${Math.round(START_LAND_BONUS * 100)}%)!`;
  }

  // Best-owned coin card applied to ANY +gain / -loss a player sees — tiles, gamble,
  // rent, jackpot, duel: everywhere money is taken or given. Passive (applies whenever
  // owned). `tid` lets it run for the roller OR the other side of a PvP transfer.
  const cardCoins = (tid: string, delta: number) => {
    const res = applyCardEffects(delta, Object.keys(getViewerCardCounts(tid)));
    // A coin card is CONSUMED the moment its effect fires (one-time use → leaves the inventory).
    const fired = res.activated as { id?: string } | null;
    if (fired && fired.id) consumeCard(tid, fired.id);
    return res;
  };
  // Consume the (single) event card of a given effect kind from a viewer — used when an event
  // card actually ENGAGES (duel-protect repels, 🗝️ steals, 🏡 blocks/breaks). One-time use.
  const consumeKind = (tid: string, kind: Parameters<typeof eventCard>[0]) => {
    const c = eventCard(kind) as { id?: string } | null;
    if (c && c.id) consumeCard(tid, c.id);
  };

  // Percent-tax tile: the loss is a share of the player's CURRENT coins (computed here,
  // since resolveTileEffect has no DB state). Then it flows through the SAME card +
  // jackpot-feed path as a flat tax below.
  if (effect.type === 'tax-percent') {
    effect.coins = -Math.floor(viewer.coins * TAX_PERCENT_SHARE);
    effect.message = `Border Tax — ${Math.round(TAX_PERCENT_SHARE * 100)}%! ${effect.coins} coins`;
  }

  // Tile effect — auto-apply the best card the viewer owns for this gain/loss
  let cardActivation: object | null = null;
  if (effect.coins !== undefined) {
    let appliedCoins = effect.coins;
    if (effect.coins !== 0) {
      const res = cardCoins(twitchId, effect.coins);
      appliedCoins = res.coins;
      cardActivation = res.activated;
      if (cardActivation) {
        effect.coins = appliedCoins;
        effect.message = appliedCoins > 0
          ? `+${appliedCoins} coins!`
          : appliedCoins === 0
          ? `Loss blocked — no coins lost!`
          : `${appliedCoins} coins`;
      }
    }
    const coinsBefore = newCoins;
    newCoins = Math.max(0, newCoins + appliedCoins);
    newWeeklyCoins = Math.max(0, newWeeklyCoins + appliedCoins);
    // Tax losses (flat OR percent) feed the hidden jackpot pot (the coins actually removed).
    if ((effect.type === 'tax' || effect.type === 'tax-percent') && appliedCoins < 0) {
      const lost = coinsBefore - newCoins;
      if (lost > 0) addToJackpotPot(lost * JACKPOT_TAX_SHARE);
    }
  }
  if (effect.type === 'skip') newSkipNext = 1;
  if (effect.type === 'roll-again') extraRoll = true;

  // Booster tile: roll a card, record it, and ride the result along on the roll event.
  let booster: object | null = null;
  if (effect.type === 'booster') {
    booster = openBooster(twitchId);
  }

  // Duel tile: pick a random rival from the weekly Top 10, both roll a die. Attacker
  // (roller) must roll HIGHER to steal 25% of the rival's coins; tie/lower = nothing.
  let duel: object | null = null;
  if (effect.type === 'duel') {
    const rivals = getWeeklyLeaderboard().filter((o: any) => o.twitch_id !== twitchId);
    if (!rivals.length) {
      duel = { skipped: true };
    } else {
      // rivals are sorted best-first (rank 1 = index 0); pick with a bias toward the top.
      const opp: any = rivals[pickRankWeightedIndex(rivals.length)];
      const oppViewer = getViewer(opp.twitch_id);
      const attackerDie = rollDice();
      const defenderDie = rollDice();
      // A ⚔️ duel-protect card on the defender repels an attack that WOULD have landed.
      // It only "engages" (and animates) when the attacker actually out-rolled — if the
      // defender wins on the dice anyway, the card stays dormant (not shown as wasted).
      const ownsDuelProtect = ownsEffectKind(getViewerCardCounts(opp.twitch_id), 'duel-protect');
      const attackerOutrolled = attackerDie > defenderDie;
      const protectionEngaged = attackerOutrolled && ownsDuelProtect;
      if (protectionEngaged) consumeKind(opp.twitch_id, 'duel-protect'); // shield used up
      const win = attackerOutrolled && !ownsDuelProtect;
      let amount = win ? Math.floor((oppViewer?.coins ?? 0) * 0.25) : 0;
      const defenderCoinsBefore = oppViewer?.weekly_coins ?? 0; // weekly balances → both sides' money slot-rolls on the duel screen
      const defenderRankBefore = getWeeklyRank(opp.twitch_id);
      let defenderCoins = defenderCoinsBefore;
      let defenderRank = defenderRankBefore;
      if (win && amount > 0) {
        // Both sides' cards activate: defender's loss card softens the hit, attacker's
        // gain card boosts the steal.
        const defCC = cardCoins(opp.twitch_id, -amount);
        adjustCoins(opp.twitch_id, defCC.coins);   // rival loses (after their loss cards)
        defenderCoins = Math.max(0, defenderCoinsBefore + defCC.coins);
        defenderRank = getWeeklyRank(opp.twitch_id); // rank AFTER the rival's loss
        const atkCC = cardCoins(twitchId, amount);
        if (atkCC.activated) cardActivation = atkCC.activated;
        amount = atkCC.coins;                       // roller gains (after their gain cards)
        newCoins += amount;
        newWeeklyCoins += amount;
      }
      duel = {
        opponent: { displayName: opp.display_name, profileImage: opp.profile_image },
        opponentSkin: oppViewer?.skin ?? null,    // the rival's animal (for the duel sprites)
        attackerDie, defenderDie, win, amount,
        // Weekly money + rank before/after for BOTH duelists → the duel screen shows the same
        // rank+money badge as the strip and slot-rolls/refreshes them concurrently. The
        // attacker's ranks are filled in from the top-level payload (post-roll) in the overlay.
        attackerCoinsBefore: viewer.weekly_coins, attackerCoins: newWeeklyCoins,
        defenderCoinsBefore, defenderCoins, defenderRankBefore, defenderRank,
        defenderProtected: protectionEngaged ? effectLabel('duel-protect') : null,
        defenderCard: protectionEngaged ? eventCard('duel-protect') : null,
      };
    }
  }

  // House tile: build (first visit) / collect (own house) / rent or steal (visitor).
  let house: object | null = null;
  if (effect.type === 'house') {
    const existing = getHouse(newPos);
    const me = { displayName: viewer.display_name, profileImage: viewer.profile_image ?? '' };
    if (!existing) {
      // First visitor builds and owns the house.
      setHouseOwner(newPos, twitchId, viewer.display_name, viewer.profile_image ?? '');
      house = { action: 'build', tileId: newPos, owner: me };
    } else if (existing.owner_id === twitchId) {
      // Owner landing on their own house gets a FREE DIE (not coins) — see the dice section.
      propertyDie = PROPERTY_OWNER_DICE;
      house = { action: 'collect', tileId: newPos, dice: PROPERTY_OWNER_DICE, owner: me };
    } else {
      // Different visitor: roll a die. A 6 (or a 🗝️ guaranteed-steal card) seizes the
      // house — unless the owner holds a 🏡 protect card, which downgrades it to rent.
      const houseDie = rollDice();
      const owner = { displayName: existing.owner_name, profileImage: existing.owner_image };
      const cardSteal = ownsEffectKind(getViewerCardCounts(twitchId), 'house-steal');
      const ownerProtected = ownsEffectKind(getViewerCardCounts(existing.owner_id), 'house-protect');
      // Order: 🗝️ always-steal ALWAYS seizes (ignores 🏡 protect). A natural die-6 steals
      // too, but 🏡 protect blocks THAT (protection only defends against the dice).
      const dieAloneSteals = houseDie === HOUSE_STEAL_ROLL && !ownerProtected;
      const steal = cardSteal || dieAloneSteals;
      if (steal) {
        setHouseOwner(newPos, twitchId, viewer.display_name, viewer.profile_image ?? '');
        house = {
          action: 'steal', tileId: newPos, die: houseDie, oldOwner: owner, owner: me,
          // The card is the reason whenever the dice alone wouldn't have stolen it
          // (a non-6, or a 6 that protect would have blocked).
          forcedBy: cardSteal && !dieAloneSteals ? effectLabel('house-steal') : null,
          // Cards to animate: the 🗝️ that fired, and the 🏡 it shattered (override only).
          stealCard: cardSteal ? eventCard('house-steal') : null,
          brokeCard: cardSteal && ownerProtected ? eventCard('house-protect') : null,
        };
        if (cardSteal) consumeKind(twitchId, 'house-steal');                       // 🗝️ used up
        if (cardSteal && ownerProtected) consumeKind(existing.owner_id, 'house-protect'); // 🏡 shattered
      } else {
        const baseAmount = Math.floor(viewer.coins * HOUSE_RENT_PERCENT);
        let amount = baseAmount;
        if (baseAmount > 0) {
          // Visitor's loss card reduces what they pay; owner's gain card boosts the receipt.
          const payCC = cardCoins(twitchId, -baseAmount);
          if (payCC.activated) cardActivation = payCC.activated;
          const paid = -payCC.coins;                 // coins the visitor actually loses (>=0)
          newCoins = Math.max(0, newCoins - paid);
          newWeeklyCoins = Math.max(0, newWeeklyCoins - paid);
          const ownerCC = cardCoins(existing.owner_id, baseAmount);
          adjustCoins(existing.owner_id, ownerCC.coins); // owner receives (after their gain cards)
          amount = paid;                              // report what the visitor paid
        }
        const protectBlocked = houseDie === HOUSE_STEAL_ROLL && ownerProtected;
        if (protectBlocked) consumeKind(existing.owner_id, 'house-protect'); // 🏡 blocked a die-6 → used up
        house = {
          action: 'rent', tileId: newPos, die: houseDie, amount, owner, visitor: me,
          blockedBy: protectBlocked ? effectLabel('house-protect') : null,
          protectCard: protectBlocked ? eventCard('house-protect') : null,
        };
      }
    }
  }

  // Cafe tile (landing): build an unowned cafe, get a FREE DIE on your own, or SEIZE
  // someone else's. The toll for PASSING a cafe is handled separately below.
  let cafe: object | null = null;
  if (effect.type === 'cafe') {
    const existing = getCafe(newPos);
    const me = { displayName: viewer.display_name, profileImage: viewer.profile_image ?? '' };
    if (!existing) {
      setCafeOwner(newPos, twitchId, viewer.display_name, viewer.profile_image ?? '');
      cafe = { action: 'build', tileId: newPos, owner: me };
    } else if (existing.owner_id === twitchId) {
      // Owner landing on their own cafe gets a FREE DIE (not coins) — see the dice section.
      propertyDie = PROPERTY_OWNER_DICE;
      cafe = { action: 'own', tileId: newPos, dice: PROPERTY_OWNER_DICE, owner: me };
    } else {
      // Landing on someone ELSE's cafe tries to SEIZE it. Event-card precedence mirrors the
      // house: a 🗝️ `house-steal` card ALWAYS takes it (overriding protection); a 🏡
      // `house-protect` card on the owner BLOCKS a plain landing-steal. So
      // `steal = cardSteal || !ownerProtected`.
      const oldOwner = { displayName: existing.owner_name, profileImage: existing.owner_image };
      const cardSteal = ownsEffectKind(getViewerCardCounts(twitchId), 'house-steal');
      const ownerProtected = ownsEffectKind(getViewerCardCounts(existing.owner_id), 'house-protect');
      const steal = cardSteal || !ownerProtected;
      if (steal) {
        setCafeOwner(newPos, twitchId, viewer.display_name, viewer.profile_image ?? '');
        // The 🗝️/🏡 clash only "engages" (and animates) when the key actually beat a shield.
        const overrode = cardSteal && ownerProtected;
        if (overrode) { consumeKind(twitchId, 'house-steal'); consumeKind(existing.owner_id, 'house-protect'); }
        cafe = {
          action: 'steal', tileId: newPos, oldOwner, owner: me,
          forcedBy: overrode ? effectLabel('house-steal') : null,
          stealCard: overrode ? eventCard('house-steal') : null,
          brokeCard: overrode ? eventCard('house-protect') : null,
        };
      } else {
        // 🏡 protected — the owner keeps their cafe; nothing is seized.
        consumeKind(existing.owner_id, 'house-protect'); // 🏡 defended → used up
        cafe = {
          action: 'protected', tileId: newPos, owner: oldOwner, visitor: me,
          blockedBy: effectLabel('house-protect'), protectCard: eventCard('house-protect'),
        };
      }
    }
  }

  // Cafe toll (PASS-BY): any owned cafe the move passed OVER (strictly between the start
  // and the landing tile — landing on it is the steal above) charges the roller a capped %
  // of their coins, paid to the owner. The passer's LOSS cards (Halved / −25% / Loss Blocked)
  // DO apply here, and ride their OWN cardActivation so the overlay can animate the card on
  // the pass — separately from the landing tile's card.
  let cafeToll: object | null = null;
  for (let step = 1; step < dice; step++) {
    const pos = (fromTile + step) % BOARD_SIZE;
    if (BOARD[pos].type !== 'cafe') continue;
    const c = getCafe(pos);
    if (!c || c.owner_id === twitchId) continue; // unowned, or it's the roller's own cafe
    const base = Math.min(CAFE_TOLL_CAP, Math.max(CAFE_TOLL_MIN, Math.floor(viewer.coins * CAFE_TOLL_PERCENT)));
    // Loss cards reduce what's paid (cardCoins returns the softened, still-negative delta).
    const payCC = cardCoins(twitchId, -base);
    let paid = Math.min(-payCC.coins, Math.max(0, newCoins)); // >= 0, can't pay more than you hold
    if (paid > 0) {
      newCoins -= paid;
      newWeeklyCoins = Math.max(0, newWeeklyCoins - paid);
      adjustCoins(c.owner_id, paid); // owner receives what was actually paid
    }
    cafeToll = {
      tileId: pos, owner: { displayName: c.owner_name, profileImage: c.owner_image },
      amount: paid, cardActivation: payCC.activated, // the toll's own card (loss-reducer), animated on the pass
    };
    break; // a single roll passes at most one cafe (only one cafe tile on the board)
  }

  // Gamble tile: roll a SECOND die; win/lose that share of the player's CURRENT coins.
  let gamble: object | null = null;
  if (effect.type === 'gamble') {
    const gambleDie = rollDice();
    const pct = GAMBLE_OUTCOMES[gambleDie] ?? 0;
    let amount = Math.round(viewer.coins * pct);
    if (pct > 0) amount = Math.max(amount, GAMBLE_MIN_GAIN); // wins are never trivial
    const cc = cardCoins(twitchId, amount);                  // cards apply to the gamble too
    if (cc.activated) cardActivation = cc.activated;
    amount = cc.coins;
    newCoins = Math.max(0, newCoins + amount);
    newWeeklyCoins = Math.max(0, newWeeklyCoins + amount);
    const pctLabel = `${pct > 0 ? '+' : ''}${Math.round(pct * 100)}%`;
    const message = gambleDie === 6
      ? `🎲 ${gambleDie} — JACKPOT ${pctLabel}! +${amount} coins!`
      : amount > 0
      ? `🎲 ${gambleDie} — Win ${pctLabel}! +${amount} coins!`
      : amount < 0
      ? `🎲 ${gambleDie} — Bust ${pctLabel}! ${amount} coins`
      : `🎲 ${gambleDie} — ${pctLabel}, no coins to risk`;
    gamble = { die: gambleDie, pct, amount, message };
  }

  // Jackpot tile: win the WHOLE hidden pot, then it reseeds to the floor.
  let jackpot: object | null = null;
  if (effect.type === 'jackpot') {
    const pot = getJackpotPot();
    const cc = cardCoins(twitchId, pot);   // gain cards boost the jackpot payout
    if (cc.activated) cardActivation = cc.activated;
    const amount = cc.coins;
    newCoins += amount;
    newWeeklyCoins += amount;
    resetJackpotPot();
    jackpot = { amount };
  }

  const newTotalTiles = viewer.total_tiles + dice;
  const newLaps = viewer.laps + lapsGained;

  // Spend one die — DAILY first, watchtime second, the one-time welcome bag last.
  let newDaily = viewer.daily_dice;
  let newWatch = viewer.watch_dice;
  let newWelcome = viewer.welcome_dice;
  let spentBucket: 'watch' | 'daily' | 'welcome';
  if (newDaily > 0) { newDaily -= 1; spentBucket = 'daily'; }
  else if (newWatch > 0) { newWatch -= 1; spentBucket = 'watch'; }
  else { newWelcome -= 1; spentBucket = 'welcome'; }

  // A roll-again tile refunds the die to whichever bucket it was spent from (the
  // welcome bag isn't capped, so its refund can sit above DICE_CAP).
  if (extraRoll) {
    if (spentBucket === 'watch') newWatch = Math.min(newWatch + 1, DICE_CAP);
    else if (spentBucket === 'daily') newDaily = Math.min(newDaily + 1, DICE_CAP);
    else newWelcome += 1;
  }
  // Landing on your OWN house/cafe pays a free die into the daily bucket (capped).
  if (propertyDie > 0) newDaily = Math.min(newDaily + propertyDie, DICE_CAP);
  const newDice = newDaily + newWatch + newWelcome;

  updateViewerState(twitchId, {
    coins: newCoins,
    weekly_coins: newWeeklyCoins,
    total_tiles: newTotalTiles,
    laps: newLaps,
    position: newPos,
    daily_dice: newDaily,
    watch_dice: newWatch,
    welcome_dice: newWelcome,
    skip_next: newSkipNext,
  });

  // All-time stats: money earned this roll (net positive) + one die used per roll.
  // Every roll spends a die to roll (count drops → +1); a roll-again tile then hands a
  // die BACK (a separate gain) so it's still +1, not 0. The second-phase dice of
  // duel/house/gamble/jackpot aren't pool dice and never add (this fires once per roll).
  addRollStats(twitchId, newCoins - viewer.coins, 1);

  broadcast({
    // A jailbreak rides the SAME landing payload as a roll (so the destination tile's
    // effect animates) but as a 'jail-attempt' so the overlay plays the break-out first.
    type: escapeInfo ? 'jail-attempt' : 'roll',
    ...(escapeInfo ? { escaped: true, escapeDie: escapeInfo.escapeDie, move: dice } : {}),
    twitchId,
    username: viewer.username,
    displayName: viewer.display_name,
    profileImage: viewer.profile_image,
    dice,
    fromTile,
    toTile: newPos,
    passedStart,
    salary,
    effect,
    newCoins,
    weeklyCoinsBefore: viewer.weekly_coins, // pre-roll weekly balance → badge starts here…
    weeklyCoins: newWeeklyCoins,            // …then slot-rolls to this final value after landing
    weeklyRankBefore,                       // rank shown at the START (pre-roll)…
    weeklyRank: getWeeklyRank(twitchId),    // …then the badge refreshes to THIS post-roll rank on settle
    skin: viewer.skin ?? null,              // chosen Fat Animal (null = profile-pic-only)
    newLaps,
    newDice,
    dailyDice: newDaily,
    watchDice: newWatch,
    welcomeDice: newWelcome,
    extraRoll,
    welcome,
    startPack,
    booster,
    duel,
    house,
    cafe,
    cafeToll,
    gamble,
    jackpot,
    cardActivation,
    // {index, multi, last} — `last` tells the overlay to keep the board UP between throws and drop
    // it only on the final one. DAILY phase: the turn throws ALL daily dice, so `last` = "no daily
    // dice remain" (a roll-again refund / property die bumps `newDaily` → keeps going). WATCH phase
    // (`!roll N` once daily is gone): ends when the requested count is reached (`index >= count-1`)
    // OR no dice remain (`newDice <= 0`). A single `!roll` (non-multi) is always `last`.
    seq: seq
      ? {
          index: seq.index,
          multi: seq.multi,
          last: seq.multi
            ? (seq.phase === 'daily' ? newDaily <= 0 : (newDice <= 0 || seq.index >= seq.count - 1))
            : true,
        }
      : null,
  });

  // Push fresh leaderboard after every roll
  broadcast({ type: 'leaderboard', ...lbPayload() });

  // ── Human-readable event log (dashboard activity feed) ──────────────────────
  const landed = BOARD[newPos];
  const net = newCoins - viewer.coins;
  const bits: string[] = [`🎲${dice} → ${landed.label || landed.type} (#${newPos})`];
  if (escapeInfo) bits.unshift(escapeInfo.escapeDie >= 4 ? '🔓 jail-break' : '⛓️ jailed');
  if (passedStart) bits.push(newPos === 0 ? `🎯 START +💰${salary}` : `🏁 +💰${salary}`);
  if (effect.type === 'coin' || effect.type === 'bonus') bits.push(`+💰${effect.coins}`);
  if ((effect.type === 'tax' || effect.type === 'tax-percent') && typeof effect.coins === 'number') bits.push(`💸${effect.coins}`);
  if (cafeToll) bits.push(`☕ toll −💰${(cafeToll as any).amount} → ${(cafeToll as any).owner.displayName}`);
  if (duel && !(duel as any).skipped) { const d = duel as any; bits.push(d.win ? `⚔️ beat ${d.opponent.displayName} (+💰${d.amount})` : `⚔️ vs ${d.opponent.displayName} (lost)`); }
  if (house) { const h = house as any; bits.push(`🏠 ${h.action}${h.amount ? ' 💰' + h.amount : ''}`); }
  if (cafe) { const c = cafe as any; bits.push(`☕ ${c.action}${c.dice ? ' (🎲×' + c.dice + ')' : ''}`); }
  if (gamble) { const g = gamble as any; bits.push(`🎰 ${g.amount >= 0 ? '+' : ''}💰${g.amount}`); }
  if (jackpot) bits.push(`💰 JACKPOT +${(jackpot as any).amount}`);
  if (booster) bits.push(`🎴 ${(booster as any).cards.length} card(s)`);
  if (cardActivation) bits.push(`${(cardActivation as any).icon || '✨'} ${(cardActivation as any).effectLabel}`);
  bits.push(`= 💰${newWeeklyCoins} (#${getWeeklyRank(twitchId)})`);
  recordEvent({
    twitchId, displayName: viewer.display_name,
    type: escapeInfo ? 'jail' : (cafe ? 'cafe' : house ? 'house' : duel ? 'duel' : jackpot ? 'jackpot' : 'roll'),
    summary: bits.join('  ·  '),
    detail: { dice, fromTile, toTile: newPos, net, salary, newCoins, newWeeklyCoins },
  });
  return true; // a roll happened → processTurn may continue the turn
}

// ── A full TURN (one redeem / !roll / chat command) ───────────────────────────
// TWO PHASES:
//   • DAILY phase — if the player has daily dice, a `!roll` (or `!roll N`) ALWAYS throws ALL of
//     them in one seamless multi-throw turn; `count` is IGNORED here. (A roll-again refund /
//     property die tops the daily bucket back up, so the phase naturally continues.)
//   • WATCH phase — once daily dice are gone, `count` governs the watch/welcome dice: `!roll` = 1
//     die, `!roll N` / `!rollN` = up to N dice. A redeem is always count 1.
// Multi-throws play as one sequence — the overlay keeps the board UP between throws, drops it on
// the last. Debounce lives here so the rapid per-throw loop isn't swallowed (it only guards
// duplicate external deliveries).
async function processTurn(
  twitchId: string,
  username: string,
  displayName: string,
  profileImage: string,
  count = 1,
): Promise<void> {
  const lastRoll = recentRolls.get(twitchId) ?? 0;
  if (Date.now() - lastRoll < ROLL_DEBOUNCE_MS) return;
  recentRolls.set(twitchId, Date.now());

  count = Math.max(1, Math.min(Math.floor(count) || 1, MAX_ROLL_COUNT));
  const v = getOrCreateViewer(twitchId, username, displayName, profileImage);

  // DAILY phase: throw the WHOLE daily bucket (count ignored). `multi: true` so the board stays up.
  if (v.daily_dice > 0) {
    for (let index = 0; index < 60; index++) { // hard cap as a safety net
      const cur = getViewer(twitchId);
      if (!cur || cur.daily_dice <= 0) break;
      const rolled = await processRoll(twitchId, username, displayName, profileImage, { index, multi: true, count: 0, phase: 'daily' });
      if (!rolled) break; // no dice / failed jail-escape ends the turn early
    }
    return;
  }

  // WATCH/WELCOME phase: `count` throws, stopping early the moment the player runs out.
  const multi = count > 1;
  for (let index = 0; index < count; index++) {
    // After the first throw, stop silently once the watch/welcome dice run out. (The first throw
    // always runs so processRoll can show the no-dice popup if they had none to begin with.)
    if (index > 0) {
      const cur = getViewer(twitchId);
      if (!cur || cur.watch_dice + cur.welcome_dice <= 0) break;
    }
    const rolled = await processRoll(twitchId, username, displayName, profileImage, { index, multi, count, phase: 'watch' });
    if (!rolled) break;
  }
}

// ── Fastify setup ────────────────────────────────────────────────────────────

const app = Fastify({ logger: false });
app.register(fastifyCors, { origin: '*' });
app.register(fastifyWebSocket);
app.register(fastifyStatic, {
  root: path.join(__dirname, '..', '..', 'overlay'),
  prefix: '/',
  // Don't let the browser cache overlay assets — so swapping a card PNG (or editing
  // js/css) shows up on a plain refresh instead of serving a stale copy.
  cacheControl: false,
  setHeaders: (res) => { res.setHeader('Cache-Control', 'no-cache'); },
});

// WebSocket endpoint
app.register(async (instance: FastifyInstance) => {
  const wsHandler: WebsocketHandler = (socket) => {
    clients.add(socket);
    socket.send(JSON.stringify(buildState()));
    socket.on('close', () => clients.delete(socket));
  };
  instance.get('/ws', { websocket: true }, wsHandler);
});

// OAuth routes
app.get('/auth/login', async (_req: any, reply: any) => {
  const { authUrl } = await setupTwitch(CLIENT_ID, CLIENT_SECRET, BROADCASTER_ID, REWARD_ID, REWARD_TITLE, {
    onRoll: processTurn,
    onLeaderboard: broadcastShowLeaderboard,
    onReset: handleResetCommand,
    onInventory: broadcastInventory,
    onCollection: broadcastCollection,
    onDice: broadcastDice,
    onMoney: broadcastMoney,
    onHouses: broadcastHouses,
    onMap: broadcastBoardMap,
    onRules: broadcastRules,
    onSkins: broadcastSkins,
    onSetSkin: handleSetSkin,
    onSetSkinByName: handleSetSkinByName,
    skinNames: animalCommandNames(),
  });
  if (authUrl) return reply.redirect(authUrl);
  return { status: 'already authenticated' };
});

app.get('/auth/callback', async (req: any, reply: any) => {
  const code = (req.query as any).code as string;
  await exchangeCode(CLIENT_ID, CLIENT_SECRET, code);
  await setupTwitch(CLIENT_ID, CLIENT_SECRET, BROADCASTER_ID, REWARD_ID, REWARD_TITLE, {
    onRoll: processTurn,
    onLeaderboard: broadcastShowLeaderboard,
    onReset: handleResetCommand,
    onInventory: broadcastInventory,
    onCollection: broadcastCollection,
    onDice: broadcastDice,
    onMoney: broadcastMoney,
    onHouses: broadcastHouses,
    onMap: broadcastBoardMap,
    onRules: broadcastRules,
    onSkins: broadcastSkins,
    onSetSkin: handleSetSkin,
    onSetSkinByName: handleSetSkinByName,
    skinNames: animalCommandNames(),
  });
  return reply.redirect('/?auth=success');
});

// Test roll endpoint (works without Twitch). `?count=N` simulates `!roll N` (default 1).
app.get('/api/roll', async (req: any, _reply: any) => {
  const q = req.query as Record<string, string>;
  const username = q.username ?? 'TestViewer';
  const twitchId = q.twitchId ?? `test_${username.toLowerCase()}`;
  const profileImage = q.profileImage ?? '';
  const count = q.count ? Number(q.count) : 1;
  await processTurn(twitchId, username.toLowerCase(), username, profileImage, count);
  return { ok: true };
});

// Test: trigger the "skipped" jail animation without needing skip_next set
app.get('/api/test/skip', async (req: any) => {
  const q = req.query as Record<string, string>;
  const username = q.username ?? 'TestViewer';
  const twitchId = q.twitchId ?? `test_${username.toLowerCase()}`;
  const viewer = getViewer(twitchId);
  broadcast({
    type: 'skipped',
    twitchId,
    displayName: viewer?.display_name ?? username,
    profileImage: viewer?.profile_image ?? '',
    position: viewer?.position ?? 0,
  });
  return { ok: true };
});

// Test: preview a Duel (force outcome with ?win=1|0). Pure broadcast, no coin transfer.
app.get('/api/test/duel', async (req: any) => {
  const q = req.query as Record<string, string>;
  const username = q.username ?? 'TestViewer';
  const twitchId = q.twitchId ?? `test_${username.toLowerCase()}`;
  const viewer = getOrCreateViewer(twitchId, username.toLowerCase(), username, q.profileImage ?? '');

  const rivals = getWeeklyLeaderboard().filter((o: any) => o.twitch_id !== twitchId);
  const opp: any = rivals.length ? rivals[Math.floor(Math.random() * rivals.length)] : null;
  const oppName = opp ? opp.display_name : 'RivalBot';
  const oppImg = opp ? opp.profile_image : '';
  // ?broke=1 → force a penniless rival (demo "won, but nothing to steal"). Otherwise use
  // a 400 sample bankroll when the rival is broke, so the WIN/card demo has something to steal.
  const oppCoins = q.broke === '1' || q.broke === 'true' ? 0 : ((opp && getViewer(opp.twitch_id)?.coins) || 400);

  // ?protect=1 → the rival's ⚔️ duel-protect card repels the attack (forces a loss).
  const protect = q.protect === '1' || q.protect === 'true';
  // Force the outcome if ?win is given, else random dice. ?win takes precedence over
  // ?protect for the dice so `protect=1&win=0` exercises "defender wins on the dice,
  // protect card stays dormant" (the card only engages when the attacker out-rolls).
  let attackerDie: number, defenderDie: number;
  if (q.win === '1')         { attackerDie = 6; defenderDie = 2; }
  else if (q.win === '0')    { attackerDie = 2; defenderDie = 5; }
  else if (protect)          { attackerDie = 6; defenderDie = 2; } // would win, but repelled
  else { attackerDie = rollDice(); defenderDie = rollDice(); }
  const attackerOutrolled = attackerDie > defenderDie;
  const protectionEngaged = protect && attackerOutrolled;
  const win = attackerOutrolled && !protect;
  let amount = win ? Math.floor(oppCoins * 0.25) : 0;

  // ?activate=<cardId> → a coin card boosts the steal (preview its activation).
  let cardActivation: any = null;
  if (q.activate && CARD_BY_ID[q.activate] && win && amount > 0) {
    const res = applyCardEffects(amount, [q.activate]);
    amount = res.coins;
    cardActivation = res.activated;
  }

  const target = BOARD.findIndex((t) => t.type === 'duel');
  const dice = 3;
  const fromTile = (target - dice + BOARD.length) % BOARD.length;
  broadcast({
    type: 'roll', twitchId, username, displayName: viewer.display_name, profileImage: viewer.profile_image ?? '',
    dice, fromTile, toTile: target, passedStart: false, effect: resolveTileEffect(BOARD[target]),
    newCoins: viewer.coins + amount, newLaps: 0, newDice: viewer.daily_dice + viewer.watch_dice,
    weeklyCoinsBefore: viewer.weekly_coins, weeklyCoins: Math.max(0, viewer.weekly_coins + amount),
    weeklyRankBefore: q.rank ? Number(q.rank) : getWeeklyRank(twitchId),
    weeklyRank: q.rank ? Number(q.rank) : getWeeklyRank(twitchId),
    dailyDice: viewer.daily_dice, watchDice: viewer.watch_dice, extraRoll: false, booster: null, cardActivation,
    skin: q.myskin || viewer.skin || null,   // attacker's animal (?myskin= forces it without equipping)
    duel: {
      opponent: { displayName: oppName, profileImage: oppImg }, attackerDie, defenderDie, win, amount,
      opponentSkin: q.oppskin || (opp ? getViewer(opp.twitch_id)?.skin : null) || null, // ?oppskin= to force
      // Weekly money + rank before/after for both sides (the test rival uses a 400 sample bankroll).
      attackerCoinsBefore: viewer.weekly_coins, attackerCoins: Math.max(0, viewer.weekly_coins + amount),
      defenderCoinsBefore: Math.max(0, oppCoins), defenderCoins: Math.max(0, oppCoins - amount),
      defenderRankBefore: opp ? getWeeklyRank(opp.twitch_id) : null,
      defenderRank: opp ? getWeeklyRank(opp.twitch_id) : null,
      defenderProtected: protectionEngaged ? effectLabel('duel-protect') : null,
      defenderCard: protectionEngaged ? eventCard('duel-protect') : null,
    },
  });
  return { ok: true, opponent: oppName, attackerDie, defenderDie, win, amount };
});

// Test: preview a House Rent event. ?action=build|collect|rent|steal (default build),
// optional ?die=1..6. Mutates real house ownership so the board stays consistent.
app.get('/api/test/house', async (req: any) => {
  const q = req.query as Record<string, string>;
  const username = q.username ?? 'TestViewer';
  const twitchId = q.twitchId ?? `test_${username.toLowerCase()}`;
  const viewer = getOrCreateViewer(twitchId, username.toLowerCase(), username, q.profileImage ?? '');
  const action = q.action ?? 'build';

  const target = q.tile ? Number(q.tile) : BOARD.findIndex((t) => t.type === 'house');
  if (target < 0 || BOARD[target]?.type !== 'house') return { ok: false, error: 'no house tile' };
  const me = { displayName: viewer.display_name, profileImage: viewer.profile_image ?? '' };
  const landlord = { displayName: 'Landlord', profileImage: '', id: `test_landlord` };
  // ?activate=<cardId> → a coin card adjusts the gain (collect) / loss (rent), to preview it.
  const actCard = q.activate && CARD_BY_ID[q.activate] ? q.activate : null;
  let cardActivation: any = null;

  let house: any;
  if (action === 'build') {
    clearAllHouses(); // fresh empty plot for the demo
    setHouseOwner(target, twitchId, viewer.display_name, viewer.profile_image ?? '');
    house = { action: 'build', tileId: target, owner: me };
  } else if (action === 'collect') {
    // Owner landing on their own house now gets a FREE DIE (not coins).
    setHouseOwner(target, twitchId, viewer.display_name, viewer.profile_image ?? '');
    house = { action: 'collect', tileId: target, dice: PROPERTY_OWNER_DICE, owner: me };
  } else if (action === 'steal') {
    setHouseOwner(target, landlord.id, landlord.displayName, landlord.profileImage); // owned by someone else first
    setHouseOwner(target, twitchId, viewer.display_name, viewer.profile_image ?? ''); // visitor seizes it
    // ?card=1 → demo a 🗝️ always-steal overriding a 🏡 protected house (non-6 die + forcedBy).
    const viaCard = q.card === '1' || q.card === 'true';
    house = {
      action: 'steal', tileId: target, die: viaCard ? (q.die ? Number(q.die) : 3) : 6,
      oldOwner: { displayName: landlord.displayName, profileImage: landlord.profileImage }, owner: me,
      forcedBy: viaCard ? effectLabel('house-steal') : null,
      stealCard: viaCard ? eventCard('house-steal') : null,
      brokeCard: viaCard ? eventCard('house-protect') : null, // demo always shows the override clash
    };
  } else {
    // rent (1–5) — for the preview, fall back to a sample amount when the test
    // viewer has no coins, so the rent-payment animation always has something to show.
    setHouseOwner(target, landlord.id, landlord.displayName, landlord.profileImage);
    const die = q.die ? Number(q.die) : (Math.floor(Math.random() * 5) + 1);
    let amount = Math.floor(viewer.coins * HOUSE_RENT_PERCENT) || 30;
    if (actCard) { const res = applyCardEffects(-amount, [actCard]); amount = -res.coins; cardActivation = res.activated; } // loss card reduces what's paid
    house = { action: 'rent', tileId: target, die, amount, owner: { displayName: landlord.displayName, profileImage: landlord.profileImage }, visitor: me };
  }

  const dice = 2;
  const fromTile = (target - dice + BOARD.length) % BOARD.length;
  broadcast({
    type: 'roll', twitchId, username, displayName: viewer.display_name, profileImage: viewer.profile_image ?? '',
    dice, fromTile, toTile: target, passedStart: false, effect: resolveTileEffect(BOARD[target]),
    newCoins: viewer.coins, newLaps: 0,
    newDice: viewer.daily_dice + viewer.watch_dice + (house.action === 'collect' ? PROPERTY_OWNER_DICE : 0),
    weeklyCoinsBefore: viewer.weekly_coins,
    weeklyCoins: Math.max(0, viewer.weekly_coins + (house.action === 'rent' ? -(house.amount || 0) : 0)),
    weeklyRank: q.rank ? Number(q.rank) : getWeeklyRank(twitchId),
    dailyDice: viewer.daily_dice + (house.action === 'collect' ? PROPERTY_OWNER_DICE : 0), watchDice: viewer.watch_dice, extraRoll: false, booster: null, duel: null,
    house, cardActivation,
  });
  return { ok: true, house };
});

// Test: preview a Cafe event. ?action=build|steal|toll|own (default build). build/steal/own
// mutate real cafe ownership (so the board stays consistent); toll mutates real coins like a
// real pass-by. ?amount= forces the toll; ?activate=<cardId> previews a loss card on the toll.
app.get('/api/test/cafe', async (req: any) => {
  const q = req.query as Record<string, string>;
  const username = q.username ?? 'TestViewer';
  const twitchId = q.twitchId ?? `test_${username.toLowerCase()}`;
  const viewer = getOrCreateViewer(twitchId, username.toLowerCase(), username, q.profileImage ?? '');
  const action = q.action ?? 'build';

  const target = q.tile ? Number(q.tile) : BOARD.findIndex((t) => t.type === 'cafe');
  if (target < 0 || BOARD[target]?.type !== 'cafe') return { ok: false, error: 'no cafe tile' };
  const me = { displayName: viewer.display_name, profileImage: viewer.profile_image ?? '' };
  const landlord = { displayName: 'CafeBot', profileImage: '', id: `test_cafebot` };

  let cafe: any = null;
  let cafeToll: any = null;
  let newCoins = viewer.coins;
  let newWeekly = viewer.weekly_coins;
  let newDice = viewer.daily_dice + viewer.watch_dice + viewer.welcome_dice;

  if (action === 'build') {
    clearAllCafes();
    setCafeOwner(target, twitchId, viewer.display_name, viewer.profile_image ?? '');
    cafe = { action: 'build', tileId: target, owner: me };
  } else if (action === 'own') {
    setCafeOwner(target, twitchId, viewer.display_name, viewer.profile_image ?? '');
    cafe = { action: 'own', tileId: target, dice: PROPERTY_OWNER_DICE, owner: me };
    newDice += PROPERTY_OWNER_DICE; // preview the free-die count bump
  } else if (action === 'steal' || action === 'protected') {
    setCafeOwner(target, landlord.id, landlord.displayName, landlord.profileImage); // owned by someone else first
    const owner = { displayName: landlord.displayName, profileImage: landlord.profileImage };
    // ?protect=1 → owner has 🏡 (blocks a plain steal). ?card=1 → visitor has 🗝️ (overrides 🏡).
    const ownerProtected = q.protect === '1' || q.protect === 'true' || action === 'protected';
    const viaCard = q.card === '1' || q.card === 'true';
    const steal = viaCard || !ownerProtected;
    if (steal) {
      setCafeOwner(target, twitchId, viewer.display_name, viewer.profile_image ?? ''); // visitor seizes it
      const overrode = viaCard && ownerProtected;
      cafe = {
        action: 'steal', tileId: target, oldOwner: owner, owner: me,
        forcedBy: overrode ? effectLabel('house-steal') : null,
        stealCard: overrode ? eventCard('house-steal') : null,
        brokeCard: overrode ? eventCard('house-protect') : null,
      };
    } else {
      cafe = {
        action: 'protected', tileId: target, owner, visitor: me,
        blockedBy: effectLabel('house-protect'), protectCard: eventCard('house-protect'),
      };
    }
  } else {
    // toll — a different player owns the cafe; the viewer "passes" it and pays.
    setCafeOwner(target, landlord.id, landlord.displayName, landlord.profileImage);
    const base = q.amount ? Number(q.amount)
      : Math.min(CAFE_TOLL_CAP, Math.max(CAFE_TOLL_MIN, Math.floor(viewer.coins * CAFE_TOLL_PERCENT)));
    // ?activate=<cardId> → preview a loss card softening the toll.
    let cardActivation: any = null;
    let paid = base;
    if (q.activate && CARD_BY_ID[q.activate]) {
      const res = applyCardEffects(-base, [q.activate]); paid = -res.coins; cardActivation = res.activated;
    }
    paid = Math.min(paid, Math.max(0, viewer.coins));
    newCoins = Math.max(0, viewer.coins - paid);
    newWeekly = Math.max(0, viewer.weekly_coins - paid);
    if (paid > 0) adjustCoins(landlord.id, paid);
    cafeToll = { tileId: target, owner: { displayName: landlord.displayName, profileImage: landlord.profileImage }, amount: paid, cardActivation };
  }

  // For build/steal/own land ON the cafe; for a toll, land two tiles past it (a "pass").
  const toTile = action === 'toll' ? (target + 2) % BOARD.length : target;
  const dice = action === 'toll' ? 3 : 2;
  const fromTile = (toTile - dice + BOARD.length) % BOARD.length;
  const landEffect = resolveTileEffect(BOARD[toTile]);
  // For the toll preview, ALSO apply the landing tile's coin effect (so the badge reflects
  // the toll AND the tile you land on — exactly like real play, where both are applied).
  // ?landCard=<gainCardId> → the LANDING tile's gain card activates too — so you can preview
  // a pass-by loss card AND a landing gain card firing back-to-back (the overlap case).
  let landCardActivation: any = null;
  if (action === 'toll' && typeof landEffect.coins === 'number' && landEffect.coins !== 0) {
    let coins = landEffect.coins;
    if (q.landCard && CARD_BY_ID[q.landCard]) {
      const res = applyCardEffects(coins, [q.landCard]);
      coins = res.coins; landCardActivation = res.activated;
      landEffect.coins = coins; // the card shows the boosted amount; suppress the bottom number
    }
    newCoins = Math.max(0, newCoins + coins);
    newWeekly = Math.max(0, newWeekly + coins);
  }
  if (action === 'toll') {
    updateViewerState(twitchId, {
      coins: newCoins, weekly_coins: newWeekly,
      total_tiles: viewer.total_tiles, laps: viewer.laps, position: viewer.position,
      daily_dice: viewer.daily_dice, watch_dice: viewer.watch_dice, welcome_dice: viewer.welcome_dice, skip_next: viewer.skip_next,
    });
  }
  broadcast({
    type: 'roll', twitchId, username, displayName: viewer.display_name, profileImage: viewer.profile_image ?? '',
    dice, fromTile, toTile, passedStart: false, effect: landEffect,
    newCoins, newLaps: 0, newDice,
    weeklyCoinsBefore: viewer.weekly_coins, weeklyCoins: newWeekly, weeklyRank: q.rank ? Number(q.rank) : getWeeklyRank(twitchId),
    dailyDice: viewer.daily_dice + (action === 'own' ? PROPERTY_OWNER_DICE : 0), watchDice: viewer.watch_dice, extraRoll: false,
    booster: null, duel: null, house: null, cafe, cafeToll, gamble: null, jackpot: null, cardActivation: landCardActivation,
  });
  return { ok: true, cafe, cafeToll, landCardActivation };
});

// Test: preview a Gamble (force the gamble die with ?die=1..6). Mutates real coins
// like a real landing so the leaderboard stays consistent.
app.get('/api/test/gamble', async (req: any) => {
  const q = req.query as Record<string, string>;
  const username = q.username ?? 'TestViewer';
  const twitchId = q.twitchId ?? `test_${username.toLowerCase()}`;
  const viewer = getOrCreateViewer(twitchId, username.toLowerCase(), username, q.profileImage ?? '');

  const gambleDie = q.die ? Number(q.die) : (Math.floor(Math.random() * 6) + 1);
  const pct = GAMBLE_OUTCOMES[gambleDie] ?? 0;
  const base = viewer.coins || 200; // sample bankroll so a LOSS preview always shows something
  let amount = Math.round(base * pct);
  if (pct > 0) amount = Math.max(amount, GAMBLE_MIN_GAIN);
  // ?activate=<cardId> → a coin card adjusts the gamble result (preview its activation).
  let cardActivation: any = null;
  if (q.activate && CARD_BY_ID[q.activate] && amount !== 0) {
    const res = applyCardEffects(amount, [q.activate]); amount = res.coins; cardActivation = res.activated;
  }
  const newCoins = Math.max(0, viewer.coins + amount);
  const newWeekly = Math.max(0, viewer.weekly_coins + amount);
  updateViewerState(twitchId, {
    coins: newCoins, weekly_coins: newWeekly,
    total_tiles: viewer.total_tiles, laps: viewer.laps, position: viewer.position,
    daily_dice: viewer.daily_dice, watch_dice: viewer.watch_dice, welcome_dice: viewer.welcome_dice, skip_next: viewer.skip_next,
  });
  const pctLabel = `${pct > 0 ? '+' : ''}${Math.round(pct * 100)}%`;
  const message = gambleDie === 6 ? `🎲 ${gambleDie} — JACKPOT ${pctLabel}! +${amount} coins!`
    : amount > 0 ? `🎲 ${gambleDie} — Win ${pctLabel}! +${amount} coins!`
    : amount < 0 ? `🎲 ${gambleDie} — Bust ${pctLabel}! ${amount} coins`
    : `🎲 ${gambleDie} — ${pctLabel}, no coins to risk`;

  const target = BOARD.findIndex((t) => t.type === 'gamble');
  const dice = 2;
  const fromTile = (target - dice + BOARD.length) % BOARD.length;
  broadcast({
    type: 'roll', twitchId, username, displayName: viewer.display_name, profileImage: viewer.profile_image ?? '',
    dice, fromTile, toTile: target, passedStart: false, effect: resolveTileEffect(BOARD[target]),
    newCoins, newLaps: 0, newDice: viewer.daily_dice + viewer.watch_dice,
    weeklyCoinsBefore: viewer.weekly_coins, weeklyCoins: newWeekly, weeklyRank: q.rank ? Number(q.rank) : getWeeklyRank(twitchId),
    dailyDice: viewer.daily_dice, watchDice: viewer.watch_dice, extraRoll: false, booster: null, duel: null,
    house: null, gamble: { die: gambleDie, pct, amount, message }, cardActivation,
  });
  return { ok: true, gamble: { die: gambleDie, pct, amount } };
});

// Test: win the Jackpot. Pays the current pot (or a forced ?amount=) to the viewer
// and reseeds the pot — mutates real state like a real landing. Optional ?fill=N adds
// to the pot first (to preview a big payout without grinding tax tiles).
app.get('/api/test/jackpot', async (req: any) => {
  const q = req.query as Record<string, string>;
  const username = q.username ?? 'TestViewer';
  const twitchId = q.twitchId ?? `test_${username.toLowerCase()}`;
  const viewer = getOrCreateViewer(twitchId, username.toLowerCase(), username, q.profileImage ?? '');

  if (q.fill) addToJackpotPot(Number(q.fill));
  let amount = q.amount ? Number(q.amount) : getJackpotPot();
  // ?activate=<cardId> → a gain card boosts the payout (preview its activation).
  let cardActivation: any = null;
  if (q.activate && CARD_BY_ID[q.activate] && amount > 0) {
    const res = applyCardEffects(amount, [q.activate]); amount = res.coins; cardActivation = res.activated;
  }
  const newCoins = viewer.coins + amount;
  const newWeekly = viewer.weekly_coins + amount;
  resetJackpotPot();
  updateViewerState(twitchId, {
    coins: newCoins, weekly_coins: newWeekly,
    total_tiles: viewer.total_tiles, laps: viewer.laps, position: viewer.position,
    daily_dice: viewer.daily_dice, watch_dice: viewer.watch_dice, welcome_dice: viewer.welcome_dice, skip_next: viewer.skip_next,
  });

  const target = BOARD.findIndex((t) => t.type === 'jackpot');
  const dice = 2;
  const fromTile = (target - dice + BOARD.length) % BOARD.length;
  broadcast({
    type: 'roll', twitchId, username, displayName: viewer.display_name, profileImage: viewer.profile_image ?? '',
    dice, fromTile, toTile: target, passedStart: false, effect: resolveTileEffect(BOARD[target]),
    newCoins, newLaps: 0, newDice: viewer.daily_dice + viewer.watch_dice,
    weeklyCoinsBefore: viewer.weekly_coins, weeklyCoins: newWeekly, weeklyRank: q.rank ? Number(q.rank) : getWeeklyRank(twitchId),
    dailyDice: viewer.daily_dice, watchDice: viewer.watch_dice, extraRoll: false, booster: null, duel: null,
    house: null, gamble: null, jackpot: { amount }, cardActivation,
  });
  return { ok: true, jackpot: { amount } };
});

// Test: read / fill the hidden jackpot pot (debug helper).
app.get('/api/admin/jackpot', async (req: any) => {
  const q = req.query as Record<string, string>;
  if (q.fill) addToJackpotPot(Number(q.fill));
  if (q.reset) resetJackpotPot();
  return { ok: true, pot: getJackpotPot() };
});

// Test: preview a jail escape-roll (force ?die=1..6). Pure broadcast, no state change.
app.get('/api/test/jail', async (req: any) => {
  const q = req.query as Record<string, string>;
  const username = q.username ?? 'TestViewer';
  const twitchId = q.twitchId ?? `test_${username.toLowerCase()}`;
  const viewer = getOrCreateViewer(twitchId, username.toLowerCase(), username, q.profileImage ?? '');
  const escapeDie = q.die ? Number(q.die) : Math.floor(Math.random() * 6) + 1;
  const escaped = escapeDie >= 4;
  const move = escapeDie === 6 ? 6 : escaped ? 2 : 0;
  const fromTile = viewer.position;
  const adv = escaped ? advancePosition(fromTile, move) : { newPos: fromTile, passedStart: false, lapsGained: 0 };
  // On a successful escape, carry the landed tile's base effect so the overlay resolves
  // it (proves the A1 fix wiring; PvP tiles need their own payload, so they just show the
  // base label here — live play exercises the full duel/house/etc. branch).
  const effect = escaped ? resolveTileEffect(BOARD[adv.newPos]) : undefined;
  broadcast({
    type: 'jail-attempt', twitchId, displayName: viewer.display_name, profileImage: viewer.profile_image ?? '',
    escapeDie, escaped, move, fromTile, toTile: adv.newPos, passedStart: adv.passedStart,
    effect,
    newCoins: viewer.coins, newLaps: viewer.laps + adv.lapsGained,
    weeklyCoinsBefore: viewer.weekly_coins,
    weeklyCoins: Math.max(0, viewer.weekly_coins + (effect?.coins ?? 0)),
    weeklyRank: q.rank ? Number(q.rank) : getWeeklyRank(twitchId),
    newDice: viewer.daily_dice + viewer.watch_dice,
  });
  return { ok: true, escapeDie, escaped, move, landedTile: escaped ? BOARD[adv.newPos]?.type : null };
});

// Test: trigger a roll that lands on a "Die +1" (roll-again) tile to preview the die drop
app.get('/api/test/die', async (req: any) => {
  const q = req.query as Record<string, string>;
  const username = q.username ?? 'TestViewer';
  const twitchId = q.twitchId ?? `test_${username.toLowerCase()}`;
  const viewer = getViewer(twitchId);

  const target = BOARD.findIndex((t) => t.type === 'roll-again');
  const dice = 3;
  const fromTile = (target - dice + BOARD.length) % BOARD.length;
  const effect = resolveTileEffect(BOARD[target]);

  broadcast({
    type: 'roll',
    twitchId,
    username,
    displayName: viewer?.display_name ?? username,
    profileImage: viewer?.profile_image ?? '',
    dice,
    fromTile,
    toTile: target,
    passedStart: false,
    effect,
    newCoins: viewer?.coins ?? 0,
    newLaps: 0,
    weeklyCoinsBefore: viewer?.weekly_coins ?? 0,
    weeklyCoins: viewer?.weekly_coins ?? 0, // roll-again: no coin change, just show the badge
    weeklyRank: q.rank ? Number(q.rank) : (viewer ? getWeeklyRank(twitchId) : 0),
    ...(viewer
      ? (() => { const pd = previewDiceAfterRoll(viewer, true); return { newDice: pd.total, dailyDice: pd.daily, watchDice: pd.watch }; })()
      : { newDice: 0, dailyDice: 0, watchDice: 0 }),
    extraRoll: true,
  });
  return { ok: true };
});

// Test: land on the first tile of a given type to preview its animation/effect.
// Covers coin, tax, bonus, start, skip, roll-again, booster. (gamble/duel/house have
// their own preview endpoints since they resolve with a second die / PvP state.)
app.get('/api/test/tile', async (req: any) => {
  const q = req.query as Record<string, string>;
  const username = q.username ?? 'TestViewer';
  const twitchId = q.twitchId ?? `test_${username.toLowerCase()}`;
  const type = q.type;
  const viewer = getOrCreateViewer(twitchId, username.toLowerCase(), username, q.profileImage ?? '');

  const dice = 3;
  // START needs to wrap (to show the salary). Others pick a tile far enough in
  // to avoid wrapping past START.
  let target = type === 'start'
    ? 0
    : BOARD.findIndex((t, i) => t.type === type && i >= dice);
  if (target < 0) target = BOARD.findIndex((t) => t.type === type);
  if (target < 0) return { ok: false, error: `no tile of type ${type}` };

  const tile = BOARD[target];
  const effect = resolveTileEffect(tile);
  // Percent-tax preview: compute the share of the viewer's coins (same as processRoll).
  if (type === 'tax-percent') {
    effect.coins = -Math.floor(viewer.coins * TAX_PERCENT_SHARE);
    effect.message = `Border Tax — ${Math.round(TAX_PERCENT_SHARE * 100)}%! ${effect.coins} coins`;
  }
  const fromTile = (target - dice + BOARD.length) % BOARD.length;
  const passedStart = type === 'start';

  let booster: object | null = null;
  if (type === 'booster') {
    booster = openBooster(twitchId);
  }

  const pd = previewDiceAfterRoll(viewer, type === 'roll-again');
  // Landing ON start (this preview) pays the bullseye bonus, same as processRoll.
  let salary = passedStart ? salaryFor(viewer.laps) : 0;
  if (effect.type === 'start') {
    salary = Math.round(salary * (1 + START_LAND_BONUS));
    effect.message = `🎯 BULLSEYE on START — +💰${salary} (incl. +${Math.round(START_LAND_BONUS * 100)}%)!`;
  }
  broadcast({
    type: 'roll', twitchId, username, displayName: viewer.display_name, profileImage: viewer.profile_image ?? '',
    dice, fromTile, toTile: target, passedStart, salary, effect,
    newCoins: viewer.coins + salary, newLaps: viewer.laps + (passedStart ? 1 : 0),
    weeklyCoinsBefore: viewer.weekly_coins, // so the money badge shows + slot-rolls in previews too
    weeklyCoins: Math.max(0, viewer.weekly_coins + salary + (effect.coins ?? 0)),
    weeklyRank: q.rank ? Number(q.rank) : getWeeklyRank(twitchId), // ?rank=N forces the frame for testing

    newDice: pd.total, dailyDice: pd.daily, watchDice: pd.watch,
    extraRoll: type === 'roll-again', booster, cardActivation: null,
  });
  return { ok: true, type, tileId: target };
});

// Test: PASS OVER start (don't land on it) and land a couple tiles in — so you can preview
// the "stop on START, collect salary, then carry on to the landing tile" sequence. Lands on
// tile 2 (a tax tile) so you see the salary go UP, then the landing effect change it again.
app.get('/api/test/startpass', async (req: any) => {
  const q = req.query as Record<string, string>;
  const username = q.username ?? 'TestViewer';
  const twitchId = q.twitchId ?? `test_${username.toLowerCase()}`;
  const viewer = getOrCreateViewer(twitchId, username.toLowerCase(), username, q.profileImage ?? '');

  const toTile = 2;                 // a tile a bit past START (tax -30)
  const fromTile = 22;              // 22 → 23 → 0(START) → 1 → 2  (passes START, lands on 2)
  const dice = (toTile - fromTile + BOARD.length) % BOARD.length; // 4
  const salary = salaryFor(viewer.laps); // a PASS (not a bullseye landing) → no +50%
  const effect = resolveTileEffect(BOARD[toTile]);
  const landCoins = effect.coins ?? 0;
  const newCoins = Math.max(0, viewer.coins + salary + landCoins);
  const newWeekly = Math.max(0, viewer.weekly_coins + salary + landCoins);
  updateViewerState(twitchId, {
    coins: newCoins, weekly_coins: newWeekly,
    total_tiles: viewer.total_tiles, laps: viewer.laps + 1, position: toTile,
    daily_dice: viewer.daily_dice, watch_dice: viewer.watch_dice, welcome_dice: viewer.welcome_dice, skip_next: viewer.skip_next,
  });
  broadcast({
    type: 'roll', twitchId, username, displayName: viewer.display_name, profileImage: viewer.profile_image ?? '',
    dice, fromTile, toTile, passedStart: true, salary, effect,
    newCoins, newLaps: viewer.laps + 1,
    weeklyCoinsBefore: viewer.weekly_coins, weeklyCoins: newWeekly, weeklyRank: q.rank ? Number(q.rank) : getWeeklyRank(twitchId),
    newDice: viewer.daily_dice + viewer.watch_dice, dailyDice: viewer.daily_dice, watchDice: viewer.watch_dice,
    extraRoll: false, booster: null, duel: null, house: null, cafe: null, cafeToll: null,
    gamble: null, jackpot: null, cardActivation: null,
  });
  return { ok: true, salary, landed: toTile };
});

// Card catalogue (all cards + rarity meta)
app.get('/api/cards', async () => ({ cards: CARDS.map(decorate), rarities: RARITIES }));

// A viewer's owned cards / full collection (by twitchId)
app.get('/api/inventory', async (req: any) => {
  const id = (req.query as any).twitchId as string;
  return buildInventory(getViewerCardCounts(id ?? ''));
});
app.get('/api/collection', async (req: any) => {
  const id = (req.query as any).twitchId as string;
  return buildCollection(getViewerCardCounts(id ?? ''));
});

// Test: open a booster — plays the rip/fan animation. Optional ?rarity=1..5 forces the
// tier for every card, ?count=1..3 forces the pull size (else the real 65/25/10 odds).
app.get('/api/test/booster', async (req: any) => {
  const q = req.query as Record<string, string>;
  const username = q.username ?? 'TestViewer';
  const twitchId = q.twitchId ?? `test_${username.toLowerCase()}`;
  const viewer = getOrCreateViewer(twitchId, username.toLowerCase(), username, q.profileImage ?? '');
  const booster = openBooster(twitchId, {
    size: q.count ? Math.max(1, Math.min(3, Number(q.count))) : undefined,
    rarity: q.rarity ? Number(q.rarity) : undefined,
    cardId: q.card || undefined, // force a specific card (test)
  });

  const target = BOARD.findIndex((t) => t.type === 'booster');
  const dice = 2;
  const fromTile = (target - dice + BOARD.length) % BOARD.length;
  broadcast({
    type: 'roll',
    twitchId,
    username,
    displayName: viewer.display_name,
    profileImage: viewer.profile_image ?? '',
    dice,
    fromTile,
    toTile: target,
    passedStart: false,
    effect: resolveTileEffect(BOARD[target]),
    newCoins: viewer.coins,
    newLaps: 0,
    weeklyCoinsBefore: viewer.weekly_coins, // booster preview: no coin change, just show the badge
    weeklyCoins: viewer.weekly_coins,
    weeklyRank: q.rank ? Number(q.rank) : getWeeklyRank(twitchId),
    newDice: viewer.daily_dice + viewer.watch_dice,
    dailyDice: viewer.daily_dice,
    watchDice: viewer.watch_dice,
    extraRoll: false,
    booster,
  });
  return { ok: true, ...booster };
});

// Test: replay the first-timer Welcome — resets the viewer to "not welcomed" then runs a
// real roll, so the full sequence (welcome text → +7 dice → welcome pack → roll) plays.
app.get('/api/test/welcome', async (req: any) => {
  const q = req.query as Record<string, string>;
  const username = q.username ?? 'NewViewer';
  const twitchId = q.twitchId ?? `test_${username.toLowerCase()}`;
  getOrCreateViewer(twitchId, username.toLowerCase(), username, q.profileImage ?? '');
  // Make them a fresh first-timer again (on START), with daily dice so the roll can proceed.
  db.prepare(`UPDATE viewers SET welcomed = 0, welcome_dice = 0, position = 0, daily_dice = MAX(daily_dice, ${DAILY_DICE}) WHERE twitch_id = ?`).run(twitchId);
  recentRolls.delete(twitchId); // bypass debounce for the test
  await processRoll(twitchId, username.toLowerCase(), username, q.profileImage ?? '');
  return { ok: true };
});

// Test: preview the passing-START pack (forces a roll that wraps past START).
app.get('/api/test/startpack', async (req: any) => {
  const q = req.query as Record<string, string>;
  const username = q.username ?? 'TestViewer';
  const twitchId = q.twitchId ?? `test_${username.toLowerCase()}`;
  const viewer = getOrCreateViewer(twitchId, username.toLowerCase(), username, q.profileImage ?? '');
  const startPack = openBooster(twitchId, {
    size: q.count ? Math.max(1, Math.min(3, Number(q.count))) : rollBoosterSize(),
  });
  const toTile = 1;
  const dice = 2;
  const fromTile = (toTile - dice + BOARD.length) % BOARD.length; // 23 → wraps past START
  broadcast({
    type: 'roll', twitchId, username, displayName: viewer.display_name, profileImage: viewer.profile_image ?? '',
    dice, fromTile, toTile, passedStart: true, effect: resolveTileEffect(BOARD[toTile]),
    newCoins: viewer.coins + 100, newLaps: viewer.laps + 1,
    weeklyCoinsBefore: viewer.weekly_coins,
    weeklyCoins: Math.max(0, viewer.weekly_coins + 100 + (resolveTileEffect(BOARD[toTile]).coins ?? 0)),
    weeklyRank: q.rank ? Number(q.rank) : getWeeklyRank(twitchId),
    newDice: viewer.daily_dice + viewer.watch_dice + viewer.welcome_dice,
    dailyDice: viewer.daily_dice, watchDice: viewer.watch_dice, welcomeDice: viewer.welcome_dice,
    extraRoll: false, welcome: null, startPack, booster: null, duel: null, house: null, gamble: null, jackpot: null, cardActivation: null,
  });
  return { ok: true, startPack };
});

// Test: preview a card activation — lands on a gain tile (or ?type=loss) and forces a card
app.get('/api/test/activate', async (req: any) => {
  const q = req.query as Record<string, string>;
  const username = q.username ?? 'TestViewer';
  const twitchId = q.twitchId ?? `test_${username.toLowerCase()}`;
  const viewer = getOrCreateViewer(twitchId, username.toLowerCase(), username, q.profileImage ?? '');
  const cardId = q.card ?? 'test4';
  if (!CARD_BY_ID[cardId]) return { ok: false, error: `unknown card ${cardId}` };

  const tileType = q.type === 'loss' ? 'tax' : 'coin';
  const target = BOARD.findIndex((t) => t.type === tileType);
  const base = resolveTileEffect(BOARD[target]);
  const res = applyCardEffects(base.coins ?? 0, [cardId]);
  const effect = {
    ...base,
    coins: res.coins,
    message: res.coins > 0 ? `+${res.coins} coins!` : res.coins === 0 ? `Loss blocked — no coins lost!` : `${res.coins} coins`,
  };
  const dice = 2;
  const fromTile = (target - dice + BOARD.length) % BOARD.length;
  broadcast({
    type: 'roll', twitchId, username, displayName: viewer.display_name, profileImage: viewer.profile_image ?? '',
    dice, fromTile, toTile: target, passedStart: false, effect,
    newCoins: viewer.coins, newLaps: 0, newDice: viewer.daily_dice + viewer.watch_dice,
    weeklyCoinsBefore: viewer.weekly_coins, weeklyCoins: Math.max(0, viewer.weekly_coins + (effect.coins ?? 0)),
    weeklyRank: q.rank ? Number(q.rank) : getWeeklyRank(twitchId),
    dailyDice: viewer.daily_dice, watchDice: viewer.watch_dice, extraRoll: false, booster: null,
    cardActivation: res.activated,
  });
  return { ok: true, activated: res.activated };
});

// Test: show a viewer's dice breakdown (same as !dice in chat)
app.get('/api/test/dice', async (req: any) => {
  const q = req.query as Record<string, string>;
  const username = q.username ?? 'TestViewer';
  const twitchId = `test_${username.toLowerCase()}`;
  getOrCreateViewer(twitchId, username.toLowerCase(), username, q.profileImage ?? ''); // ensure it exists so the popup always shows
  broadcastDice(twitchId, q.target); // ?target=Name → simulate `!dice Name`
  return { ok: true };
});

// Test: show a viewer's inventory / collection overlay
app.get('/api/test/inventory', async (req: any) => {
  const username = ((req.query as any).username as string) ?? 'TestViewer';
  broadcastInventory(`test_${username.toLowerCase()}`);
  return { ok: true };
});
app.get('/api/test/collection', async (req: any) => {
  const username = ((req.query as any).username as string) ?? 'TestViewer';
  broadcastCollection(`test_${username.toLowerCase()}`);
  return { ok: true };
});

// Test: !money/!rank popup
app.get('/api/test/money', async (req: any) => {
  const username = ((req.query as any).username as string) ?? 'TestViewer';
  const twitchId = `test_${username.toLowerCase()}`;
  getOrCreateViewer(twitchId, username.toLowerCase(), username, ((req.query as any).profileImage as string) ?? '');
  broadcastMoney(twitchId, (req.query as any).target as string | undefined); // ?target=Name → simulate `!rank Name`
  return { ok: true };
});

// Test: !houses / !map / !rules popups
app.get('/api/test/houses', async () => { broadcastHouses(); return { ok: true }; });
app.get('/api/test/map', async (req: any) => {
  const username = ((req.query as any).username as string) ?? 'TestViewer';
  const twitchId = `test_${username.toLowerCase()}`;
  getOrCreateViewer(twitchId, username.toLowerCase(), username, ''); // ensure exists so "you" highlights
  broadcastBoardMap(twitchId);
  return { ok: true };
});
app.get('/api/test/rules', async () => { broadcastRules(); return { ok: true }; });

// ── Character skins (Fat Animals) ─────────────────────────────────────────────
// Full manifest (animal → animation → [frame urls] + thrown object) for the overlay sprite engine.
app.get('/api/animals', async () => ({ ok: true, animals: getAnimals() }));
// Show the !skins chooser. ?username= so it can highlight the caller's current pick.
app.get('/api/test/skins', async (req: any) => {
  const username = ((req.query as any).username as string) ?? 'TestViewer';
  const twitchId = `test_${username.toLowerCase()}`;
  getOrCreateViewer(twitchId, username.toLowerCase(), username, ((req.query as any).profileImage as string) ?? '');
  broadcastSkins(twitchId);
  return { ok: true, count: getAnimals().length };
});
// Set a skin: ?username=&n=1..N (0/off clears). Mirrors the !skinN chat command.
app.get('/api/test/skin', async (req: any) => {
  const q = req.query as Record<string, string>;
  const username = q.username ?? 'TestViewer';
  const twitchId = `test_${username.toLowerCase()}`;
  // Equip by NAME (?key=cat — mirrors the `!cat` chat command) or by index (?n=3).
  // ?key=off/none/clear or ?n=off/0 clears back to the profile picture.
  if (q.key !== undefined) {
    if (q.key === 'off' || q.key === 'none' || q.key === 'clear' || q.key === '') {
      handleSetSkin(twitchId, username.toLowerCase(), username, q.profileImage ?? '', 0);
      return { ok: true, skin: null };
    }
    const exists = getAnimals().some((a) => a.key === q.key.toLowerCase());
    handleSetSkinByName(twitchId, username.toLowerCase(), username, q.profileImage ?? '', q.key);
    return exists ? { ok: true, skin: q.key.toLowerCase() } : { ok: false, error: `no animal "${q.key}"` };
  }
  const n = (q.n === 'off' || q.n === 'clear') ? 0 : Number(q.n ?? 1);
  handleSetSkin(twitchId, username.toLowerCase(), username, q.profileImage ?? '', n);
  const a = getAnimalByIndex(n);
  return { ok: true, skin: n <= 0 ? null : (a?.key ?? null) };
});

// State endpoint
app.get('/api/state', async () => buildState());

// ── Dashboard API: config (board/cards/tunables), players, history ───────────────

// Which tunables are LIVE-editable vs need a restart (baked into SQL/cron at startup).
const RESTART_TUNABLES = ['DAILY_DICE', 'WATCH_BONUS_INTERVAL_MINUTES', 'DICE_CAP', 'DAILY_GRANT_HOUR'];

// Full editable config + the lists the editors need (card art, tile types, rarities).
app.get('/api/config', async () => {
  const cfg = getConfig();
  let cardImages: string[] = [];
  try {
    const dir = path.join(__dirname, '..', '..', 'overlay', 'assets', 'cards');
    cardImages = fs.readdirSync(dir).filter((f) => /\.(png|jpe?g|gif|webp|svg)$/i.test(f)).sort();
  } catch { /* ignore */ }
  return {
    ok: true,
    board: cfg.board,
    cards: cfg.cards,
    rarities: cfg.rarities,
    tunables: cfg.tunables,
    meta: {
      tileTypes: ['start', 'coin', 'tax', 'tax-percent', 'bonus', 'skip', 'roll-again', 'gamble', 'booster', 'duel', 'house', 'cafe', 'jackpot'],
      cardEffectKinds: ['gain-mult', 'gain-add', 'loss-mult', 'loss-negate', 'house-steal', 'house-protect', 'duel-protect'],
      rarities: RARITIES,
      restartTunables: RESTART_TUNABLES,
      cardImages, // filenames in overlay/assets/cards (UI prefixes with assets/cards/)
    },
  };
});

// Replace the board (array of tiles). Applies live + persists + refreshes every overlay.
app.put('/api/config/board', async (req: any, reply: any) => {
  const tiles = (req.body && req.body.board) || req.body;
  if (!Array.isArray(tiles) || !tiles.length) return reply.code(400).send({ ok: false, error: 'body must be a non-empty tiles array (or { board: [...] })' });
  // Build oldTileId → newPosition from the incoming tiles' (pre-normalise) `id` — the editor
  // preserves each tile's id through reorder, so this maps a tile's old index to its new one.
  const remap = new Map<number, number>();
  tiles.forEach((t: any, p: number) => { if (typeof t.id === 'number') remap.set(t.id, p); });
  setBoard(tiles); // BOARD now = new tiles, id renumbered to index
  // Ownership FOLLOWS the tile: re-key houses/cafes to the new positions, drop deleted, then
  // prune any that no longer sit on a matching tile type (e.g. a house retyped to coin).
  remapHouses(remap); remapCafes(remap);
  const houseIds = new Set<number>(), cafeIds = new Set<number>();
  BOARD.forEach((t, i) => { if (t.type === 'house') houseIds.add(i); else if (t.type === 'cafe') cafeIds.add(i); });
  pruneOwnership(houseIds, cafeIds);
  const moved = clampPositionsToBoard(BOARD.length); // wrap anyone now beyond the (possibly smaller) board
  broadcast(buildState());
  recordEvent({ type: 'admin', summary: `🛠️ Board updated (${tiles.length} tiles) via dashboard${moved ? `, ${moved} player(s) re-positioned` : ''}` });
  return { ok: true, count: BOARD.length, repositioned: moved };
});

// Patch rarity pull odds ({ tier: weight } or { tier: {weight,label,color} }). Live + persisted.
app.put('/api/config/rarities', async (req: any, reply: any) => {
  const r = (req.body && req.body.rarities) || req.body;
  if (!r || typeof r !== 'object') return reply.code(400).send({ ok: false, error: 'body must be { tier: weight } (or { rarities: {…} })' });
  setRarities(r);
  recordEvent({ type: 'admin', summary: `🛠️ Rarity odds updated via dashboard` });
  return { ok: true, rarities: getConfig().rarities };
});

// Replace the card catalogue.
app.put('/api/config/cards', async (req: any, reply: any) => {
  const cards = (req.body && req.body.cards) || req.body;
  if (!Array.isArray(cards) || !cards.length) return reply.code(400).send({ ok: false, error: 'body must be a non-empty cards array (or { cards: [...] })' });
  // minimal validation
  for (const c of cards) {
    if (!c.id || !c.name || !c.effect || typeof c.rarity !== 'number') {
      return reply.code(400).send({ ok: false, error: `each card needs id, name, rarity (number), effect; bad: ${JSON.stringify(c).slice(0, 80)}` });
    }
  }
  setCards(cards);
  broadcast(buildState());
  recordEvent({ type: 'admin', summary: `🛠️ Cards updated (${cards.length} cards) via dashboard` });
  return { ok: true, count: CARDS.length };
});

// Patch live tunables ({ KEY: number }). Unknown/restart-only keys are ignored with a note.
app.put('/api/config/tunables', async (req: any, reply: any) => {
  const t = req.body && typeof req.body === 'object' ? req.body : null;
  if (!t) return reply.code(400).send({ ok: false, error: 'body must be an object of tunable: number' });
  const clean: Record<string, number> = {};
  for (const [k, v] of Object.entries(t)) {
    if (RESTART_TUNABLES.includes(k)) continue; // not live-editable
    const n = Number(v);
    if (Number.isFinite(n)) clean[k] = n;
  }
  setTunables(clean);
  recordEvent({ type: 'admin', summary: `🛠️ Tunables updated: ${Object.keys(clean).join(', ') || '(none)'}` });
  return { ok: true, tunables: getConfig().tunables, ignored: Object.keys(t).filter((k) => RESTART_TUNABLES.includes(k)) };
});

// All players with their live stats (for the dashboard table), ranked by weekly coins.
app.get('/api/players', async () => {
  const players = getAllViewers()
    .map((v) => ({
      twitchId: v.twitch_id,
      name: v.display_name,
      profileImage: v.profile_image ?? '',
      coins: v.coins,
      weeklyCoins: v.weekly_coins,
      lifetimeEarned: v.lifetime_earned,
      dice: v.daily_dice + v.watch_dice + v.welcome_dice,
      dailyDice: v.daily_dice, watchDice: v.watch_dice, welcomeDice: v.welcome_dice,
      diceUsed: v.dice_used,
      position: v.position,
      laps: v.laps,
      skipNext: !!v.skip_next,
    }))
    .sort((a, b) => b.weeklyCoins - a.weeklyCoins)
    .map((p, i) => ({ rank: i + 1, ...p }));
  return { ok: true, players, count: players.length };
});

// Human-readable activity log. ?limit= &type= &user= &afterId= (afterId = poll for new rows).
app.get('/api/history', async (req: any) => {
  const q = req.query as Record<string, string>;
  const events = getRecentEvents({
    limit: q.limit ? Number(q.limit) : 120,
    type: q.type || undefined,
    user: q.user || undefined,
    afterId: q.afterId ? Number(q.afterId) : undefined,
  });
  return { ok: true, events };
});

// Leaderboard endpoint
app.get('/api/leaderboard', async () => lbPayload());

// Test: trigger leaderboard overlay (same as !leaderboard in chat)
app.get('/api/leaderboard/show', async () => {
  broadcastShowLeaderboard();
  return { ok: true };
});

// ── Channel-points reward binding ─────────────────────────────────────────────
// List your channel's custom rewards (find the one to bind / copy its id).
app.get('/api/twitch/rewards', async () => {
  if (!BROADCASTER_ID) return { ok: false, error: 'No TWITCH_BROADCASTER_ID set.' };
  const rewards = await listRewards(BROADCASTER_ID);
  return { ok: true, boundBy: REWARD_ID ? `id=${REWARD_ID}` : `title contains "${REWARD_TITLE ?? 'roll'}"`, rewards };
});

// One-click create a "🎲 Roll the Dice" reward bound to a roll (cost via ?cost=, name via ?title=).
app.get('/api/twitch/create-roll-reward', async (req: any) => {
  if (!BROADCASTER_ID) return { ok: false, error: 'No TWITCH_BROADCASTER_ID set.' };
  const q = req.query as Record<string, string>;
  try {
    const reward = await createRollReward(BROADCASTER_ID, q.title || undefined, q.cost ? Number(q.cost) : undefined);
    return { ok: true, reward, note: 'Redeeming this reward now rolls the dice. (If it errors, re-authorize at /auth/login to grant the manage scope.)' };
  } catch (e: any) {
    return { ok: false, error: String(e?.message ?? e), hint: 'Re-authorize at /auth/login (the create scope is new), then try again.' };
  }
});

// Clear stored OAuth token (forces re-auth)
app.get('/api/admin/clear-token', async () => {
  db.prepare('DELETE FROM auth_tokens').run();
  return { ok: true, message: 'Token cleared — visit /auth/login to re-authorize' };
});

// Grant the daily dice allotment to everyone (test helper)
app.get('/api/admin/reset-dice', async () => {
  grantDailyDice();
  return { ok: true };
});

// Wipe ALL players (viewers + their cards) — start-from-scratch test helper.
// Leaves the stored Twitch auth token intact so you don't have to re-authorize.
app.get('/api/admin/wipe-users', async () => {
  const removed = wipeAllUsers();
  broadcast(buildState()); // refresh overlay (empty board/leaderboard)
  console.log(`[ADMIN] Wiped all users (${removed} removed)`);
  return { ok: true, removed };
});

// Demolish every house (clear all House Rent ownership) — test helper
app.get('/api/admin/clear-houses', async () => {
  clearAllHouses();
  broadcast(buildState()); // refresh overlay so plots show empty again
  return { ok: true };
});

// Clear all Cafe ownership — test helper
app.get('/api/admin/clear-cafes', async () => {
  clearAllCafes();
  broadcast(buildState()); // refresh overlay so cafes show unowned again
  return { ok: true };
});

// Gift EVERY viewer a booster pack at the SAME odds as landing on a booster tile (size 1–3
// @ 65/25/10, rarity-weighted) — runs in the BACKGROUND: it only records the pulls in the DB
// (recordCardPull via openBooster), with NO `roll` broadcast / overlay animation.
app.get('/api/admin/gift-booster', async () => {
  const viewers = getAllViewers();
  let players = 0, cards = 0;
  for (const v of viewers) {
    const res = openBooster(v.twitch_id); // rolls + records; payload ignored (nothing broadcast)
    players++;
    cards += res.cards.length;
  }
  recordEvent({ type: 'admin', summary: `🎁 Gifted a booster pack to ${players} player(s) — ${cards} cards (dashboard)` });
  return { ok: true, players, cards };
});

// Grant a specific card to a viewer by username (test helper — for trying event cards)
app.get('/api/admin/give-card', async (req: any) => {
  const q = req.query as Record<string, string>;
  const username = q.username;
  const cardId = q.card;
  if (!username || !cardId) return { ok: false, error: 'need ?username= and ?card=' };
  if (!CARD_BY_ID[cardId]) return { ok: false, error: `unknown card ${cardId}` };
  const twitchId = `test_${username.toLowerCase()}`;
  getOrCreateViewer(twitchId, username.toLowerCase(), username, '');
  const { count, isNew } = recordCardPull(twitchId, cardId);
  return { ok: true, card: cardId, count, isNew };
});

// Wipe a specific viewer's card inventory by username (test helper)
app.get('/api/admin/clear-cards', async (req: any) => {
  const q = req.query as Record<string, string>;
  // Prefer twitchId (the dashboard has it per row); fall back to username (test panel).
  if (q.twitchId) return { ok: true, found: clearCardsByTwitchId(q.twitchId) };
  if (!q.username) return { ok: false, error: 'missing username or twitchId' };
  return { ok: true, found: clearCardsByUsername(q.username) };
});

// Wipe EVERY player's card collection (keeps the players). Silent — no overlay.
app.get('/api/admin/clear-all-cards', async () => {
  const removed = clearAllCards();
  recordEvent({ type: 'admin', summary: `🗑️ Cleared ALL card collections (${removed} rows) via dashboard` });
  return { ok: true, removed };
});

// Reset a specific viewer's dice by username (test helper)
app.get('/api/admin/reset-user', async (req: any) => {
  const username = (req.query as any).username as string;
  if (!username) return { ok: false, error: 'missing username' };
  const found = resetDiceByUsername(username);
  return { ok: true, found };
});

// Give a specific viewer dice (admin helper)
app.post('/api/admin/give-dice/:twitchId', async (req: any, reply: any) => {
  const viewer = getViewer(req.params.twitchId as string);
  if (!viewer) return reply.code(404).send({ error: 'viewer not found' });
  updateViewerState(req.params.twitchId, {
    ...viewer,
    daily_dice: Math.min(viewer.daily_dice + 1, DICE_CAP),
  });
  const state = buildState();
  broadcast({ type: 'state-update', board: state.board, tilePositions: state.tilePositions, viewers: state.viewers, leaderboard: state.leaderboard });
  return { ok: true };
});

// ── Boot ─────────────────────────────────────────────────────────────────────

async function start(): Promise<void> {
  await app.listen({ port: PORT, host: '0.0.0.0' });
  console.log(`\n🎲 Board game server running at http://localhost:${PORT}`);
  console.log(`   Overlay (OBS source): http://localhost:${PORT}`);
  console.log(`   WebSocket:            ws://localhost:${PORT}/ws`);
  console.log(`   Test roll:            GET  http://localhost:${PORT}/api/roll?username=YourName\n`);

  if (CLIENT_ID && BROADCASTER_ID) {
    const result = await setupTwitch(CLIENT_ID, CLIENT_SECRET, BROADCASTER_ID, REWARD_ID, REWARD_TITLE, {
    onRoll: processTurn,
    onLeaderboard: broadcastShowLeaderboard,
    onReset: handleResetCommand,
    onInventory: broadcastInventory,
    onCollection: broadcastCollection,
    onDice: broadcastDice,
    onMoney: broadcastMoney,
    onHouses: broadcastHouses,
    onMap: broadcastBoardMap,
    onRules: broadcastRules,
    onSkins: broadcastSkins,
    onSetSkin: handleSetSkin,
    onSetSkinByName: handleSetSkinByName,
    skinNames: animalCommandNames(),
  });
    if (!result.isReady) {
      console.log(`\n⚠️  Twitch not authorized yet.`);
      console.log(`   Visit http://localhost:${PORT}/auth/login to connect your Twitch account.\n`);
    } else {
      console.log(`✅ Twitch EventSub connected.\n`);
    }
  } else {
    console.log(`ℹ️  No Twitch credentials in .env — running in test mode only.\n`);
  }

  startCrons(CLIENT_ID, BROADCASTER_ID, () => broadcast(buildState()));
}

start().catch(console.error);
