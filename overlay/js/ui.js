// ── Leaderboard ───────────────────────────────────────────────────────────────

let leaderboardData = { weekly: [], allTimeMoney: [], allTimeDice: [] };
let lbHideTimer = null;

// The current Top 5 by THIS WEEK's money — they get the gold shimmer frame (or, with a
// character skin, the golden flame) on their moving token. Refreshed on every leaderboard broadcast.
let topRankIds = new Set();
function isTopRank(twitchId) { return !!twitchId && topRankIds.has(twitchId); }

function updateLeaderboard(weekly, allTimeMoney, allTimeDice) {
  leaderboardData = { weekly: weekly || [], allTimeMoney: allTimeMoney || [], allTimeDice: allTimeDice || [] };
  topRankIds = new Set((weekly || []).slice(0, 5).map((e) => e.twitch_id).filter(Boolean));
  // If the player currently shown on the strip just entered/left the Top 5, reflect it live.
  if (typeof refreshTokenRankGlow === 'function') refreshTokenRankGlow();
  renderLeaderboard();
}

function renderLeaderboard() {
  renderSection('lb-weekly', leaderboardData.weekly,       'weekly');
  renderSection('lb-money',  leaderboardData.allTimeMoney, 'money');
  renderSection('lb-dice',   leaderboardData.allTimeDice,  'dice');
}

function renderSection(id, entries, type) {
  const container = document.getElementById(id);
  if (!container) return;
  container.innerHTML = '';

  if (!entries.length) {
    container.innerHTML = '<div style="color:rgba(255,255,255,0.2);font-size:13px;font-weight:700;padding:6px 8px;">No players yet!</div>';
    return;
  }

  entries.slice(0, 5).forEach((entry, i) => {
    const row = document.createElement('div');
    row.className = 'lb-entry';

    const rank = document.createElement('div');
    rank.className = 'lb-rank';
    rank.textContent = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}`;

    const avatar = document.createElement('img');
    avatar.className = 'lb-avatar';
    avatar.src = entry.profile_image || '';
    avatar.alt = entry.display_name;
    avatar.onerror = () => { avatar.src = 'assets/avatar-fallback.svg'; };

    const info = document.createElement('div');
    info.className = 'lb-info';

    const name = document.createElement('div');
    name.className = 'lb-name';
    name.textContent = entry.display_name;

    const score = document.createElement('div');
    score.className = 'lb-score';
    score.textContent = type === 'weekly'
      ? `💰 ${entry.weekly_coins} coins`
      : type === 'money'
      ? `💰 ${entry.lifetime_earned} earned`
      : `🎲 ${entry.dice_used} dice`;

    info.appendChild(name);
    info.appendChild(score);
    row.appendChild(rank);
    row.appendChild(avatar);
    row.appendChild(info);
    container.appendChild(row);
  });
}

function showLeaderboard(autoHideMs = 10000) {
  renderLeaderboard();
  document.getElementById('leaderboard-panel').classList.add('visible');
  clearTimeout(lbHideTimer);
  if (autoHideMs > 0) {
    lbHideTimer = setTimeout(hideLeaderboard, autoHideMs);
  }
}

function hideLeaderboard() {
  document.getElementById('leaderboard-panel').classList.remove('visible');
  clearTimeout(lbHideTimer);
}

// ── Toasts ────────────────────────────────────────────────────────────────────
const toastQueue = [];
let toastBusy = false;

function showToast(message, duration = 3500) {
  toastQueue.push({ message, duration });
  if (!toastBusy) processToasts();
}

function processToasts() {
  if (!toastQueue.length) { toastBusy = false; return; }
  toastBusy = true;
  const { message, duration } = toastQueue.shift();

  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  container.appendChild(el);

  setTimeout(() => {
    el.style.animation = 'toast-out 0.3s ease-in forwards';
    setTimeout(() => { el.remove(); processToasts(); }, 300);
  }, duration);
}

function showNoDice(displayName, minutesToNextWatch) {
  // Mirror the !dice popup's wording: tell them how to earn one rather than "come back tomorrow".
  const tail = (minutesToNextWatch == null)
    ? 'keep watching to earn more!'
    : `keep watching ~${minutesToNextWatch} min to earn one more.`;
  showToast(`❌ ${displayName} — no dice left! ${tail}`);
}
