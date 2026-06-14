# CLAUDE.md

Twitch-integrated overlay board game for OBS browser source. Viewers roll dice via the `!roll`
chat command (or a channel-point redeem), move around a looping 24-tile board, gain/lose coins,
collect gacha cards from booster tiles, and appear on live leaderboards. The overlay renders the
dice/board/card animations on stream.

## Run

```powershell
cd c:\Game\backend
npm install              # first time only
npm run dev              # tsx watch — auto-restarts on change (use this while developing)
npm start                # tsx, no watch — LIVE STREAM ONLY (real player DB)
```

> **DB SAFETY — always use `npm run dev` for development/testing.** It sets
> `GAME_DB=game.dev.db` (a throwaway DB), so the real `data/game.db` is never touched.
> `npm start` runs against the **live** `data/game.db` — do NOT run it unless the user
> *explicitly* asks to test against live. When in doubt, `npm run dev`.

- Overlay (OBS browser source): http://localhost:3000
- Visual test panel (buttons for every mechanic): http://localhost:3000/test.html
- WebSocket: ws://localhost:3000/ws
- Type-check without running: `npx tsc --noEmit` (run before shipping changes)

There is no test framework. Verify changes via the overlay + `test.html` + the `/api/*` endpoints below.
A few headless Puppeteer/db verification helpers live in `backend/scripts/` (dev-only, not part of the app).

> **ALWAYS RELEASE PORT 3000 when done.** Any dev server / Puppeteer verification run that starts
> the backend MUST be stopped afterwards so port 3000 is free for the user (a leftover `node`
> process holding it causes `EADDRINUSE`). On Windows:
> `Get-NetTCPConnection -LocalPort 3000 -State Listen | Select -Expand OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force }`

### Twitch setup (optional — test mode works without it)
1. Copy `backend\.env.example` → `backend\.env`, fill `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET`,
   `TWITCH_BROADCASTER_ID` (numeric), optionally `TWITCH_REWARD_ID`.
2. Start the server, visit http://localhost:3000/auth/login once to authorize. Tokens are stored
   in SQLite (`auth_tokens`) and auto-refresh; no `.env` token needed.
- Without credentials the server runs in **test mode** — drive it entirely through `/api/*` / `test.html`.

## Architecture

Backend = Node + TypeScript (run with `tsx`, no build step) + Fastify 4 + `@fastify/websocket`.
Storage = SQLite via `better-sqlite3` (synchronous; all queries are prepared statements).
Frontend = vanilla HTML/JS served statically by Fastify; talks to the backend only over the WebSocket.

### Backend (`backend/src/`)
- **`server.ts`** — Fastify app, WebSocket fan-out (`broadcast`), `buildState()`, all `/api` routes,
  and `processRoll()` — the central game pipeline: dice → `advancePosition` → `resolveTileEffect`
  → apply card effects → spend a die → persist → `broadcast` roll + leaderboard. Almost every
  gameplay change goes through here. Also broadcasts inventory/collection/dice info on command.
- **`game.ts`** — pure game data/logic, no DB. `BOARD` (24 tiles incl. the `booster` tile 5,
  the `duel` tile 13, the `gamble` `?` tile 10, the `jackpot` `💰` tile 12, the `tax-percent`
  `-25%` tile 11, the `cafe` `☕` tile 20, and `house` tiles 3/9/17/21; there are **no `skip`
  tiles** any more — the type still exists in the union but isn't placed), `TILE_POSITIONS`,
  `resolveTileEffect(tile)`, and tunables: `DAILY_DICE` (3), `DICE_CAP`
  (6, per-bucket), `WATCH_BONUS_INTERVAL_MINUTES` (30), `DAILY_GRANT_HOUR` (10 — local hour for both
  the daily grant and the Monday season reset), `START_SALARY` (100), the House Rent knobs
  `HOUSE_RENT_PERCENT` (0.15 = level-1 rent), `HOUSE_STEAL_ROLL` (6), `PROPERTY_OWNER_DICE` (2 — free dice
  for landing on your OWN house/cafe, instead of coins), the **property-leveling** knobs `PROPERTY_MAX_LEVEL`
  (5), `PROPERTY_USES_PER_LEVEL` (3), `HOUSE_RENT_LEVEL_STEP` (0.04 added per level) + `CAFE_TOLL_CAP_LEVEL_STEP`
  (18) with helpers `houseRentForLevel`/`cafeTollCapForLevel`/`houseLevelName`/`cafeLevelName` (see **House
  Rent tiles → Property leveling**), the percent-tax knob
  `TAX_PERCENT_SHARE` (0.25), the Cafe knobs `CAFE_TOLL_PERCENT` (0.07) + `CAFE_TOLL_MIN`
  (5) + `CAFE_TOLL_CAP` (50), the Gamble knobs
  `GAMBLE_OUTCOMES` (die→% of coins) + `GAMBLE_MIN_GAIN` (40), the Jackpot knobs `JACKPOT_MIN`
  (250 floor/reseed) + `JACKPOT_TAX_SHARE` (1.0), and the Duel knobs `DUEL_RANK_BIAS` (1 — rank-weighting
  of the rival pick; `pickRankWeightedIndex`) + `DUEL_HEARTS` (3) + `DUEL_STEAL_SHARE` (0.25) +
  `DUEL_FLAWLESS_SHARE` (0.40), the lap-level knobs `LEVEL_MILESTONE_LAPS` (3) + `LEVEL_MILESTONE_DICE` (2)
  (+ `LEVEL_TIERS`/`levelForLaps`/`levelTier` helpers), and the tile-bump knobs `BUMP_PERCENT` (0.06) +
  `BUMP_CAP` (40). `duel`/`house`/`cafe`/`gamble`/`jackpot`/`tax-percent`
  resolve their full effect in `processRoll` (they need DB state / current coins / a second die);
  `resolveTileEffect` only returns the base label for them.
- **`cards.ts`** — pure card data/logic. `CARDS` (10 cards: 3×1★ / 2×2★ / 2×3★ / 2×4★ / 1×5★; each
  entry has an explicit `image` path like `assets/cards/ChopCard.png` — NOT derived from the `id`),
  `RARITIES` (1–5★ with pull weights 50/28/15/6/1 → **50% / 28% / 15% / 6% / 1%**), `rollCard()` (picks a
  tier by weight, then a uniform card within it — so adding cards to a tier doesn't change that tier's
  odds, just splits them), `rollBoosterSize()` (1–3 cards: 65/25/10), `applyCardEffects()` (picks the
  single most impactful owned coin card for a +gain/−loss), `ownsEffectKind()`/`eventCard()` (passive
  event cards + the decorated card for the overlay animation), and `buildInventory`/`buildCollection`/
  `decorate`. Two effect families:
  - **coin** — `gain-add` (+10% / +15% / +25%, the 1–2★ commons), `gain-mult` (the only one is **×3**
    "Triple Money", 4★ — there is no 5★ gain card), `loss-mult` (−25% / Halved), `loss-negate` (Loss
    Blocked, 3★). Cards do NOT stack; the best one applies. Applied to **every** money move (see Card system).
  - **event** (passive, checked in `processRoll`) — `duel-protect` (3★, you can't lose as duel defender) ·
    `house-protect` (4★, your house can't be stolen by a die-6) · `house-steal` (5★, 🗝️ ALWAYS steals,
    overriding `house-protect`).
- **`animals.ts`** — scans `overlay/assets/FatAnimals/` once at startup into the **skin manifest**
  (`getAnimals()`, cached). Each animal uses its first skin's **NUDE** frames (outfits ignored) grouped
  by animation (`idle`/`throw`/`walk`/`run`/`jumpUp`/`jumpFall`/`jumpThrow`/`hurt`/`hurtDizzy`/`dead`)
  plus its `thrown` object url (Carrot, Banana…). `canon()` strips leading `NN-` and maps folder→logical
  anim; frame urls are `encodeURI`'d web paths. `getAnimalByIndex(n)` (1-based, backs `!skinN`),
  `isAnimalKey()`. Pure FS/data — no DB. See **Skins** below.
- **`db.ts`** — SQLite schema + prepared statements. Tables: `viewers` (dice are three buckets:
  `daily_dice` + `watch_dice` + one-time `welcome_dice`; plus `welcomed`, `lifetime_earned`,
  `dice_used`, `skin` — the chosen Fat Animal key or null), `auth_tokens`, `viewer_cards` (the usable
  card INVENTORY, counts; wiped on the weekly reset + decremented on use), `viewer_collection` (the
  PERMANENT "ever owned" set backing the `!collection` book — never wiped by the reset),
  `houses` (House Rent ownership keyed by board `tile_id` → owner, **+ `level`/`progress`** for property
  leveling; `buildHouse`/`stealHouse`/`addHouseUse`/`setHouseLevel`), `cafes` (Cafe ownership, same shape +
  leveling), `events` (dashboard activity log — `recordEvent`/`getRecentEvents`),
  `meta` (key/value, e.g.
  `last_daily_grant` / `last_season_reset`). NOTE: `CREATE TABLE IF NOT EXISTS`
  does NOT migrate an existing `data/game.db` — new columns need a guarded `ALTER TABLE ... ADD
  COLUMN` (there's a `PRAGMA table_info` block near the top that did exactly this for the dice buckets
  and the `skin` column). `setViewerSkin(twitchId, skin)` persists the chosen animal (null = clear).
- **`twitch.ts`** — Twurple auth (`RefreshingAuthProvider`) + EventSub WS. Avatar lookups go through a
  cached `getAvatar()` (≤1 Helix call/user/30min, never throws) so a rate-limited lookup can't drop a
  command. Chat commands: `!roll` (dump ALL daily dice if any, else 1 watch/welcome) / **`!roll N`** / **`!rollN`**
  (up to N dice ACROSS all buckets) / **`!roll all`** (`/max`/`/everything` — deplete EVERY bucket); the
  parser is `isAll` (`/^!roll\s*(all|max|everything)$/`) else `/^!roll\s*(\d*)$/`, passing `mode`
  `'default'|'count'|'all'` to `onRoll` (= `processTurn`); see **Dice economy**),
  `!leaderboard`, `!reset <user>` (broadcaster-only), `!dice [name]`, `!money`/`!rank`/`!coins [name]`
  (the last two accept an optional **`name`** / **`@name`** to show ANOTHER player's stats — resolved by
  login or display name via `getViewerByName`, silent no-op if unknown), `!cards`/`!inventory`, `!collection`,
  `!skins` (open the chooser) + **`!<animal>`** (e.g. `!cat`/`!bunny`, the main way — matched against the
  `skinNames` list passed into `setupTwitch`) + `!skin<N>` (still works) / `!skin0`/`!skinoff` (clear)
  — each dispatched via a callback threaded in from `server.ts` (`onSkins`/`onSetSkin`/`onSetSkinByName`).
  Add new commands in `onChannelChatMessage` + a new callback param. **Channel-points → roll**: `onChannelRedemptionAdd`
  (all rewards) fires `onRoll` when the reward matches — exact `TWITCH_REWARD_ID` if set, else any
  reward whose title contains `TWITCH_REWARD_TITLE` (default "roll"). `listRewards()` / `createRollReward()`
  back the `/api/twitch/rewards` and `/api/twitch/create-roll-reward` endpoints (the latter needs the
  `channel:manage:redemptions` scope → re-auth at `/auth/login`).
- **`cron.ts`** — `node-cron` jobs. node-cron does NOT fire missed schedules, so daily grant and
  season reset use **persistent catch-up** keyed off `meta`: on startup AND at the `DAILY_GRANT_HOUR`
  tick, `maybeResetSeason()` (zero coins+dice + re-arm the welcome + **demolish all property** on a new week — Monday 10am) runs first, then
  `maybeGrantDaily()` (+3, capped). Both stamp their period so they fire once and survive restarts.
  Plus a **1-min** chatter poll awarding watchtime dice (`+POLL_MINUTES` progress per poll, a die per 30
  min present, cap 6) — `POLL_MINUTES`/the cron expr must stay in sync.
- **`config.ts`** — editable game config (board + cards + tunables), persisted to
  `data/<db>.config.json` (mirrors the DB filename, so a dev run keeps a separate config from live).
  `loadConfig()` (called at server import time) applies the saved JSON OVER the code defaults by
  mutating the exported `BOARD`/`CARDS` arrays in place (`applyBoardConfig`/`applyCardsConfig` in
  game.ts/cards.ts) and the live `let` tunables (`applyTunables`). Seeds the file from defaults on first
  run. `setBoard`/`setCards`/`setTunables` (used by the dashboard API) apply live + re-persist. NOTE:
  game.ts/cards.ts stay pure (no fs) — config.ts does the IO and calls their mutators. The editable
  tunables are `let` exports; `DICE_CAP`/`DAILY_DICE`/`DAILY_GRANT_HOUR`/`WATCH_BONUS_INTERVAL_MINUTES`
  stay `const` (baked into SQL/cron at startup → need a restart, surfaced read-only on the dashboard).

### Dashboard (`overlay/dashboard.html`) + the event log
- **`dashboard.html`** — the private operator dashboard (NOT an OBS source). Tabs: **Players** (live
  ranked table from `/api/players` — each row has a 🎴 **view cards** + 🗑️ **clear cards** action, and the
  tab header has the **card-economy buttons**: 🎁 give everyone 1 pack (no wipe) / 🗑️ clear ALL cards), **History** (human-readable activity log from `/api/history`, live poll), **Board**
  editor (reorder ▲▼ / insert / delete / edit type-label-color-coins → `PUT /api/config/board`, applies live),
  **Cards** editor (name/art/rarity/effect → `PUT /api/config/cards`), **Tunables** (`PUT /api/config/tunables`),
  and **Test controls** (the legacy `test.html` embedded in an iframe). The **card viewer** (`#card-viewer`
  modal) renders a player's inventory or collection book inline from `/api/inventory` / `/api/collection`.
- **Event log** — `events` table in db.ts (`recordEvent`/`getRecentEvents`). `processRoll` writes one
  human-readable summary per roll (e.g. `🎲5 → 💰 (#12) · 💰 JACKPOT +618 · 🍀 Lucky +25% · = 💰768 (#3)`);
  admin config edits log too. `/api/history?limit=&type=&user=&afterId=` (afterId = poll only new rows).

### Overlay (`overlay/`)
- **`index.html`** — DOM: roll panel (tile strip, dice, character token, `#strip-rolled` + `#strip-dice`
  + `#strip-coins` badges), leaderboard panel, `#booster-overlay` (pack-rip reveal), `#cards-panel`
  (inventory/collection), `#card-activation` (effect popup), toasts. The **`#strip-coins`** badge (above
  the dice badge) shows the roller's weekly **rank + money** ("#5 🪙 1243") via `showWeeklyCoins`: it
  appears with the pre-roll balance and **slot-rolls** to the post-roll value (`animateWeeklyCoinsTo`/
  `bumpWeekly`), and its frame colour reflects rank — **1 = gold, 2 = shimmery silver, 3 = bronze, 4th+ =
  plain white** (`.rank-1/2/3` in style.css). The `roll` broadcast (and every `/api/test/*` preview)
  carries `weeklyRank` (`getWeeklyRank`); test previews accept **`?rank=N`** to force a frame.
- **`js/main.js`** — WebSocket client. `handleMessage` routes broadcast types (`roll`, `skipped`,
  `leaderboard`, `show-leaderboard`, `no-dice`, `show-inventory`, `show-collection`, `dice-info`).
  `animateRollEvent` runs the roll; on landing it branches to the booster reveal or card-activation,
  and updates the dice badges (`popBadge`). `showDiceInfo` renders the **`!dice` left popup**
  (`#dice-popup`: avatar + a row of 🎲 symbols, capped at 12 then `+N`, + a bucket breakdown). The
  player-frame helper `setStripFrame(file)` lives here (default = no frame).
- **`js/board.js`** — tile strip (`buildTileStrip`, `initBoard`, `makeStripTileWrap`, `appendStripTiles`).
  `buildTileStrip` resets the strip's scroll transform so the between-throws swap is seamless.
- **`js/animation.js`** — dice spin/land, jail bars, `showEffectResult` + `EFFECT_COLORS`. (`hopTokenAcrossStrip`
  here is the legacy scroll-hop, now only used by the dead-code jail-attempt.)
- **Camera (board scroll), in `main.js`** — a **dead-zone follow camera** drives the hop. The character
  WALKS right across the left half freely; once it reaches the **middle** (`CAM_LOCK` = 3) the board scrolls
  to keep it there (road always ahead). State (`_camScroll`/`_camCharDom`/`_camScreenIdx`/`_camPositions`)
  **persists across the throws of a turn**, so a multi-roll accumulates position instead of resetting left.
  The **last throw of a multi-roll** releases the lock to the right EDGE (`STRIP_FORWARD`) so the character
  finishes at the end of the screen with no needless pan; a single throw keeps the middle lock (so 4–6 still
  pans after the 3rd hop). `camAdvanceOne`/`camHopTiles` do the per-tile walk-or-scroll; the landing tile's
  DOM index is the running `_camCharDom + dice` (fed to `playLandingEffect` for house/cafe anchoring).
- **`js/cards.js`** — `renderCardFrame`, `animateBoosterOpen` (pack shake → rip → reveal; 1 card = slide
  out + hold; 2–3 cards = a bundle slides out, flips through each, then fans them out and holds — glow/sparkle
  by rarity, left column), `animateCardActivation` (card flies char→left, grows big with effect text),
  the event-card variants `animateEventCardClash`/`animateProtectShatter`/`animateProtectActivate`
  (+ `playCardShatter` SFX, `spawnBreakFlash`), and the inventory/collection panels. **Collection** renders
  **compact** (3-across, smaller cards, no ×count); **both** inventory + collection **auto-scroll**
  top→bottom over ~10s so the viewer can read them. Card SFX live here too.
- **`js/ui.js`** — leaderboard rendering (3 sections: ⭐ This Week `weekly_coins`, 💰 All-Time Money
  `lifetime_earned`, 🎲 All-Time Dice `dice_used` — top 5 each), `showToast`, `showNoDice`.
- **`js/animals.js`** — the **Fat Animal sprite engine** (loaded before main.js). `loadAnimals()` fetches the
  `/api/animals` manifest + warms it; `PLAYER_SKINS` maps twitchId→skin (synced from `state` + `skin-set`),
  `skinFor(twitchId, fallback)` resolves a player's animal (roll payload's `skin` wins, else the map),
  `animalData`/`hasAnimal`/`preloadFrames`/`framesFor` (`'jump'` = jumpUp+jumpFall). `class AnimalSprite(el)` —
  one per on-screen character (the roll-strip token + the two duelists); `setAnimal(key)`, `play(name,{loop,fps})`
  (swaps the el's `background-image` per preloaded frame, a `token` counter supersedes prior plays), `idle()`,
  `stop()`. See **Skins** below.
- **`js/duel.js`** — `animateDuel` (attacker charges a Top-10 rival, head-to-head dice-off, winner crowned).
  When a duelist picked a `!skin`, that side fights as its **animal** (`_setupDuelAnimal` toggles `.has-animal`
  → hides the round avatar, shows the `.duel-animal` sprite; the defender is mirrored): the attacker **runs**
  in, the **winner** plays `throw` (+ the animal's `thrown` object arcs across via `_throwDuelObject`) then a
  **victory jump** on the crown, the **loser** plays `hurt` → `dead` (knocked off, left faintly visible). Sides
  without a skin keep the round avatar. The attacker's skin is passed in (`attackerSkin`); the rival's rides the
  duel payload as `opponentSkin`. Defender is mirrored (`scaleX(-1)`) only via CSS; the `#duel-attacker` is too.
- **`js/house.js`** — House Rent (all inline on the roll strip — no separate screen): `HOUSES`
  ownership map, `buildHouseEl` (the detailed CSS house — roof/windows/door/chimney), `_ownerBadgeEl`
  (a small avatar+name "deed" badge that sits ON the tile to show ownership), `renderStripHouse` (draws
  the house BEHIND the tile + the deed badge on it, or a "for sale" plot when unowned), and
  `animateHouseOnStrip(house, tileEl)` → build (blocks drop in + assemble, then the deed badge pops onto
  the tile last) / collect / rent (coins, red + Tax SFX) / steal (old house+badge crumble, new one
  rebuilds for the thief). No dice sounds. The empty plot is cleared the instant the landing tile is
  revealed (via the hop's `onReveal` callback in animation.js).
- **`js/cafe.js`** — Cafe (loaded AFTER house.js; reuses its `_ownerBadgeEl`/`_tileTop`/`_puff`/`_coinsAt`/
  `_sparkleAt`/`_dropPart`/`_pop`/`playHouse*` helpers). `CAFES` map + `syncCafes`, `buildCafeEl` (the CSS
  storefront — sign + ☕ + striped awning + door/window), `renderStripCafe` (built storefront + deed badge
  when owned, ☕ on the tile when not), `animateCafeOnStrip` (build assembles the storefront / steal
  crumbles+rebuilds / **own → `grantPropertyDie`** = a Dice ×2 drop), and `animateCafeToll` (the pass-by
  STOP: character waits on the tile, loses coins / activates a loss card, then continues). `grantPropertyDie`
  (here, shared with the house) drops N dice + the "Dice ×N!" pop. See **Cafe tile** below.
- **`js/particles.js`** — `triggerCoinParticles`. **`js/sounds.js`** — Web Audio SFX + per-effect map.
- **`assets/cards/`** — real card art (each card's `image` field points at its PNG, e.g. `ChopCard.png`).
  **`assets/FatAnimals/`** — the character sprite packs scanned by `animals.ts` (see **Skins** below).
  **`assets/skins/`** — player-token frames (cosmetic ring, separate from the animal characters). **New players have NO frame by default** (just the round
  `#strip-avatar`); `frame-default.svg` exists but is only shown when equipped via `setStripFrame('…')`.
  A srcless `#strip-frame`/`.duel-frame` is hidden by CSS. This is the seam for the future cosmetics shop.

## Dice economy
- Two regular buckets per viewer, each capped at `DICE_CAP` (6) → up to 12 held, **plus** a one-time
  `welcome_dice` bag (`WELCOME_DICE` = 7, see Welcome below) that ignores the cap. A roll spends
  **daily first, then watchtime, then the welcome bag last**. A `roll-again` tile refunds the spent
  die to its bucket (net 0; the welcome bag's refund isn't capped).
- **A TURN = one redeem / `!roll[ N|all]` / `/api/roll`** (entry point `processTurn(…, count=1, mode)`, which
  holds the debounce; `processRoll` is one *single* throw and returns a boolean). Every throw spends in bucket
  order **daily → watch → welcome**. **THREE `mode`s:**
  - **`'default'`** (bare `!roll` / a **redeem**) — if the player has **daily** dice, **throw the WHOLE daily
    bucket** in one seamless multi-throw turn (`count` irrelevant; a **roll-again** refund / **property +2** die
    tops daily back up so the dump naturally continues, hard cap 60); otherwise a **single** watch/welcome throw.
  - **`'count'`** (`!roll N` / `!rollN`, `/api/roll?count=N`) — **up to N throws ACROSS all buckets** (so 3 daily
    + 3 watch with `!roll 6` rolls all 6, spilling daily→watch→welcome), clamped to `MAX_ROLL_COUNT` (20),
    stopping the moment total dice hit 0.
  - **`'all'`** (`!roll all`/`max`/`everything`, `/api/roll?all=1`) — **deplete EVERY bucket** until none remain
    (loops while total > 0, so roll-again refunds get re-thrown too; safety cap 100, ignores `MAX_ROLL_COUNT`).
  - Each throw's `roll` broadcast carries `seq: {index, multi, last}`. `last` = (`'default'` daily-dump) `newDaily
    <= 0`, else `newDice <= 0 || index >= count-1` (`newDice` is the **TOTAL** across buckets, so the same formula
    spans buckets — `'count'` ends at N or empty, `'all'` ends at empty since `count` is 100); a single non-multi
    throw is always `last`. The overlay keeps the board **UP** until `last` (`moreToCome = !seq.last`), then drops
    it → board up → throw → resolve → throw → … → board down. (The broadcast only carries `{index, multi, last}`.)
- **Live `!dice` during a multi-throw:** the backend spends the whole turn's dice instantly, so the overlay
  tracks `_pendingMultiThrows` (a **per-`twitchId` map** of throws received but not yet SHOWN) and
  `renderDiceCard` adds the roller's own pending count back — the popup reads the live count (ticks
  3→2→1→0 as throws land) instead of an instant 0. (Keyed per player so one person's multi-roll never
  inflates **other** viewers' `!dice` counts — the `dice-info` payload carries `twitchId`.)
- Daily grant: `+DAILY_DICE` (3) accumulating, capped, at `DAILY_GRANT_HOUR` (10am local), once/day.
- Season reset: Monday 10am, zeros coins + **all three** dice buckets + **`laps`** (so the lap LEVEL
  resets weekly too), **re-arms the welcome**
  (`welcomed = 0` for EVERYONE), reseeds the jackpot pot, **wipes the usable card INVENTORY**
  (`viewer_cards`; the permanent `viewer_collection` book is KEPT), **and demolishes ALL property** (houses +
  cafes go back on the market — ownership is earned fresh each week; see `resetSeason` in db.ts, one
  transaction). Runs **before** the daily grant so a fresh
  week's first startup grants +3 daily; then each player's **first roll of the week re-fires the welcome**
  (7-die welcome bag + a welcome pack + parked on START with `START_BALANCE`). Net first turn of the week:
  **3 daily + 7 welcome, watch 0**. Both reset + grant are catch-up safe (see `cron.ts`).
- `updateViewerState` persists all three buckets; the `roll` broadcast carries the summed `newDice`.
- Overlay shows `🎲 Rolled N` above the die symbol and `🎲 N left` on the character (ticks down when
  the die is spent, bumps back up on a +1 tile).

## First-timer Welcome + passing-START pack
- **Welcome** (in `processRoll`, before the roll): a brand-new viewer (`welcomed = 0`) is parked on
  START, given the `WELCOME_DICE` (7) bag (so 10 rolls day one), and a welcome pack
  (`rollBoosterSize()` → the normal 65/25/10 odds — same as the booster tile). `grantWelcome` (db.ts)
  stamps the bag + `welcomed = 1` + position 0, so it fires once ever. Rides on the `roll` broadcast as
  `welcome: { dice, text, booster }`; the overlay's `animateWelcome` (main.js) plays "Welcome to
  Dandeloria!" + a ×N dice-drop (`spawnDieDrop('×7')`) + the pack **before** the normal roll. It also
  slides in the **skins chooser** (`showWelcomeSkins` → the same `#skins-panel`, built from the cached
  `loadAnimals()` manifest, `current: null`) **behind** the character (z 80 < roll-panel 100) so a
  first-timer immediately sees the pickable Fat Animals.
- **Salary / START** (`salaryFor(laps)` = `START_SALARY` + laps·`SALARY_LAP_BONUS`):
  - **Passing OVER START** (didn't land on it) is now a **stop-and-collect event** (like the cafe toll):
    `animateRollCore` splits the hop so the character stops ON the START tile, `animateStartPass` shows
    "+💰salary" with coin-gain + the lap fanfare + the money-badge roll-up, THEN they continue to the
    landing tile and that tile resolves. (Pass-stops are a sorted list in `animateRollCore` — START salary
    and cafe toll both ride it.)
  - **Landing EXACTLY on START** (a bullseye, `newPos === 0`) pays a **+`START_LAND_BONUS` (50%)** on top
    of the salary (`salary = round(salaryFor(laps) · 1.5)`); shown via the normal landing `start` branch.
  - You also get a free **pack on passing START** at the normal odds, ridden as `startPack`, played right
    **after** the roll. `animateRollEvent` = `welcome → animateRollCore (roll + pass-stops) → startPack`.
- Test: `GET /api/test/welcome?username=` (first-time sequence) · `GET /api/test/startpack?username=&count=`
  (pass-START pack) · `GET /api/test/startpass?username=` (pass OVER START → stop + salary → land on a tile)
  · `GET /api/test/tile?type=start` (land ON START = the +50% bullseye).

## Card system
- `booster` tiles → `openBooster()` (server.ts): `rollBoosterSize()` (1–3 cards, 65/25/10) × `rollCard()`
  (weighted by rarity), each `recordCardPull()`'d — dupes allowed and shown as independent cards. The
  array rides on the `roll` broadcast as `booster.cards: [{ card, rarity, count, isNew }]` → overlay
  plays the pack-rip then flips through + fans them out (single card just holds). A pull `recordCardPull`s
  into BOTH the usable inventory (`viewer_cards`) AND the permanent collection (`viewer_collection`).
  `!cards` (`buildInventory(getViewerCardCounts)`) shows the **usable inventory** (wiped weekly, decremented
  on use); `!collection` (`buildCollection(getViewerCollection)`) shows the **permanent book** of every card
  ever owned (locked silhouettes + %) — so using/wiping a card never removes it from the collection.
- Card auto-effects apply to **every place money moves**, not just plain tiles. `processRoll` has a
  local `cardCoins(twitchId, delta)` helper (wraps `applyCardEffects`) used by the coin/tax/bonus tile,
  **gamble**, **house** rent-paid/collect, **jackpot**, and **duel** (both sides — the attacker's gain
  card and the defender's loss card each fire independently). The single `cardActivation` field on the
  `roll` broadcast carries the **roller's** activated card; the off-screen player's card still adjusts
  their coins but isn't animated. Cards do NOT **stack** (the single best one applies). **Cards are
  CONSUMED on activation** (one-time use → removed from `viewer_cards`): `cardCoins` consumes the coin
  card that fired (`consumeCard(tid, activated.id)` in db.ts), and each **event card** is consumed by
  `consumeKind` the moment it engages — duel-protect when it repels, 🗝️ `house-steal` when it seizes,
  🏡 `house-protect` when it blocks OR is shattered (consumption is keyed to the SAME condition that sets
  the card's payload field, so a card is used up exactly when it animates). Note: ×3 on the flat
  **jackpot** and on a **gamble** win is intentionally a big "wow" swing.
- Activation animation: `animateCardActivation` (cards.js) — the card flies from the character to the
  left and grows big, showing the effect name + resulting coins **on the card** (the bottom tile text is
  suppressed whenever a card fires, so the amount shows once). It lands at ~66% screen height and holds
  at full opacity (quick end-fade) so it's readable. Event cards get bespoke versions: 🗝️ override →
  `animateEventCardClash` (the 🏡 protect card flies out of the house and **shatters** diagonally, then
  the 🗝️ steal card activates); 🏡 blocks a die-6 → `animateProtectActivate` (flies from the house, no
  break); ⚔️ duel-protect → the defender's card activates after the duel resolves.

## Duel tile (PvP) — an HP FIGHT
- Tile 13 (`⚔️`). On landing, `processRoll` picks a rival from the weekly Top 10 — **rank-weighted**
  toward the top via `pickRankWeightedIndex` (`weight[i] = (N−i)^DUEL_RANK_BIAS`, best-first):
  `DUEL_RANK_BIAS` (default **1**). Then a **best-of-hearts fight**: both start with `DUEL_HEARTS` (3); each
  **round** both roll a die simultaneously, the higher roll lands a hit (loser loses a heart), a **tie is a
  parry** (no damage). First to **0 hearts loses**. Equal hearts + simultaneous rolls + neutral ties → a
  **provably fair 50/50** (it's NOT the old single-roll where ties went to the defender). **Two-way stakes:**
  the **LOSER pays `DUEL_STEAL_SHARE` (25%) of THEIR OWN coins** to the winner (`DUEL_FLAWLESS_SHARE` **40%**
  on a flawless win — winner lost no hearts). Using the loser's % is self-balancing: a poor attacker risks
  little, robbing the rich leader is a big haul. A ⚔️ `duel-protect` card on the rival = **+1 heart** (4 v 3),
  consumed. Coins move via `adjustCoins`/`cardCoins` (both sides' cards apply: the **roller's** gain card on a
  win OR loss card on a loss is the animated `cardActivation`).
- The result rides on the `roll` broadcast as `duel` = `{ opponent, opponentSkin, attackerHearts,
  defenderHearts, rounds: [{a,d,hit:'a'|'d'|'parry'}], win, flawless, amount, …coins/ranks…, defenderCard }`.
  Overlay `animateDuel` (duel.js) renders the hearts and plays it **round by round**: dice spin → reveal →
  the round WINNER **tackles** the loser (`_duelCharge`); while the loser still has hearts they just take the
  hit (hurt + recoil, hitter charges back home), and the round that drops them to 0 is the **KO** (knocked
  flying + `dead`, winner glides to centre + crown). Parry rounds clash in the middle (`_duelClash`). The
  roller's coin card fires via the `onResolved` hook (gain on a win → `+amount`, loss on a loss → `−amount`).
  No rivals yet → `duel.skipped` (toast). Tunables `DUEL_HEARTS`/`DUEL_STEAL_SHARE`/`DUEL_FLAWLESS_SHARE` are
  on the dashboard. Test: `GET /api/test/duel?username=&win=1|0&flawless=1&protect=1&broke=1&hearts=N&activate=<cardId>&myskin=<animalKey>&oppskin=<animalKey>`
  (pure preview, no real coin move). The **dashboard ⚔️ Duel card** has buttons for profile/profile,
  profile/animal, animal/animal, the shield, broke-rival, and the card activations.

## Lap levels (weekly progression)
- `Level = weekly laps + 1` (`levelForLaps`/`levelTier` in game.ts). `laps` now **resets on the Monday
  season wipe**, so the level is a fresh weekly climb (no permanent power gap; salary `salaryFor(laps)` is
  fair each week). Tiers (`LEVEL_TIERS`): Rookie → Wanderer → Traveler → Veteran → Legend — each a title +
  colour + a sparkle-trail intensity (`trail`, 0 = none, rising at Traveler+). The `roll` broadcast carries
  `level`/`levelName`/`levelColor`/`levelTrail`/`leveledUp`.
- Overlay (main.js): a **"Lv N · Tier" pill** on the strip name-row (`setStripLevel`; works for pic AND
  animal since the name-row always shows). A **sparkle hop-trail** (`_hopTrail`, fired per hop in
  `camAdvanceOne` when `levelTrail > 0`). On a lap (passing START) the **level-up burst** (`_levelUpBurst`,
  from `animateStartPass`): the pill ticks up + a particle burst + a fanfare + a "⬆️ LEVEL UP!" banner.
- **Milestone**: every `LEVEL_MILESTONE_LAPS` (3) laps → a free booster + `LEVEL_MILESTONE_DICE` (2) bonus
  dice (rides the `roll` as `milestone`; the overlay plays a banner + the dice drop + the pack after the
  roll). Tunables: `LEVEL_MILESTONE_LAPS`/`LEVEL_MILESTONE_DICE`. Test: `GET /api/test/level?username=&laps=N&levelup=0|1&milestone=1`.

## Tile bump (pickpocket — player-on-tile interaction)
- Landing on a tile where OTHER players are RESTING (their persisted `position`) → you mug the **single
  RICHEST** resident for `BUMP_PERCENT` (6%) of THEIR coins, capped at `BUMP_CAP` (40). Small + capped (the
  resident is passive); robbing whoever's sitting fattest is a gentle catch-up. NOT a new tile — it runs on
  every landing via `getViewersAtPosition(newPos, twitchId)` (db.ts, richest-first). Coins move via
  `adjustCoins`. The `roll` broadcast carries `tilePlayers` (residents, richest-first, `{twitchId,displayName,
  profileImage}`) + `bump` (`{ amount, victim:{displayName, profileImage, rankBefore, rank, coinsBefore,
  coinsAfter} }`); the robber's numbers come off the roll payload itself (`weeklyCoins` is the post-mug total
  since the bump is the last coin change).
- **Layer A — players on the board:** the overlay keeps `_tileResidents` (position → richest-first
  `{twitchId,displayName,profileImage,coins}`) synced from `state` (`syncTilePlayers`), and `board.js`
  draws **resident markers on each tile** (`renderStripResidents`, the **3 richest** + "+N", the current
  roller `_currentRollerId` excluded): a skinned player stands as a **small static Fat Animal** (its first
  `idle` frame — much smaller than the moving roller) **with a tiny profile pic floated above its head**
  (`.tile-resident-mini`, so you can still tell who it is); everyone else shows their **round profile pic**.
  The markers are bottom-anchored above the tile label (`.tile-residents` `align-items:flex-end`) so the tile
  name stays readable. So you SEE who's parked where. `animateRollCore` ALSO seeds
  `_tileResidents[toTile]` from the payload's `tilePlayers` so the residents are already ON the landing tile
  as the character hops toward it (not popping in at landing — esp. on a fresh overlay / the test).
- **The mug plays as a compact DUEL-STYLE face-off** a bit above the board (`#bump-overlay`, main.js
  `animateBump`, before the tile's own effect): robber (you) on the LEFT, victim on the RIGHT, each with a
  profile pic + name + a rank/money badge (the SAME `.rank-1/2/3` shine + `slotRollCoins` reel as the duel).
  **Coins stream victim → robber** (`_coinFlowXY`, host on `<body>` so `position:fixed` is viewport-relative)
  and **both money labels tick at the same time** (victim ↓, robber ↑), then the rank chips refresh. The board
  token's badges + name-row are HIDDEN during the face-off so nothing floats behind it. Tunables:
  `BUMP_PERCENT`/`BUMP_CAP`. Test: `GET /api/test/bump?username=&victims=N&amount=Y&victimCoins=Z` (**`&skins=1`**
  gives the sample residents Fat Animals so you can preview the little animal NPCs on the tile). **Dashboard
  cards "🏅 Lap levels" + "🥷 Tile bump"** have the buttons.
- The lap-level **sparkle trail + level-up burst** also anchor to `_charScreenCenter` (viewport), so they
  fire AT the character (not the top-left), for pic and animal alike.

## Skins / Characters (Fat Animals)
- Players choose a board **character** from the "naked" Fat Animal sprites in `overlay/assets/FatAnimals/`.
  `animals.ts` scans that folder once into the manifest (`/api/animals`); `db.ts` persists the pick on
  `viewers.skin` (`setViewerSkin`). **Default = none** — a brand-new player just shows their Twitch profile
  picture (no animal), exactly as before; the animal only appears once they equip one.
- **Commands**: `!skins` (or `!skin`) opens the left-docked **chooser** (`#skins-panel`, idle preview + the
  **`!<animal>`** command shown under each — `broadcastSkins`→`skins-info`). Equip by **name**: `!cat`,
  `!bunny`, `!foxy`, … (`handleSetSkinByName` resolves the key→index; `setupTwitch` gets the key list via
  `skinNames`, so only real animal names match — `!roll`/`!dice`/etc. are unaffected). `!skin<N>` still
  equips the Nth animal; `!skin0`/`!skinoff`/`!skinnone` clears back to the profile pic
  (`handleSetSkin`→`setViewerSkin` + a `skin-set` broadcast + event-log row). The chosen skin rides **every** `roll` broadcast as `skin` and is in
  `buildState()`'s viewer list, so fresh overlays and the per-player `PLAYER_SKINS` map stay in sync.
- **Overlay** (`js/animals.js` engine, wired in `main.js`): the roll-strip token swaps to the animal when the
  roller has a skin (`setTokenSkin` toggles `.has-animal` on `#strip-token` → hides the round avatar/frame,
  shows `#strip-animal`; the **profile picture + name stay**, shown as a small row beside/above the sprite).
  The animal plays **idle** when it comes up, a **jump** on the die-jump, and a looping **jump** while hopping
  tile→tile (back to idle on land). Losing coins plays **hurt** (or **hurtDizzy** for big losses ≥80) via
  `animalReact`/`animalLoss`. Duel animations are described under **`js/duel.js`** / **Duel tile** above.
- **Facing + placement**: the source art faces **LEFT** (idle is front-facing), but the board advances
  **right**, so the strip token is mirrored (`scaleX(-1)`) to face the travel direction; the duel **attacker**
  is mirrored too, the **defender** stays natural (faces left toward the attacker). The art has transparent
  padding below the feet, so `#strip-animal` is seated down onto the tile (`bottom: -16px`). The PNGs aren't
  perfectly centred on their canvas, so **`#strip-animal` exposes two CSS tweak vars** — `--animal-x`
  (+right/−left) and `--animal-y` (+down/−up) — applied as `translate(... ) scaleX(-1)` (flip applied first, so
  the nudge stays in screen space). These are the only two numbers to touch to reposition the sprite.
- **Preloading (no flicker)**: `setAnimal(key)` warms **every** animation's frames up front (not just idle/jump),
  and `preloadSkin(key)` warms a skin the moment a player is known to use it — called from `syncSkins` (state)
  and `handleSkinSet` (skin-set) — so even the first clip of a fresh skin is cached and never flickers.
- **Happy cheer** (`animalCheer` in main.js): a small **3-hop-on-the-spot** (CSS `strip-cheer`, ~−44px each ≈
  half the −88px die-jump; the animal also plays its jump clip 3×) fired on **earning**: coin/bonus/start gains,
  gamble & jackpot wins, boosters, roll-again die, house build, cafe build, and the duel winner. **Reactions are
  timed to the visual moment, not after the animation**: rent **wince** (`animalLoss`) fires inside house.js as
  the coins fly; the free-dice **cheer** fires inside `grantPropertyDie` (house "collect" / cafe "own") with the
  Dice ×N drop; the **steal cheer** fires inside house.js/cafe.js right as the old building **crumbles**.
- **2nd-phase die** (`animatePhaseDie` in main.js, used by the gamble tile and `_rollHouseDie`): sequenced
  EXACTLY like the movement die — it **hides the `#strip-coins`/`#strip-dice` badges** (they sit above the
  character and otherwise inflate the token height, shoving the die up), spawns the die at the same height,
  spins, then the character **waits and jumps with the jump SFX** (+ the animal's jump clip) to hit it, lands on
  the value + "🎲 Rolled N", then **restores the badges** (the money badge re-animates on the resolve).
- **Reward particles render BEHIND the character**: `#strip-token` is `z-index:10`; the reward coins/die
  (`.coin-particle`/`.die-particle` = 6, `.die-plus` = 7) fall behind it, while the spinning move-die
  (`#dice-wrap` = 20) stays in front so the die-hit still reads. The **Die +1 fades out** after it lands
  (`spawnDieDrop`), and coins/die anchor to the **avatar/body** (`getCharacterCenter` → `#strip-avatar-wrap`)
  so they land low on every tile regardless of the taller animal token.
- **Manifest detail**: each animal exposes `idle/throw/walk/run/jumpUp/jumpFall/jumpThrow/hurt/hurtDizzy/dead`
  frame arrays + a `thrown` object url. Outfits are intentionally ignored (NUDE frames only). Adding animals is
  drop-in: a new `FAT ANIMAL <NAME>/Animation PNG/<skin>/NUDE/...` folder is picked up on restart, ordered
  alphabetically (→ its `!skinN` index). Current keys: bunny, capybara, cat, foxy, koala, monkey, panda,
  racoon, shiba, teddy (note **foxy**, not fox).
- Test: `GET /api/test/skins?username=` (open the chooser) · `GET /api/test/skin?username=&n=` (equip N, 0 =
  clear) · `GET /api/animals` (raw manifest). Buttons live in test.html's **Skins / Characters** section, plus
  a **"Both as animals"** duel row (`myskin` vs `oppskin` inputs → attacker/defender wins) to preview the duel.

## House Rent tiles (PvP)
- Four tiles (3/9/17/21, `🏠`). Ownership lives in the `houses` table keyed by `tile_id`. On landing,
  `processRoll` branches on the house state and rides the result on the `roll` broadcast as `house`
  (`{ action, tileId, ... }`):
  - **build** — unowned: the first visitor builds + owns it at **level 1** (`buildHouse`). Overlay drops
    the **CSS building blocks** in (body → windows → door → roof → chimney) + the owner's deed badge.
  - **collect** — owner lands on their own house: gets `PROPERTY_OWNER_DICE` (2) **free dice** (NOT coins
    — `propertyDie` flag → `+N` to the daily bucket, capped; overlay plays a "Dice ×2" drop). `house.dice`
    rides on the payload. **Counts as a USE** (`addHouseUse`) → tending your property helps it level up.
  - **rent** — different visitor rolls 1–5: pays `houseRentForLevel(level)` (15% at L1, **scales with the
    house's level**) of **their own** coins to the owner (`adjustCoins`). Rent paid in is a **USE** → grows
    the owner's house (`addHouseUse`).
  - **steal** — different visitor rolls a 6 (`HOUSE_STEAL_ROLL`): seizes the house (old one crumbles, a new
    one rebuilds for the thief; `stealHouse` transfers ownership but **KEEPS the level** and resets the
    progress — a steal is NOT a use, so the thief inherits the building and earns the next level himself).
- **Property leveling** (houses AND cafes — see **Property leveling** below): a property grows by USE —
  every rent/toll collected + every owner-visit is one use; `PROPERTY_USES_PER_LEVEL` (3) uses → +1 level,
  capped at `PROPERTY_MAX_LEVEL` (5: House → Big House → Mansion → Hotel → Grand Hotel). Higher level = more
  rent (`HOUSE_RENT_LEVEL_STEP`). The buildings are **CSS-built** with the **falling-blocks build /
  fly-apart crumble** animations, and **each tier is a different SHAPE**, not just taller. A house is
  composed of **blocks** (`_houseBlock` → a gable roof on a walls box with N window floors; the door's
  centre window is left out): **L1** small cottage → **L2** wide cottage → **L3** two-storey → **L4**
  two-storey + a lower side **WING** (L-shape) → **L5** grand two-storey + wing + a front **PORCH** + a 2nd
  chimney. Per-tier roof COLOUR + wall material come from `.house.lvl-N`. The **cafe** is a multi-storey
  BUILDING (roof cornice + an upper-floor facade with window rows + the ☕ **CAFE** sign, over a striped-
  awning shopfront) that grows by **storeys + width** per tier (1-storey → 2 → 3), distinct cornice/awning
  colours per `.cafe.lvl-N`. `buildHouseEl`/`buildCafeEl` return arrays (bodies/roofs/windows/chimneys,
  facade/awning) that `_buildOnStrip`/`_buildCafeOnStrip` drop piece-by-piece. The `house` payload carries
  `level`/`leveledUp`/`levelName`; a **level-up is a build-UPON, not a demolish** — `_levelUpProperty`
  billows a **construction smoke cloud** (`_propSmoke`) that envelops it, fades the old building out under
  the smoke, then re-assembles the bigger tier with the normal build animation, an **"⬆️ UPGRADING" banner**
  (`_levelUpLabel`) and an upbeat **`playPropUpgrade`** chime (NOT the crumble SFX — that's reserved for a
  steal/takeover). **All wiped on the Monday season reset** (`resetSeason` clears houses/cafes), so every
  week rebuilds from scratch — a fresh land-grab + grow race.
- **Event-card precedence** (in the rent/steal branch): a 🗝️ `house-steal` card **always seizes**,
  overriding 🏡 protection. A natural die-6 also steals, but 🏡 `house-protect` blocks THAT (protection
  only defends against the dice, never the key). Logic: `dieAloneSteals = die===6 && !ownerProtected;
  steal = cardSteal || dieAloneSteals`. The roll payload carries `stealCard`/`brokeCard` (override) or
  `protectCard` (block) so the overlay can animate the card clash, plus `forcedBy`/`blockedBy` toasts.
  **Key-override timing (house + cafe match):** the overlay `await`s only the 🏡 shield **shattering**
  (`animateProtectShatter`), then fires the 🗝️ "This is mine, peasant" key (`animateCardActivation`)
  **non-blocking** so the **crumble + happy hop play AT THE SAME TIME** as the key card is shown (not after it
  fades). `animateEventCardClash` (the old sequential combined helper) is now unused.
- Everything plays on the roll panel (no branch to a separate overlay like the duel): the character
  hops to the tile and the house is built/paid/stolen right BEHIND it. `buildState()` includes `houses`
  so a fresh overlay knows ownership; the overlay also keeps its local `HOUSES` map in sync from each
  `house` event so the strip renders the current owner. The strip draws the house behind house tiles
  whenever a player rolls past — it stands up from the board and stays (empty "for sale" plot when unowned).
- Test: `GET /api/test/house?username=&action=build|collect|rent|steal&die=` (mutates real ownership so
  the board stays consistent) · **`&level=1..5`** forces the building tier · **`&levelup=1`** demos a
  level-up on collect/rent · **`&protect=1`** (rent) a 🏡 blocking a die-6 · **`&card=1`** (steal) the 🗝️
  override · `GET /api/admin/clear-houses` (demolish all). The **dashboard's 🏠 Property tab** has buttons
  for every build/steal level + the protect/override/level-up cases.

## Cafe tile (the `☕` tile — own + toll-on-pass + steal-on-land + free dice on your own)
- Tile 20 (`☕`). Ownership lives in the `cafes` table (same shape/functions as `houses`:
  `getCafe`/`getAllCafes`/`buildCafe`/`stealCafe`/`addCafeUse`/`clearAllCafes`). Unlike the house (rent on
  landing), the cafe charges a **toll when a different player's move PASSES OVER it** (not lands). It
  **levels up by USE** exactly like the house — **the toll paid on pass-by + the owner visiting** are the
  uses (a STEAL is not a use; the thief inherits the level). Higher level raises the toll **cap**
  (`cafeTollCapForLevel`). See **House Rent tiles → Property leveling**. In `processRoll`:
  - **landing** rides as `cafe` (`{ action, tileId, level, ... }`): **build** (unowned → first visitor owns
    it at level 1 via `buildCafe`), **own** (your own cafe → `propertyDie = PROPERTY_OWNER_DICE` = **2 free
    dice**, NOT coins, + a USE; `cafe.dice` rides the payload), **steal** (someone else's → seize via
    `stealCafe`, level kept). Landing alone builds/steals.
    **Event-card precedence (same cards as the house):** landing tries to seize, but a 🏡 `house-protect`
    (Horsewa Squatter) on the owner BLOCKS it → `action: 'protected'` (owner keeps it; `blockedBy`/
    `protectCard`), while a 🗝️ `house-steal` ("This is mine, peasant") on the visitor OVERRIDES the shield
    → seizes anyway with the clash (`forcedBy`/`stealCard`/`brokeCard`). Logic: `steal = cardSteal ||
    !ownerProtected`; the clash only animates when the key actually beat a shield.
  - **pass-by toll**: a loop over the tiles strictly between `fromTile` and `newPos` (excludes the landing
    tile) finds any owned cafe the roller passed; they pay the owner
    `clamp(floor(coins·CAFE_TOLL_PERCENT), CAFE_TOLL_MIN, CAFE_TOLL_CAP)` (7% / min 5 / cap **50**). The
    passer's **LOSS cards apply** (Halved / −25% / Loss Blocked) and ride their OWN
    `cafeToll.cardActivation` (animated on the pass, separate from the landing tile's card). Rides as
    `cafeToll` (`{ tileId, owner, amount, cardActivation }`); paid via `adjustCoins`. The owner
    passing/landing on their own cafe pays nothing.
- Overlay `js/cafe.js`: an owned cafe draws a built **CSS storefront** (sign + striped awning + body with
  door/window + extra upper-floor windows per tier) behind the tile with the deed badge (+ a "Lv.N" pill);
  an unowned one shows ☕ on the tile. `animateCafeOnStrip` plays build (blocks assemble) / steal
  (crumble+rebuild at the inherited level) / own (Dice ×2 drop) / protected (owner keeps it — shake + 🏡
  defends, no crumble), and on a level-up does the smoke-cloud build-upon (`_levelUpProperty`, shared with
  the house — distinct per-tier awning colour + a Grand-Cafe flag). The toll's level-up fires fire-and-forget during the
  pass (the storefront grows as you walk on). The 🗝️-over-🏡 clash and the 🏡 block reuse the house's card
  animations. **Pass animation:** the toll is NOT shown at landing — `animateRollCore` splits the hop, so the
  character walks ONTO the cafe tile, **stops**, `animateCafeToll` plays the "event" (lose coins / a loss card
  fires, with a two-step money-badge roll), THEN continues to the landing tile and that tile resolves.
  `buildState()` includes `cafes` (with `level`); the overlay syncs a local `CAFES` map from `state`
  (`syncCafes`) + each `cafe` event. Test: `GET /api/test/cafe?username=&action=build|steal|protected|toll|own&amount=&activate=<lossCardId>`
  · **`&level=1..5`** (storefront tier) · **`&levelup=1`** (demo a level-up on own/toll) · `&card=1` (visitor
  🗝️ key) · `&protect=1` (owner 🏡) · `GET /api/admin/clear-cafes`. The **dashboard's 🏠 Property tab** has buttons.

## Percent-tax tile (the `-25%` tile)
- Tile 11 (`-25%`). A wealth-scaling tax: `processRoll` sets `effect.coins = -floor(viewer.coins ·
  TAX_PERCENT_SHARE)` (0.25) BEFORE the shared card/jackpot-feed block, so it flows through the SAME path
  as a flat `tax` (loss cards apply; the removed coins feed the jackpot pot). Hurts the leader, barely
  touches a broke player → gentle catch-up. Overlay treats it like a red loss (`EFFECT_COLORS['tax-percent']`,
  sound → `playTax`). Test: `GET /api/test/tile?type=tax-percent&username=` (give the user coins first).

## Gamble tile (the `?` tile)
- Tile 10 (`?`, lavender). Two-phase like duel/house but inline on the roll strip: on landing,
  `processRoll` rolls a **second die** and applies `GAMBLE_OUTCOMES[die]` as a share of the roller's
  **current coins** — `1:−50% · 2:−20% · 3:−10% · 4:+10% · 5:+20% · 6:+50%` (losses == gains → neutral
  EV, no dead "nothing" face). Wins floor at `GAMBLE_MIN_GAIN` (40) so a broke player still gets a real
  payout (gentle catch-up); losses clamp at 0. Result rides on the `roll` broadcast as `gamble`
  (`{ die, pct, amount, message }`); the overlay throws a second die above the character (reusing
  `spawnDice`/`startDiceSpin`/`landDice`) then shows the win (green) / bust (red) outcome + coin
  particles. Test: `GET /api/test/gamble?username=&die=1-6`.

## Jackpot tile (the `💰` tile)
- Tile 12 (`💰`, gold). A **hidden pot** lives in `meta` (`jackpot_pot`, floors at `JACKPOT_MIN` 250).
  Every tax loss feeds it (`JACKPOT_TAX_SHARE` of the coins actually removed, added in `processRoll`'s
  tax branch via `addToJackpotPot`). Landing on `💰` wins the **whole pot**, then it reseeds to the
  floor (`resetJackpotPot`); the win rides on the `roll` broadcast as `jackpot` (`{ amount }`). The
  season reset also reseeds the pot (`resetSeason` in db.ts). **No on-screen pot meter** — the size is
  a surprise on the payout (`jackpotPot` is in `buildState()` for debugging but nothing renders it).
- Overlay: `js/jackpot.js` `animateJackpot` plays inline on the roll strip — a money bag drops above
  the character, shakes, **bursts**, and a shower of coins rains down (`_coinRain`) with a big fanfare
  (`playJackpot` in sounds.js) — deliberately bigger than a normal coin/bonus. Test:
  `GET /api/test/jackpot?username=&fill=N&amount=N` · `GET /api/admin/jackpot?fill=N&reset=1` (read/seed).

## Data flow (a turn)
0. `!roll[ N|all]` / redeem (twitch.ts) or `GET /api/roll[?count=N|?all=1]` → `processTurn(twitchId, …, count,
   mode)` — debounce + three modes: `'default'` (bare `!roll`/redeem) = dump ALL daily dice (else 1
   watch/welcome); `'count'` (`!roll N`) = up to N ACROSS all buckets; `'all'` (`!roll all`) = deplete every
   bucket (see **Dice economy**).
1. Each `processRoll` (one throw): load/create viewer; handle no-dice and jailed (`skip_next`) cases.
2. `rollDice()` → `advancePosition()` → `resolveTileEffect(BOARD[newPos])`.
3. Apply card effects, salary, skip/roll-again; spend a die (daily→watch→welcome); record any booster
   pull; persist via `updateViewerState`; `broadcast({type:'roll', ..., booster, cardActivation, newDice,
   seq, ...})` + fresh `leaderboard`; return `true` (false on no-dice/jail-stay → ends the turn).
4. Overlay enqueues + animates each throw; the board stays UP between throws of a turn, dropping only on
   the last (renders effect / booster reveal / card activation per throw).

## Conventions
- TypeScript, 2-space indent, ES modules, `import` not `require`. Keep `game.ts` and `cards.ts` pure (no DB/IO).
- DB access only through exported functions in `db.ts` (prepared statements) — don't inline SQL elsewhere.
- **Every new feature/mechanic gets a `GET /api/test/...` endpoint so it can be exercised without
  Twitch — do this as part of building the feature, not a follow-up.** For the **UI control**, prefer
  the **operator dashboard (`overlay/dashboard.html`)** going forward — add it as a button/section there
  (its own tab, or the Players-tab action row for player/card admin), NOT buried in `test.html`.
  `test.html` is the **legacy** panel (embedded in the dashboard's "Test controls" tab); it still holds
  the older per-mechanic buttons, but new operator actions belong in `dashboard.html` directly.
- **Overlay panels/popups dock on the LEFT (like the inventory/collection `#cards-panel`), never
  centred** — they slide in from the left edge over a transparent area so stream content stays clear.
  Use the `.info-modal` class (left-docked: `#houses-panel`, `#map-panel`, `#rules-panel`) or the small
  left popups (the `#stat-stack` dice/rank cards). All overlay popups go through the popup queue in
  `main.js` (`enqueuePopup`) so they hold their full duration and never stomp each other.
- **Z-index tiers (don't let "last opened wins" creep back in):** info windows
  (`#cards-panel`/`#leaderboard-panel`/`.info-modal`/`#houses-panel`/`#skins-panel`) = **80** (all one
  tier, behind everything); the **roll panel** (board/tiles) = **100** (always IN FRONT of open windows);
  the small **stat popups** (`#stat-stack`, dice/rank) = **110** (always above the info windows); the
  **booster + duel** full reveals = **120**; **card-activation / clash** effects = **130/131**; the duel
  **projectile** = **132**. Keep new panels in the 80 tier and new transient effects ≥120.
- New tile type: `TileType` union + `BOARD` + `resolveTileEffect` (game.ts), optionally `processRoll`
  (server.ts), and on the overlay `EFFECT_COLORS` (animation.js) + the sound map (sounds.js) + a
  landing branch in `animateRollEvent` (main.js) if it has its own overlay (see the `duel`/`house`/`cafe`
  branches). Add a matching `/api/test/...` preview (or it's covered by `/api/test/tile?type=`).
- **ALWAYS keep the `!rules` guide and the `!map` in sync when tiles change.** ANY time you add, remove,
  rename, recolor, or change the numbers/behaviour of a tile, you MUST also update **both**:
  - the **`!rules` tile guide** — the `tiles` array in `showRulesInfo` (main.js); pass any number it
    shows through the `rules` payload in `broadcastRules` (server.ts) so the text never drifts (e.g.
    `houseRentPercent`, `cafeTollPercent`, `propertyDice`, `taxPercent`, `startLandBonus`).
  - the **`!map` legend** — the `_TILE_EMOJI` table in main.js (a missing type falls back to a white ⬜),
    and the owner-rendering in `showBoardMap` if the tile is ownable (house/cafe). The map ring is
    **dynamic** (`_ringLayout(n)` picks cols/rows + walks the border for ANY tile count; even counts
    close perfectly, odd counts leave 1 gap) — it is no longer hard-coded to 24.
  Treat these two as part of "done" for any tile edit, not a follow-up.
- **Board edits remap ownership by tile IDENTITY, not index.** `PUT /api/config/board` reads each incoming
  tile's pre-normalise `id` (the editor preserves it through reorder) → builds an old→new position map →
  `remapHouses`/`remapCafes` re-key the ownership rows so a building FOLLOWS its tile, then `pruneOwnership`
  drops any house/cafe row whose new tile isn't that type (retyped) or was deleted. `clampPositionsToBoard`
  wraps players left off a shrunk board. So reorder/insert/delete keeps ownership + the sprite attached to
  the right tile.
- Per-player PvP/board state (like House ownership) lives in its own SQLite table accessed only through
  `db.ts`, is surfaced to fresh overlays via `buildState()`, and kept in sync on the overlay from the
  relevant `roll`-event payload.
- New card: append one entry to `CARDS` in `cards.ts` (name, image, rarity, effect) + drop the PNG.
- Coins clamp at 0. `coins`/`weekly_coins` reset on the weekly season; `total_tiles`/`laps`/
  `lifetime_earned`/`dice_used` persist (all-time). `processRoll` bumps both via `addRollStats`:
  `lifetime_earned += max(0, net coins gained this roll)`; `dice_used += 1 per roll` (every roll
  spends a die to roll — roll-again still counts +1 since its refund is a separate gain; jail escape
  counts +1; the 2nd-phase dice of duel/house/gamble/jackpot aren't pool dice so they never add — the
  stat fires once per roll). The leaderboard broadcast carries all three sections via `lbPayload()`
  (`weekly` / `allTimeMoney` / `allTimeDice`).

## Dashboard / config API (operator dashboard at `/dashboard.html`)
- `GET /api/config` — full editable config: `{ board, cards, tunables, meta }` (`meta` has tileTypes,
  cardEffectKinds, rarities, restartTunables, and `cardImages` = filenames in `overlay/assets/cards/`).
- `PUT /api/config/board` (body `{board:[…tiles]}`) — replace the board (applies live + persists +
  rebroadcasts state + wraps any out-of-range player positions via `clampPositionsToBoard`).
  `PUT /api/config/cards` (`{cards:[…]}`) — replace the card catalogue. `PUT /api/config/rarities`
  (`{tier:weight}` or `{tier:{weight,label,color}}`) — patch the gacha pull weights (`applyRaritiesConfig`).
  `PUT /api/config/tunables` (`{KEY:number}`) — patch the live tunables (restart-only keys ignored).
- `GET /api/players` — all viewers ranked by weekly coins (rank/dice/money/position/laps) for the table.
- `GET /api/history?limit=&type=&user=&afterId=` — human-readable event log (afterId = poll new rows).

## Test / admin endpoints (no Twitch needed; all wired as buttons in `test.html`)
- `GET /api/roll?username=Name` — simulate a roll (bare = `!roll`; **`&count=N`** = `!roll N` across all
  buckets; **`&all=1`** = `!roll all`, deplete every bucket).
- `GET /api/test/tile?type=coin|tax|tax-percent|bonus|start|roll-again|booster` — land on any tile type
  (`tax-percent` = the `-25%` tile; `start` = land ON START = the +50% bullseye; give the user coins first).
- `GET /api/test/startpass?username=` — PASS OVER START (stop + collect salary, then land on a tile after it).
- `GET /api/test/skip` (jail-bars animation) · `GET /api/test/die` (roll-again preview).
- `GET /api/test/duel?username=&win=1|0` · also `&activate=<cardId>` (gain card), `&protect=1` (⚔️
  defender card), `&broke=1` (penniless rival) · `GET /api/test/jail?die=1-6` (jail escape-roll).
- `GET /api/test/house?username=&action=build|collect|rent|steal&die=` · `&card=1` (🗝️ override the
  🏡 steal-clash) · `&activate=<cardId>` (coin card on collect/rent).
- `GET /api/test/cafe?username=&action=build|steal|toll|own&amount=N&activate=<lossCardId>` (mutates real
  cafe ownership / coins; `own` previews the Dice ×2 drop, `toll` + activate previews a loss card) ·
  `GET /api/admin/clear-cafes` (clear all cafe ownership).
- `GET /api/test/gamble?username=&die=1-6&activate=<cardId>` (forces the gamble die; mutates real coins).
- `GET /api/test/jackpot?username=&fill=N&amount=N&activate=<cardId>` · `GET /api/admin/jackpot?fill=N&reset=1`.
- `GET /api/test/booster?username=&rarity=1-5&count=1-3&card=<id>` — open a booster (force rarity / pull size / a specific card).
- `GET /api/test/welcome?username=` (replay the first-timer welcome) · `GET /api/test/startpack?username=&count=`.
- `GET /api/test/activate?username=&card=<id>&type=gain|loss` — preview a coin-card auto-effect on a plain tile.
- `GET /api/test/inventory|collection|dice?username=` — show those overlays (dice = the `!dice` popup,
  now with the per-bucket cap + "minutes to next watch die"). `dice` also takes **`&target=Name`** →
  simulate `!dice Name` (shows that player's dice).
- `GET /api/test/money?username=` (the `!money`/`!rank` popup; **`&target=Name`** → simulate `!rank Name`)
  · `GET /api/test/houses` (`!houses`/`!house`
  — lists ALL buildings: the 4 House tiles + the Cafe, each with its 🏠/☕ emoji + owner or "for sale") ·
  `GET /api/test/map` (`!map`) · `GET /api/test/rules` (`!rules`).
- `GET /api/test/skins?username=` (`!skins` chooser) · `GET /api/test/skin?username=&n=` (equip Nth animal,
  `n=0` clears) · `GET /api/animals` (raw sprite manifest).
- `GET /api/cards` · `GET /api/inventory?twitchId=` · `GET /api/collection?twitchId=`.
- `GET /api/state` · `GET /api/leaderboard` · `GET /api/leaderboard/show`.
- `GET /api/twitch/rewards` (list channel-point rewards) · `GET /api/twitch/create-roll-reward?title=&cost=`.
- `GET /api/admin/reset-dice` · `reset-user?username=` · `POST give-dice/:twitchId` ·
  `clear-cards?username=` **or `?twitchId=`** (one player's cards) · `clear-all-cards` (wipe EVERY
  collection) · `clear-houses` (demolish all houses) · `clear-cafes` (clear cafe ownership)
  · `gift-booster` (give EVERY viewer ONE booster at the normal booster-tile odds — silently records the
  pulls, NO broadcast/overlay, does NOT wipe). The card-economy buttons (🎁 give 1 pack / 🗑️ clear ALL)
  + per-player 🎴 view / 🗑️ clear all live on the dashboard's **Players** tab.
  · `wipe-users` (delete ALL players + cards + houses + cafes, keeps auth) · `clear-token`.

## Roadmap
Phased feature plan at `C:\Users\tiend\.claude\plans\tile-ideas-some-might-wondrous-snowflake.md`.
**Built (≈ Phases 1–3 + most of 4's cards):** first-timer **Welcome** (start on START + one-time 7-dice
bag → 10 rolls day one + a welcome pack) and a free **pack on passing START** (both 25/50/25 for 1/2/3
cards), three-section leaderboard (this-week money / all-time money / all-time dice), three-bucket dice +
10am persistent grant/season reset, **gacha card collection** (boosters, inventory, compact+autoscroll
collection book, auto-effects that apply to **every** money move and are **consumed on use**), all the card/booster/activation
animations incl. the **event-card clash** (🗝️ shatters 🏡), jail escape-roll, the **`!dice` left popup**,
PvP **duel** tile (an **HP fight** — best of 3 hearts, fair 50/50, two-way stakes: loser pays 25% / 40%
flawless; ⚔️ protect = +1 heart; per-round tackle + KO knockback), PvP **House Rent** tiles (build/rent/steal;
🗝️ override vs 🏡 protect; **land on your own → Dice ×2**), the PvP **Cafe** `☕` tile (own by landing with
a built storefront, toll-on-pass with loss cards + a stop-on-the-tile pass animation, steal-on-land, **own
→ Dice ×2**), the **Gamble** `?` tile (neutral-EV %, min 💰40 win), the **Jackpot** `💰` tile (hidden
pot fed by taxes, won whole then reseeds), and the **percent-tax** `-25%` tile (wealth-scaling tax that
feeds the jackpot). **Skip tiles removed** (felt bad — wasted a scarce die). Player frames default **off**.
**Animal characters** (the `!skins`/`!skinN` Fat Animal sprites — idle on the strip, a true-parabola jump
hopping tile→tile, a 3-hop **happy cheer** on any earn, **hurt/dizzy** on a loss, the 2nd-phase gamble/house
die thrown with a jump like movement, and punch/throw/hurt/dead in duels; mirrored to face the travel
direction, seated on the tile via tweakable `--animal-x/--animal-y`, all frames preloaded so nothing flickers;
default off → profile-pic only). The **money badge** shows rank + this-week coins
(gold/silver/bronze top-3 frames). The **operator
dashboard** (`/dashboard.html`) gives a live player table, a **human-readable history log**, and
**no-code editors** for the board (reorder/insert/delete tiles), cards (name/art/rarity/effect) and the
live tunables — all backed by `data/<db>.config.json`.
**Not yet built:** more PvP tiles (hunt/swap/tax-redistribute, the planned Supermarket/Hotel), a
**cosmetics shop** (frame seam exists, no shop/commands/unlock tiers), a **subscriber-perk** system
(higher dice cap etc.), and **seasons / Hall of Champions** (weekly coin+dice reset exists, but no
champion archive/titles). Also no in-chat replies (info goes to overlay), and no roll **cooldown** in code.
