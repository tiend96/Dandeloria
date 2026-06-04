import 'dotenv/config';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyCors from '@fastify/cors';
import fastifyWebSocket, { type WebsocketHandler } from '@fastify/websocket';
import path from 'path';
import { WebSocket } from 'ws';

import db from './db';
import {
  getOrCreateViewer,
  getViewer,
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
  clearCardsByUsername,
  wipeAllUsers,
  getHouse,
  getAllHouses,
  setHouseOwner,
  clearAllHouses,
  getJackpotPot,
  addToJackpotPot,
  resetJackpotPot,
  grantWelcome,
} from './db';
import {
  BOARD,
  BOARD_SIZE,
  TILE_POSITIONS,
  DICE_CAP,
  DAILY_DICE,
  HOUSE_RENT_PERCENT,
  HOUSE_OWNER_RENT,
  HOUSE_STEAL_ROLL,
  GAMBLE_OUTCOMES,
  GAMBLE_MIN_GAIN,
  JACKPOT_TAX_SHARE,
  WELCOME_DICE,
  rollDice,
  advancePosition,
  resolveTileEffect,
} from './game';
import { CARDS, CARD_BY_ID, RARITIES, rollCard, rollBoosterSize, rollWelcomeBoosterSize, decorate, buildInventory, buildCollection, applyCardEffects, ownsEffectKind, effectLabel, eventCard } from './cards';
import { setupTwitch, exchangeCode, listRewards, createRollReward } from './twitch';
import { startCrons } from './cron';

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
    jackpotPot: getJackpotPot(), // included for completeness; the overlay shows no meter
    leaderboard: lbPayload(),
  };
}

// Simulate the dice a viewer would have after one roll, for accurate test previews:
// spend one die (watchtime first), then refund it on a roll-again tile.
function previewDiceAfterRoll(v: { daily_dice: number; watch_dice: number }, isRollAgain: boolean) {
  let daily = v.daily_dice;
  let watch = v.watch_dice;
  const spentWatch = watch > 0;
  if (spentWatch) watch -= 1;
  else daily = Math.max(0, daily - 1);
  if (isRollAgain) {
    if (spentWatch) watch = Math.min(watch + 1, DICE_CAP);
    else daily = Math.min(daily + 1, DICE_CAP);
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

function broadcastDice(twitchId: string): void {
  const viewer = getViewer(twitchId);
  if (!viewer) return;
  broadcast({
    type: 'dice-info',
    displayName: viewer.display_name,
    profileImage: viewer.profile_image ?? '',
    daily: viewer.daily_dice,
    watch: viewer.watch_dice,
    welcome: viewer.welcome_dice,
    total: viewer.daily_dice + viewer.watch_dice + viewer.welcome_dice,
  });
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

async function processRoll(
  twitchId: string,
  username: string,
  displayName: string,
  profileImage: string,
): Promise<void> {
  // Debounce: ignore duplicate event deliveries arriving back-to-back
  const lastRoll = recentRolls.get(twitchId) ?? 0;
  if (Date.now() - lastRoll < ROLL_DEBOUNCE_MS) return;
  recentRolls.set(twitchId, Date.now());

  const viewer = getOrCreateViewer(twitchId, username, displayName, profileImage);

  // ── First-timer welcome ─────────────────────────────────────────────────────
  // A brand-new player starts on START and gets a one-time bag of WELCOME_DICE (a
  // separate bucket that ignores the cap → 10 rolls day one) plus a generous welcome
  // pack. It plays BEFORE their first roll. Once welcomed, never again.
  let welcome: object | null = null;
  if (!viewer.welcomed) {
    grantWelcome(twitchId, WELCOME_DICE);
    const refreshed = getViewer(twitchId)!;
    viewer.welcome_dice = refreshed.welcome_dice;
    viewer.welcomed = refreshed.welcomed;
    viewer.position = 0;
    welcome = {
      dice: WELCOME_DICE,
      text: 'Welcome to Dandeloria!',
      booster: openBooster(twitchId, { size: rollWelcomeBoosterSize() }),
    };
  }

  if (viewer.daily_dice + viewer.watch_dice + viewer.welcome_dice <= 0) {
    broadcast({
      type: 'no-dice',
      twitchId,
      displayName: viewer.display_name,
      profileImage: viewer.profile_image,
    });
    return;
  }

  if (viewer.skip_next) {
    // ── Jail escape-roll ──────────────────────────────────────────────────────
    // A jailed player rolls a die to break out: 6 → escape + move 6; 4–5 → escape
    // + move 2; 1–3 → stay this turn (jail bars). Always frees them afterwards
    // (jail costs at most one turn) and consumes one die (watchtime first).
    const escapeDie = rollDice();
    const escaped = escapeDie >= 4;
    const move = escapeDie === 6 ? 6 : escaped ? 2 : 0;

    let newDaily = viewer.daily_dice;
    let newWatch = viewer.watch_dice;
    let newWelcome = viewer.welcome_dice;
    if (newWatch > 0) newWatch -= 1;
    else if (newDaily > 0) newDaily -= 1;
    else newWelcome -= 1;

    let newPos = viewer.position;
    let passedStart = false;
    let escCoins = viewer.coins;
    let escWeekly = viewer.weekly_coins;
    let escTiles = viewer.total_tiles;
    let escLaps = viewer.laps;
    if (escaped) {
      const adv = advancePosition(viewer.position, move);
      newPos = adv.newPos;
      passedStart = adv.passedStart;
      escTiles += move;
      escLaps += adv.lapsGained;
      if (passedStart) { escCoins += 100; escWeekly += 100; } // salary if they cross START
    }

    updateViewerState(twitchId, {
      coins: escCoins,
      weekly_coins: escWeekly,
      total_tiles: escTiles,
      laps: escLaps,
      position: newPos,
      daily_dice: newDaily,
      watch_dice: newWatch,
      welcome_dice: newWelcome,
      skip_next: 0,
    });

    // All-time stats: an escape-roll also uses a die (+ any salary earned breaking out).
    addRollStats(twitchId, escCoins - viewer.coins, 1);

    broadcast({
      type: 'jail-attempt',
      twitchId,
      displayName: viewer.display_name,
      profileImage: viewer.profile_image,
      escapeDie,
      escaped,
      move,
      fromTile: viewer.position,
      toTile: newPos,
      passedStart,
      newCoins: escCoins,
      newLaps: escLaps,
      newDice: newDaily + newWatch + newWelcome,
    });
    broadcast({ type: 'leaderboard', ...lbPayload() });
    return;
  }

  const dice = rollDice();
  const fromTile = viewer.position;
  const { newPos, passedStart, lapsGained } = advancePosition(fromTile, dice);
  const tile = BOARD[newPos];
  const effect = resolveTileEffect(tile);

  let newCoins = viewer.coins;
  let newWeeklyCoins = viewer.weekly_coins;
  let newSkipNext = 0;
  let extraRoll = false;

  // Salary for passing start — plus a free pack (same generous rates as the welcome pack).
  let startPack: object | null = null;
  if (passedStart) {
    newCoins += 100;
    newWeeklyCoins += 100;
    startPack = openBooster(twitchId, { size: rollWelcomeBoosterSize() });
  }

  // Best-owned coin card applied to ANY +gain / -loss a player sees — tiles, gamble,
  // rent, jackpot, duel: everywhere money is taken or given. Passive (applies whenever
  // owned). `tid` lets it run for the roller OR the other side of a PvP transfer.
  const cardCoins = (tid: string, delta: number) =>
    applyCardEffects(delta, Object.keys(getViewerCardCounts(tid)));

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
    // Tax losses feed the hidden jackpot pot (the coins actually removed).
    if (effect.type === 'tax' && appliedCoins < 0) {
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
      const opp: any = rivals[Math.floor(Math.random() * rivals.length)];
      const oppViewer = getViewer(opp.twitch_id);
      const attackerDie = rollDice();
      const defenderDie = rollDice();
      // A ⚔️ duel-protect card on the defender repels the attack regardless of the dice.
      const defenderProtected = ownsEffectKind(getViewerCardCounts(opp.twitch_id), 'duel-protect');
      const win = attackerDie > defenderDie && !defenderProtected;
      let amount = win ? Math.floor((oppViewer?.coins ?? 0) * 0.25) : 0;
      if (win && amount > 0) {
        // Both sides' cards activate: defender's loss card softens the hit, attacker's
        // gain card boosts the steal.
        const defCC = cardCoins(opp.twitch_id, -amount);
        adjustCoins(opp.twitch_id, defCC.coins);   // rival loses (after their loss cards)
        const atkCC = cardCoins(twitchId, amount);
        if (atkCC.activated) cardActivation = atkCC.activated;
        amount = atkCC.coins;                       // roller gains (after their gain cards)
        newCoins += amount;
        newWeeklyCoins += amount;
      }
      duel = {
        opponent: { displayName: opp.display_name, profileImage: opp.profile_image },
        attackerDie, defenderDie, win, amount,
        defenderProtected: defenderProtected ? effectLabel('duel-protect') : null,
        defenderCard: defenderProtected ? eventCard('duel-protect') : null,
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
      // Owner collects flat rent on their own house (gain cards boost the take).
      const cc = cardCoins(twitchId, HOUSE_OWNER_RENT);
      if (cc.activated) cardActivation = cc.activated;
      const amount = cc.coins;
      newCoins += amount;
      newWeeklyCoins += amount;
      house = { action: 'collect', tileId: newPos, amount, owner: me };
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
        house = {
          action: 'rent', tileId: newPos, die: houseDie, amount, owner, visitor: me,
          blockedBy: protectBlocked ? effectLabel('house-protect') : null,
          protectCard: protectBlocked ? eventCard('house-protect') : null,
        };
      }
    }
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

  // Spend one die — watchtime first, daily second, the one-time welcome bag last.
  let newDaily = viewer.daily_dice;
  let newWatch = viewer.watch_dice;
  let newWelcome = viewer.welcome_dice;
  let spentBucket: 'watch' | 'daily' | 'welcome';
  if (newWatch > 0) { newWatch -= 1; spentBucket = 'watch'; }
  else if (newDaily > 0) { newDaily -= 1; spentBucket = 'daily'; }
  else { newWelcome -= 1; spentBucket = 'welcome'; }

  // A roll-again tile refunds the die to whichever bucket it was spent from (the
  // welcome bag isn't capped, so its refund can sit above DICE_CAP).
  if (extraRoll) {
    if (spentBucket === 'watch') newWatch = Math.min(newWatch + 1, DICE_CAP);
    else if (spentBucket === 'daily') newDaily = Math.min(newDaily + 1, DICE_CAP);
    else newWelcome += 1;
  }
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
    type: 'roll',
    twitchId,
    username: viewer.username,
    displayName: viewer.display_name,
    profileImage: viewer.profile_image,
    dice,
    fromTile,
    toTile: newPos,
    passedStart,
    effect,
    newCoins,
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
    gamble,
    jackpot,
    cardActivation,
  });

  // Push fresh leaderboard after every roll
  broadcast({ type: 'leaderboard', ...lbPayload() });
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
  const { authUrl } = await setupTwitch(CLIENT_ID, CLIENT_SECRET, BROADCASTER_ID, REWARD_ID, REWARD_TITLE, processRoll, broadcastShowLeaderboard, handleResetCommand, broadcastInventory, broadcastCollection, broadcastDice);
  if (authUrl) return reply.redirect(authUrl);
  return { status: 'already authenticated' };
});

app.get('/auth/callback', async (req: any, reply: any) => {
  const code = (req.query as any).code as string;
  await exchangeCode(CLIENT_ID, CLIENT_SECRET, code);
  await setupTwitch(CLIENT_ID, CLIENT_SECRET, BROADCASTER_ID, REWARD_ID, REWARD_TITLE, processRoll, broadcastShowLeaderboard, handleResetCommand, broadcastInventory, broadcastCollection, broadcastDice);
  return reply.redirect('/?auth=success');
});

// Test roll endpoint (works without Twitch)
app.get('/api/roll', async (req: any, _reply: any) => {
  const q = req.query as Record<string, string>;
  const username = q.username ?? 'TestViewer';
  const twitchId = q.twitchId ?? `test_${username.toLowerCase()}`;
  const profileImage = q.profileImage ?? '';
  await processRoll(twitchId, username.toLowerCase(), username, profileImage);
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
  // Force the outcome if ?win is given, else random dice
  let attackerDie: number, defenderDie: number;
  if (protect)               { attackerDie = 6; defenderDie = 2; } // would win, but repelled
  else if (q.win === '1')    { attackerDie = 6; defenderDie = 2; }
  else if (q.win === '0')    { attackerDie = 2; defenderDie = 5; }
  else { attackerDie = rollDice(); defenderDie = rollDice(); }
  const win = !protect && attackerDie > defenderDie;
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
    dailyDice: viewer.daily_dice, watchDice: viewer.watch_dice, extraRoll: false, booster: null, cardActivation,
    duel: {
      opponent: { displayName: oppName, profileImage: oppImg }, attackerDie, defenderDie, win, amount,
      defenderProtected: protect ? effectLabel('duel-protect') : null,
      defenderCard: protect ? eventCard('duel-protect') : null,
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
    setHouseOwner(target, twitchId, viewer.display_name, viewer.profile_image ?? '');
    let amount = HOUSE_OWNER_RENT;
    if (actCard) { const res = applyCardEffects(amount, [actCard]); amount = res.coins; cardActivation = res.activated; }
    house = { action: 'collect', tileId: target, amount, owner: me };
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
    newCoins: viewer.coins, newLaps: 0, newDice: viewer.daily_dice + viewer.watch_dice,
    dailyDice: viewer.daily_dice, watchDice: viewer.watch_dice, extraRoll: false, booster: null, duel: null,
    house, cardActivation,
  });
  return { ok: true, house };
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
  broadcast({
    type: 'jail-attempt', twitchId, displayName: viewer.display_name, profileImage: viewer.profile_image ?? '',
    escapeDie, escaped, move, fromTile, toTile: adv.newPos, passedStart: adv.passedStart,
    newCoins: viewer.coins, newLaps: viewer.laps + adv.lapsGained,
    newDice: viewer.daily_dice + viewer.watch_dice,
  });
  return { ok: true, escapeDie, escaped, move };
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
  const fromTile = (target - dice + BOARD.length) % BOARD.length;
  const passedStart = type === 'start';

  let booster: object | null = null;
  if (type === 'booster') {
    booster = openBooster(twitchId);
  }

  const pd = previewDiceAfterRoll(viewer, type === 'roll-again');
  broadcast({
    type: 'roll', twitchId, username, displayName: viewer.display_name, profileImage: viewer.profile_image ?? '',
    dice, fromTile, toTile: target, passedStart, effect,
    newCoins: viewer.coins, newLaps: viewer.laps + (passedStart ? 1 : 0),
    newDice: pd.total, dailyDice: pd.daily, watchDice: pd.watch,
    extraRoll: type === 'roll-again', booster, cardActivation: null,
  });
  return { ok: true, type, tileId: target };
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
    size: q.count ? Math.max(1, Math.min(3, Number(q.count))) : rollWelcomeBoosterSize(),
  });
  const toTile = 1;
  const dice = 2;
  const fromTile = (toTile - dice + BOARD.length) % BOARD.length; // 23 → wraps past START
  broadcast({
    type: 'roll', twitchId, username, displayName: viewer.display_name, profileImage: viewer.profile_image ?? '',
    dice, fromTile, toTile, passedStart: true, effect: resolveTileEffect(BOARD[toTile]),
    newCoins: viewer.coins + 100, newLaps: viewer.laps + 1,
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
  broadcastDice(twitchId);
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

// State endpoint
app.get('/api/state', async () => buildState());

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
  const username = (req.query as any).username as string;
  if (!username) return { ok: false, error: 'missing username' };
  const found = clearCardsByUsername(username);
  return { ok: true, found };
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
    const result = await setupTwitch(CLIENT_ID, CLIENT_SECRET, BROADCASTER_ID, REWARD_ID, REWARD_TITLE, processRoll, broadcastShowLeaderboard, handleResetCommand, broadcastInventory, broadcastCollection, broadcastDice);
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
