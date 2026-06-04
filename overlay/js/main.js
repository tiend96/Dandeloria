const WS_URL = `ws://${location.host}/ws`;
let ws = null;

const rollQueue = [];
let animating = false;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const nextFrame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

// Update a badge above the character (strip-rolled / strip-dice) and replay its pop.
function popBadge(id, text) {
  const b = document.getElementById(id);
  if (!b) return;
  b.textContent = text;
  b.classList.remove('hidden');
  b.style.animation = 'none';
  void b.offsetWidth;   // force reflow so the CSS pop animation replays
  b.style.animation = '';
}

function connect() {
  ws = new WebSocket(WS_URL);
  ws.onopen  = () => console.log('[WS] connected');
  ws.onclose = () => setTimeout(connect, 3000);
  ws.onerror = () => ws.close();
  ws.onmessage = (e) => {
    let msg; try { msg = JSON.parse(e.data); } catch { return; }
    handleMessage(msg);
  };
}

function handleMessage(msg) {
  switch (msg.type) {
    case 'state':
      initBoard(msg.board);
      syncHouses(msg.houses);
      updateLeaderboard(msg.leaderboard.weekly, msg.leaderboard.allTimeMoney, msg.leaderboard.allTimeDice);
      break;
    case 'roll':         enqueueEvent(msg); break;
    case 'leaderboard':  updateLeaderboard(msg.weekly, msg.allTimeMoney, msg.allTimeDice); break;
    case 'show-leaderboard':
      updateLeaderboard(msg.weekly, msg.allTimeMoney, msg.allTimeDice);
      showLeaderboard(10000);
      break;
    case 'no-dice':      showNoDice(msg.displayName); break;
    case 'skipped':      enqueueEvent(msg); break;
    case 'jail-attempt': enqueueEvent(msg); break;
    case 'state-update': updateLeaderboard(msg.leaderboard.weekly, msg.leaderboard.allTimeMoney, msg.leaderboard.allTimeDice); break;
    case 'show-inventory':  showInventory(msg); break;
    case 'show-collection': showCollection(msg); break;
    case 'dice-info':       showDiceInfo(msg); break;
  }
}

// Replace the local house-ownership map from a fresh `state` broadcast.
function syncHouses(houses) {
  if (typeof HOUSES !== 'object') return;
  for (const k of Object.keys(HOUSES)) delete HOUSES[k];
  (houses || []).forEach((h) => { HOUSES[h.tileId] = h.owner; });
}

// !dice → toast with the two buckets (Daily + Watch)
let _dicePopTimer = null;
function showDiceInfo(msg) {
  const pop = document.getElementById('dice-popup');
  if (!pop) {
    // Fallback if the popup element isn't present.
    showToast(`🎲 ${msg.displayName} — ${msg.total} dice left`, 5000);
    return;
  }
  document.getElementById('dice-pop-avatar').src = msg.profileImage || 'assets/avatar-fallback.svg';
  document.getElementById('dice-pop-name').textContent = msg.displayName;

  // A row of 🎲 — one per die, capped so a big stack doesn't overflow; the exact count
  // always shows on the right.
  const CAP = 12;
  const dice = document.getElementById('dice-pop-dice');
  dice.innerHTML = '';
  if (msg.total > 0) {
    for (let i = 0; i < Math.min(msg.total, CAP); i++) {
      const d = document.createElement('span'); d.className = 'die-pip'; d.textContent = '🎲';
      dice.appendChild(d);
    }
    if (msg.total > CAP) {
      const more = document.createElement('span'); more.className = 'die-more'; more.textContent = `+${msg.total - CAP}`;
      dice.appendChild(more);
    }
    const cnt = document.createElement('span'); cnt.id = 'dice-pop-count'; cnt.textContent = `${msg.total} left`;
    dice.appendChild(cnt);
  } else {
    const none = document.createElement('span'); none.className = 'die-none'; none.textContent = 'No dice left — earn more by watching!';
    dice.appendChild(none);
  }

  // Breakdown of the buckets (omit any that are empty).
  const parts = [];
  if (msg.daily)   parts.push(`📅 ${msg.daily} Daily`);
  if (msg.watch)   parts.push(`⏱️ ${msg.watch} Watch`);
  if (msg.welcome) parts.push(`🎁 ${msg.welcome} Welcome`);
  document.getElementById('dice-pop-sub').textContent = parts.join('  ·  ');

  pop.classList.remove('hidden');
  void pop.offsetWidth;
  pop.classList.add('visible');
  clearTimeout(_dicePopTimer);
  _dicePopTimer = setTimeout(() => {
    pop.classList.remove('visible');
    setTimeout(() => pop.classList.add('hidden'), 450);
  }, 6000);
}

// ── Animation queue ───────────────────────────────────────────────────────────
// Rolls and skips share the roll panel, so they must play one at a time.
function enqueueEvent(event) {
  rollQueue.push(event);
  if (!animating) processNext();
}

function processNext() {
  if (!rollQueue.length) { animating = false; return; }
  animating = true;
  const event   = rollQueue.shift();
  const animate = event.type === 'skipped' ? animateSkipEvent
                : event.type === 'jail-attempt' ? animateJailAttempt
                : animateRollEvent;
  animate(event).then(processNext);
}

// ── Roll wrapper: first-timer welcome → the roll → any passing-START pack ──────
async function animateRollEvent(event) {
  if (event.welcome) await animateWelcome(event);
  await animateRollCore(event);
  if (event.startPack && event.startPack.cards && event.startPack.cards.length) {
    await sleep(350);
    await animateBoosterOpen(event.startPack);
  }
}

// ── Player frame / skin ───────────────────────────────────────────────────────
// Default = NO frame (just the round #strip-avatar). To equip a cosmetic frame,
// drop the art in overlay/assets/skins/ and call setStripFrame('frame-gold.svg').
// Pass null/'' to clear it back to no frame. (When a skins system exists, send the
// player's equipped skin on the roll event and call this from the roll handlers.)
function setStripFrame(file) {
  const f = document.getElementById('strip-frame');
  if (!f) return;
  if (file) f.setAttribute('src', 'assets/skins/' + file);
  else f.removeAttribute('src');
}

// ── First-timer welcome: "Welcome to Dandeloria!" + a ×N dice bag + a free pack ─
async function animateWelcome(event) {
  const { displayName, profileImage, welcome } = event;

  // Set up the panel with the character standing on START.
  document.getElementById('strip-avatar').src = profileImage || '';
  applyRankGlow(event.twitchId); // new viewer won't be Top 5, but this clears any stale glow
  document.getElementById('strip-username').textContent = displayName;
  document.getElementById('strip-dice').classList.add('hidden');
  document.getElementById('strip-rolled').classList.add('hidden');
  hideEffectResult();
  buildTileStrip(0, 0); // 3-tile strip centred on START (… 23 · START · 1 …)

  document.getElementById('roll-panel').classList.add('visible');
  await nextFrame();
  const positions = getStripTilePositions();
  if (positions.length) {
    const idx = 0; // START is the character's own (leftmost) tile
    positionTokenVertically(positions[idx]);
    snapTokenX(positions[idx].centerX);
    revealStripTile(idx);
  }
  await sleep(650);

  // Welcome text + fanfare.
  showToast(`🎉 ${welcome.text || 'Welcome!'} — here's a starter bag of dice + a free pack!`, 4500);
  showEffectResult({ type: 'bonus', message: `🎉 ${welcome.text || 'Welcome!'}` });
  playBonus();
  await sleep(950);

  // A die drops on them carrying a ×N (the welcome bag), like the +1 tile.
  spawnDieDrop(`×${welcome.dice}`);
  playRollAgain();
  popBadge('strip-dice', `🎲 +${welcome.dice} dice!`);
  await sleep(1900);

  // Slide the panel away, then open the welcome pack.
  document.getElementById('roll-panel').classList.remove('visible');
  await sleep(450);
  if (welcome.booster) await animateBoosterOpen(welcome.booster);
  await sleep(250);
}

// ── Full roll animation sequence ──────────────────────────────────────────────
// The twitchId currently shown on the strip — so the glow can update live if the
// leaderboard shifts mid-animation.
let _stripTwitchId = null;
function applyRankGlow(twitchId) {
  _stripTwitchId = twitchId || null;
  refreshTokenRankGlow();
}
function refreshTokenRankGlow() {
  const wrap = document.getElementById('strip-avatar-wrap');
  if (wrap) wrap.classList.toggle('gold-rank', isTopRank(_stripTwitchId));
}

async function animateRollCore(event) {
  const { displayName, profileImage, dice, fromTile, toTile, effect, passedStart } = event;

  // ── Setup ──
  document.getElementById('strip-avatar').src = profileImage || '';
  applyRankGlow(event.twitchId); // Top-5-this-week → gold shimmer frame on the token
  document.getElementById('strip-username').textContent = displayName;
  document.getElementById('strip-dice').classList.add('hidden');
  document.getElementById('strip-rolled').classList.add('hidden');
  hideEffectResult();
  buildTileStrip(fromTile, toTile);

  // ── 1. Board + character slide up ──
  document.getElementById('roll-panel').classList.add('visible');

  // Wait for layout to be ready
  await nextFrame();
  const positions = getStripTilePositions();
  if (!positions.length) return;

  // Fixed strip: the character's tile is index 0, and the landing is `dice` tiles in.
  const fromIdx = 0;
  const toIdx   = Math.min(event.dice, positions.length - 1);
  positionTokenVertically(positions[fromIdx]);
  snapTokenX(positions[fromIdx].centerX);

  // ── 2. Wait for panel slide to finish + small pause ──
  await sleep(600);

  // ── 3. Die spawns above the character ──
  spawnDice();
  await sleep(380); // spawn animation settles

  // ── 4. Die spins ──
  startDiceSpin();
  await sleep(1500); // spin for 1.5s...

  // ── 5. Character jumps up to hit the die ──
  playJump();
  jumpCharacterUp();
  await sleep(280); // character peaks at ~280ms (50% of 560ms jump)

  // ── 6. Character hits die — stops spin, shows result, die bumps ──
  playDieHit();
  landDice(dice);
  await sleep(280); // character lands back down

  // Die thrown → show the rolled value above the die symbol.
  popBadge('strip-rolled', `🎲 Rolled ${dice}`);

  // ── 7. Pause to read the result ──
  await sleep(1300);

  // ── 8. Die (and its "Rolled" badge) hide; character hops with the dice-left badge ──
  document.getElementById('dice-wrap').classList.add('hidden');
  // Now that the die is gone, show how many dice are left AFTER spending this one.
  // (A +1 tile bumps this back up on landing — see the hop callback below.)
  if (typeof event.newDice === 'number') {
    const spent = event.extraRoll ? Math.max(0, event.newDice - 1) : event.newDice;
    popBadge('strip-dice', `🎲 ${spent} left`);
  }

  // On a house BUILD, the empty "for sale" plot stays visible while the character
  // rolls toward it, then is cleared the instant the landing tile is revealed —
  // BEFORE the highlight — so you never see plot + highlight together. Other house
  // tiles passed along the way keep their plot.
  const onHopReveal = (current) => {
    if (current === toIdx && effect.type === 'house' && event.house && event.house.action === 'build') {
      const landingTile = document.querySelectorAll('.strip-tile')[toIdx];
      landingTile?.parentElement?.querySelector('.tile-plot')?.remove();
    }
  };

  await new Promise(resolve => {
    hopTokenAcrossStrip(positions, fromIdx, toIdx, null, async () => {
      if (passedStart) { showToast(`${displayName} passed START — collected 💰100 salary!`); playLapComplete(); }

      // Booster tile: show the tile result briefly, then hand off to the pack-rip reveal.
      if (effect.type === 'booster' && event.booster) {
        playTileEffect('booster');
        showEffectResult(effect);
        await sleep(900);
        document.getElementById('roll-panel').classList.remove('visible');
        await sleep(450);
        await animateBoosterOpen(event.booster);
        resolve();
        return;
      }

      // Duel tile: show "⚔️ Duel!", then the head-to-head dice-off.
      if (effect.type === 'duel' && event.duel) {
        playTileEffect('duel');
        showEffectResult(effect);
        await sleep(800);
        document.getElementById('roll-panel').classList.remove('visible');
        await sleep(450);
        if (event.duel.skipped) showToast(`${displayName} found no rivals to duel!`);
        else {
          // The card activates only AFTER the duel's 2nd phase resolves (loser faded,
          // winner centred + crowned) — fired from animateDuel's onResolved hook so it
          // flies in over the held result screen, never before there's a winner.
          const onDuelResolved = () => {
            if (event.duel.defenderCard) animateCardActivation(event.duel.defenderCard);
            else if (event.cardActivation) animateCardActivation(event.cardActivation, event.duel.amount || 0);
          };
          // A gain card (not the defender's ⚔️) will show the stolen amount, so the duel
          // banner drops the "💰X" to avoid showing it twice.
          const duelGainCard = !!event.cardActivation && !event.duel.defenderCard;
          await animateDuel(event.duel, displayName, profileImage, onDuelResolved, duelGainCard);
          if (event.duel.defenderProtected) {
            const d = event.duel.defenderProtected;
            showToast(`${d.icon} ${event.duel.opponent.displayName}'s ${d.name} repelled the duel!`);
          }
        }
        resolve();
        return;
      }

      // House tile: stays on the roll panel (no separate screen). The house is
      // built / paid / stolen right behind the tile the character landed on.
      if (effect.type === 'house' && event.house) {
        playTileEffect('house');
        // rent/steal = a VISITOR rolls a die first, so only show a neutral intro here;
        // animateHouseOnStrip reveals the outcome (red rent / steal) AFTER the die lands.
        const act = event.house.action;
        if (act === 'rent' || act === 'steal') {
          // Name the OWNER being visited: for a steal that's the old owner (the thief
          // is event.house.owner); for rent it's the owner.
          const owner = act === 'steal' ? event.house.oldOwner : event.house.owner;
          showEffectResult({ type: 'house', message: `🏠 ${(owner && owner.displayName) || 'Someone'}'s house — roll!` });
        } else if (!(act === 'collect' && event.cardActivation)) {
          // collect/build intro — skip the money line when a card will show the amount.
          showEffectResult({ type: 'house', message: houseMessage(event.house) });
        }
        const tileEl = document.querySelectorAll('.strip-tile')[toIdx];
        const houseOrigin = tileEl ? (() => { const r = tileEl.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })() : null;
        // 🗝️ override clash: the 🏡 protect card flies out of the house and shatters, then
        // the 🗝️ steal card flies from the character — BEFORE the house changes hands.
        if (act === 'steal' && event.house.stealCard) {
          await animateEventCardClash(event.house.stealCard, event.house.brokeCard, houseOrigin);
        }
        // Collect has NO 2nd phase → the gain card flies WITH the coin shower (looks good).
        let collectCardP = null;
        if (event.cardActivation && act === 'collect') {
          collectCardP = animateCardActivation(event.cardActivation, event.house.amount || 0);
        }
        // Pay Rent has a 2nd phase (die): the loss card activates the instant the rent
        // is settled — fired from animateHouseOnStrip's onPay hook so it flies WITH the
        // coin-loss animation (or immediately, with no wait, when the loss was blocked).
        const onRentPay = (event.cardActivation && act === 'rent')
          ? () => animateCardActivation(event.cardActivation, -(event.house.amount || 0))
          : null;
        // Suppress the in-strip money text whenever a card will show the amount itself.
        await animateHouseOnStrip(event.house, tileEl, displayName, !!event.cardActivation, onRentPay);
        // 🏡 won (blocked a die-6): show it defending — flies out of the house, no break.
        if (act === 'rent' && event.house.protectCard) {
          await animateProtectActivate(event.house.protectCard, houseOrigin);
        }
        if (collectCardP) await collectCardP;
        // Event-card callouts.
        if (event.house.forcedBy) showToast(`${event.house.forcedBy.icon} ${event.house.forcedBy.name} — guaranteed steal!`);
        if (event.house.blockedBy) showToast(`${event.house.blockedBy.icon} ${event.house.owner.displayName}'s ${event.house.blockedBy.name} blocked the steal!`);
        setTimeout(() => {
          document.getElementById('roll-panel').classList.remove('visible');
          setTimeout(resolve, 600);
        }, 1400);
        return;
      }

      // Gamble tile: land on "?", then a SECOND die is thrown — win/lose a % of your coins.
      if (effect.type === 'gamble' && event.gamble) {
        playTileEffect('gamble');
        showEffectResult({ type: 'gamble', message: '🎲 Gamble!' });
        await sleep(700);
        // Throw the gamble die above the character (reuse the move-die machinery).
        spawnDice();
        await sleep(380);
        startDiceSpin();
        await sleep(1400);
        playDieHit();
        landDice(event.gamble.die);
        await sleep(300);
        popBadge('strip-rolled', `🎲 Rolled ${event.gamble.die}`);
        await sleep(1100);
        document.getElementById('dice-wrap').classList.add('hidden');
        document.getElementById('strip-rolled').classList.add('hidden');
        // Resolve: green win / red loss / neutral.
        const g = event.gamble;
        const outType = g.amount > 0 ? 'bonus' : g.amount < 0 ? 'tax' : 'gamble';
        playTileEffect(outType);
        // Skip the bottom outcome text when a card will show the amount itself.
        if (!event.cardActivation) showEffectResult({ type: outType, message: g.message });
        triggerCoinParticles({ type: outType, coins: g.amount });
        // A coin card adjusted the gamble: activate it (flies from character → left).
        if (event.cardActivation) await animateCardActivation(event.cardActivation, g.amount);
        setTimeout(() => {
          document.getElementById('roll-panel').classList.remove('visible');
          setTimeout(resolve, 600);
        }, 2400);
        return;
      }

      // Jackpot tile: win the whole hidden pot — money bag burst + coin rain.
      if (effect.type === 'jackpot' && event.jackpot) {
        // A gain card boosted the pot: activate it CONCURRENTLY with the coin rain
        // (and suppress the duplicate "JACKPOT! +N" text — the card shows the amount).
        const jpCardP = event.cardActivation ? animateCardActivation(event.cardActivation, event.jackpot.amount) : null;
        await animateJackpot(event.jackpot, displayName, !!event.cardActivation);
        if (jpCardP) await jpCardP;
        document.getElementById('roll-panel').classList.remove('visible');
        setTimeout(resolve, 600);
        return;
      }

      playTileEffect(effect.type);
      // On a card activation the coin number rides on the card itself (no bottom number);
      // otherwise the effect/number shows at the bottom as usual.
      if (event.cardActivation) {
        const amt = (event.effect && typeof event.effect.coins === 'number') ? event.effect.coins : null;
        animateCardActivation(event.cardActivation, amt);
      } else {
        showEffectResult(effect);
      }
      triggerCoinParticles(effect);
      // A +1 (roll-again) tile returns the die — now the counter ticks back up.
      if (event.extraRoll && typeof event.newDice === 'number') {
        popBadge('strip-dice', `🎲 ${event.newDice} left`);
      }

      setTimeout(() => {
        document.getElementById('roll-panel').classList.remove('visible');
        setTimeout(resolve, 600);
      }, 2400);
    }, onHopReveal);
  });
}

// ── Skip animation: character is shown, then jailed ──────────────────────────
async function animateSkipEvent(event) {
  const { displayName, profileImage, position } = event;

  // ── Setup ──
  document.getElementById('strip-avatar').src = profileImage || '';
  applyRankGlow(event.twitchId);
  document.getElementById('strip-username').textContent = displayName;
  document.getElementById('strip-dice').classList.add('hidden');
  document.getElementById('strip-rolled').classList.add('hidden');
  hideEffectResult();

  // Show the character standing on their current tile (1-tile strip → token on the middle tile)
  const pos = (typeof position === 'number') ? position : 0;
  buildTileStrip(pos, pos);

  // ── Board + character slide up ──
  document.getElementById('roll-panel').classList.add('visible');

  await nextFrame();
  const positions = getStripTilePositions();
  if (!positions.length) return;

  const idx = 0; // the character stands on its own (leftmost) tile
  positionTokenVertically(positions[idx]);
  snapTokenX(positions[idx].centerX);
  revealStripTile(idx);

  // ── Wait for the panel slide-up, then a small beat ──
  await sleep(700);

  // ── Jail bars slam down over the character ──
  dropJailBars(displayName);
  await sleep(300);   // wait for the bars to hit the ground...
  playJailShut();     // ...then clang on impact
  await sleep(2100);  // hold the cage so viewers read it

  // ── Clear + hide ──
  clearJailBars();
  document.getElementById('roll-panel').classList.remove('visible');
  await sleep(600);
}

// ── Jail escape-roll: spin a die in the cage → bars (1–3) or hop out (4–6) ─────
async function animateJailAttempt(event) {
  const { displayName, profileImage, escapeDie, escaped, move, fromTile, toTile, passedStart, newDice } = event;

  // ── Setup ──
  document.getElementById('strip-avatar').src = profileImage || '';
  applyRankGlow(event.twitchId);
  document.getElementById('strip-username').textContent = displayName;
  document.getElementById('strip-dice').classList.add('hidden');
  document.getElementById('strip-rolled').classList.add('hidden');
  hideEffectResult();
  buildTileStrip(fromTile, toTile);

  document.getElementById('roll-panel').classList.add('visible');
  await nextFrame();
  const positions = getStripTilePositions();
  if (!positions.length) return;

  const fromIdx = 0; // the character's own (leftmost) tile
  const toIdx   = escaped ? Math.min(move, positions.length - 1) : 0;
  positionTokenVertically(positions[fromIdx]);
  snapTokenX(positions[fromIdx].centerX);
  revealStripTile(fromIdx);

  await sleep(650); // panel slide-up

  // ── Spin the escape die above the character ──
  spawnDice();
  await sleep(380);
  startDiceSpin();
  await sleep(1300);
  playDieHit();
  landDice(escapeDie);
  await sleep(280);
  popBadge('strip-rolled', `🎲 Rolled ${escapeDie}`);
  await sleep(1100); // read the die

  document.getElementById('dice-wrap').classList.add('hidden');

  if (!escaped) {
    // 1–3 → stay: jail bars slam down (one turn lost, freed next turn)
    dropJailBars(displayName);
    await sleep(300);
    playJailShut();
    await sleep(2000);
    clearJailBars();
  } else {
    // 4–5 → move 2; 6 → jailbreak, move 6 (sparkle + bigger sound)
    if (escapeDie === 6) { playLapComplete(); sparkleBurstAt(document.getElementById('strip-token')); }
    else { playBonus(); }
    await new Promise(resolve => {
      hopTokenAcrossStrip(positions, fromIdx, toIdx, null, () => {
        if (passedStart) { showToast(`${displayName} passed START — collected 💰100 salary!`); playLapComplete(); }
        showEffectResult({ type: 'bonus', message: escapeDie === 6 ? '🔓 Jailbreak! Moved 6!' : '🔓 Escaped! Moved 2!' });
        if (typeof newDice === 'number') popBadge('strip-dice', `🎲 ${newDice} left`);
        setTimeout(resolve, 1900);
      });
    });
  }

  document.getElementById('roll-panel').classList.remove('visible');
  await sleep(600);
}

// Transient sparkle burst centered on a screen element (reuses cards.js spawnSparkles).
function sparkleBurstAt(el, color = '#ffe08a', n = 20) {
  if (!el || typeof spawnSparkles !== 'function') return;
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed; width:0; height:0; z-index:50; pointer-events:none;';
  const r = el.getBoundingClientRect();
  host.style.left = (r.left + r.width / 2) + 'px';
  host.style.top  = (r.top + r.height / 2) + 'px';
  document.body.appendChild(host);
  spawnSparkles(host, n, color, 170);
  setTimeout(() => host.remove(), 1300);
}

connect();
