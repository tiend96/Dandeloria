import cron from 'node-cron';
import { grantDailyDice, resetSeason, getAllViewers, addWatchDice, addWatchMinutes, getMeta, setMeta } from './db';
import { getChatters } from './twitch';
import { WATCH_BONUS_INTERVAL_MINUTES, DICE_CAP, DAILY_GRANT_HOUR } from './game';

// Track how many polling intervals each viewer has been present without a dice bonus
const watchIntervalCount: Map<string, number> = new Map();

// The "grant day" is the calendar date of the most recent DAILY_GRANT_HOUR (local)
// that has already passed. Before that hour, today's grant hasn't happened yet, so
// we still belong to yesterday's grant day.
function currentGrantDay(now: Date = new Date()): string {
  const d = new Date(now);
  if (d.getHours() < DAILY_GRANT_HOUR) d.setDate(d.getDate() - 1);
  return d.toLocaleDateString('en-CA'); // YYYY-MM-DD in local time
}

// Grant the daily dice if we've crossed into a new grant day since last time.
// Runs both on startup (catch-up if the server was off at the grant hour) and on
// the daily tick. node-cron does NOT fire missed schedules, so this persistence
// is what makes "start the server later and still get today's dice" work.
function maybeGrantDaily(onStateChange: () => void): void {
  const today = currentGrantDay();
  const last = getMeta('last_daily_grant');
  if (last === today) return; // already granted for this grant day
  grantDailyDice();
  setMeta('last_daily_grant', today);
  watchIntervalCount.clear();
  console.log(`[CRON] Daily dice granted for ${today} (previous: ${last ?? 'never'})`);
  onStateChange();
}

// The "season week" is the date of the most recent Monday at DAILY_GRANT_HOUR (local)
// that has passed. A season reset is due once we cross into a new one.
function currentSeasonWeek(now: Date = new Date()): string {
  const monday = new Date(now);
  const daysSinceMonday = (monday.getDay() + 6) % 7; // Mon=0, Tue=1, ... Sun=6
  monday.setDate(monday.getDate() - daysSinceMonday);
  monday.setHours(DAILY_GRANT_HOUR, 0, 0, 0);
  if (now.getTime() < monday.getTime()) monday.setDate(monday.getDate() - 7); // before this week's Monday 10am
  return monday.toLocaleDateString('en-CA');
}

// Reset the season (zero coins + dice) when we cross into a new week, with the same
// startup catch-up as the daily grant. First run only stamps a baseline so existing
// data is never wiped by simply deploying this.
function maybeResetSeason(onStateChange: () => void): void {
  const week = currentSeasonWeek();
  const last = getMeta('last_season_reset');
  if (last === undefined) { setMeta('last_season_reset', week); return; }
  if (last === week) return;
  resetSeason();
  setMeta('last_season_reset', week);
  console.log(`[CRON] Season reset for week of ${week} (previous: ${last})`);
  onStateChange();
}

export function startCrons(
  clientId: string,
  broadcasterId: string,
  onStateChange: () => void,
): void {
  // Catch up on startup (node-cron does NOT fire missed schedules). On a new week
  // reset the season first, then grant the day's dice so Monday players still get +3.
  maybeResetSeason(onStateChange);
  maybeGrantDaily(onStateChange);

  // Every day at DAILY_GRANT_HOUR local time: a season reset if a new week began
  // (Mondays), then the daily dice grant. Reset runs first, on purpose.
  cron.schedule(`0 ${DAILY_GRANT_HOUR} * * *`, () => {
    maybeResetSeason(onStateChange);
    maybeGrantDaily(onStateChange);
  });

  // Poll chatters every 5 minutes to track watch time
  cron.schedule('*/5 * * * *', async () => {
    if (!broadcasterId) return;
    const chatterIds = await getChatters(clientId, broadcasterId);
    if (!chatterIds.length) return;

    const viewers = getAllViewers();
    const viewerMap = new Map(viewers.map((v) => [v.twitch_id, v]));

    for (const chatterId of chatterIds) {
      const viewer = viewerMap.get(chatterId);
      if (!viewer) continue;

      addWatchMinutes(chatterId, 5);

      const count = (watchIntervalCount.get(chatterId) ?? 0) + 1;
      watchIntervalCount.set(chatterId, count);

      // Award 1 watchtime bonus die per WATCH_BONUS_INTERVAL_MINUTES present in chat
      const intervalsNeeded = WATCH_BONUS_INTERVAL_MINUTES / 5;
      if (count >= intervalsNeeded) {
        if (viewer.watch_dice < DICE_CAP) {
          addWatchDice(chatterId, 1);
          console.log(`[WATCH] +1 watchtime die for ${viewer.display_name}`);
        }
        watchIntervalCount.set(chatterId, 0);
      }
    }
  });
}
