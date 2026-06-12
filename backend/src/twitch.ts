import { RefreshingAuthProvider } from '@twurple/auth';
import { ApiClient } from '@twurple/api';
import { EventSubWsListener } from '@twurple/eventsub-ws';
import { saveTokens, getStoredTokens } from './db';

let apiClient: ApiClient | null = null;
let wsListener: EventSubWsListener | null = null;

export function getApiClient(): ApiClient | null {
  return apiClient;
}

// Avatar lookups hit Twitch's Helix API, which is rate-limited. Calling it on EVERY
// command (one per !roll / redeem / skin pick) means a burst on a busy stream can 429
// and throw — which previously dropped the whole command (the roll was thrown away, no
// die spent). The avatar is purely cosmetic AND the DB already persists it, so we cache
// it in memory and hit Helix at most once per user per AVATAR_TTL_MS. On any failure we
// fall back to a stale cached url, else '' (db keeps the viewer's stored image via
// COALESCE). This NEVER throws, so it can never drop a command.
const AVATAR_TTL_MS = 30 * 60 * 1000;
const avatarCache = new Map<string, { url: string; ts: number }>();

async function getAvatar(userId: string): Promise<string> {
  const hit = avatarCache.get(userId);
  if (hit && Date.now() - hit.ts < AVATAR_TTL_MS) return hit.url;
  try {
    const url = (await apiClient!.users.getUserById(userId))?.profilePictureUrl ?? '';
    avatarCache.set(userId, { url, ts: Date.now() });
    return url;
  } catch (e) {
    console.error('[avatar] getUserById failed, using fallback:', e);
    return hit?.url ?? '';
  }
}

export interface TwitchHandlers {
  onRoll: (twitchId: string, username: string, displayName: string, profileImage: string, count?: number) => Promise<void>;
  onLeaderboard?: () => void;
  onReset?: (username: string) => void;
  onInventory?: (twitchId: string) => void;
  onCollection?: (twitchId: string) => void;
  onDice?: (twitchId: string, targetName?: string) => void;
  onMoney?: (twitchId: string, targetName?: string) => void;
  onHouses?: () => void;
  onMap?: (twitchId: string) => void;
  onRules?: () => void;
  onSkins?: (twitchId: string) => void;
  onSetSkin?: (twitchId: string, username: string, displayName: string, profileImage: string, n: number) => void;
  onSetSkinByName?: (twitchId: string, username: string, displayName: string, profileImage: string, name: string) => void;
  skinNames?: string[]; // the animal keys, so `!cat` / `!bunny` etc. can be matched as commands
}

export async function setupTwitch(
  clientId: string,
  clientSecret: string,
  broadcasterId: string,
  rewardId: string | null,
  rewardTitle: string | null,
  handlers: TwitchHandlers,
): Promise<{ authUrl: string; isReady: boolean }> {
  const {
    onRoll, onLeaderboard, onReset, onInventory, onCollection, onDice,
    onMoney, onHouses, onMap, onRules, onSkins, onSetSkin, onSetSkinByName, skinNames,
  } = handlers;
  const skinNameSet = new Set((skinNames ?? []).map((s) => s.toLowerCase()));
  const stored = getStoredTokens();

  if (!stored) {
    const redirectUri = 'http://localhost:3000/auth/callback';
    const scopes = [
      'channel:read:redemptions',
      'channel:manage:redemptions', // lets the app list + create the "Roll" reward
      'moderator:read:chatters',
      'user:read:chat',
    ].join('+');
    const authUrl =
      `https://id.twitch.tv/oauth2/authorize` +
      `?client_id=${clientId}` +
      `&redirect_uri=${encodeURIComponent(redirectUri)}` +
      `&response_type=code` +
      `&scope=${scopes}`;
    return { authUrl, isReady: false };
  }

  const authProvider = new RefreshingAuthProvider({ clientId, clientSecret });

  authProvider.onRefresh((_userId, newTokenData) => {
    saveTokens(
      newTokenData.accessToken,
      newTokenData.refreshToken ?? stored.refresh_token,
      newTokenData.expiresIn ?? 0,
    );
  });

  await authProvider.addUserForToken(
    {
      accessToken: stored.access_token,
      refreshToken: stored.refresh_token,
      expiresIn: 0,
      obtainmentTimestamp: 0,
    },
  );

  apiClient = new ApiClient({ authProvider });

  wsListener = new EventSubWsListener({ apiClient });
  wsListener.start();

  // Channel-point redeem → roll. We listen to ALL redemptions and decide which one
  // counts: an exact reward ID if you configured TWITCH_REWARD_ID, otherwise any reward
  // whose title contains TWITCH_REWARD_TITLE (default: "roll"). That way you can bind a
  // reward just by naming it — no UUID hunting required.
  const wantTitle = (rewardTitle || 'roll').toLowerCase();
  wsListener.onChannelRedemptionAdd(broadcasterId, async (event) => {
    const matches = rewardId
      ? event.rewardId === rewardId
      : event.rewardTitle.toLowerCase().includes(wantTitle);
    if (!matches) return;
    // Cached avatar (never throws) — the roll must never be gated/dropped by a Helix call.
    const profileImage = await getAvatar(event.userId);
    onRoll(event.userId, event.userName, event.userDisplayName, profileImage)
      .catch((e) => console.error('[redeem] onRoll failed:', e));
  });

  // Chat command !roll
  wsListener.onChannelChatMessage(broadcasterId, broadcasterId, async (event) => {
    const text = event.messageText.trim().toLowerCase();

    // `!roll` = a single throw; `!roll N` / `!rollN` = N throws (a multi-throw turn). The count
    // is clamped server-side (processTurn) and bounded by the dice the player actually holds.
    const rollCmd = text.match(/^!roll\s*(\d*)$/);
    if (rollCmd) {
      const count = rollCmd[1] ? parseInt(rollCmd[1], 10) : 1;
      // Cached avatar (never throws) — never let it gate or drop the roll (see redeem path).
      const profileImage = await getAvatar(event.chatterId);
      onRoll(event.chatterId, event.chatterName, event.chatterDisplayName, profileImage, count)
        .catch((e) => console.error('[!roll] onRoll failed:', e));
    }

    if (text === '!leaderboard' && onLeaderboard) {
      onLeaderboard();
    }

    if ((text === '!cards' || text === '!inventory') && onInventory) {
      onInventory(event.chatterId);
    }

    if (text === '!collection' && onCollection) {
      onCollection(event.chatterId);
    }

    // !dice [name] / !dice @name — own dice (no name) or a named player's dice.
    const diceCmd = text.match(/^!dice(?:\s+@?(\S+))?$/);
    if (diceCmd && onDice) {
      onDice(event.chatterId, diceCmd[1]);
    }

    // !money / !rank / !coins [name] / @name — own stats (no name) or a named player's.
    const moneyCmd = text.match(/^!(?:money|rank|coins)(?:\s+@?(\S+))?$/);
    if (moneyCmd && onMoney) {
      onMoney(event.chatterId, moneyCmd[1]);
    }

    if ((text === '!houses' || text === '!house') && onHouses) {
      onHouses();
    }

    if ((text === '!map' || text === '!board') && onMap) {
      onMap(event.chatterId);
    }

    if ((text === '!rules' || text === '!help') && onRules) {
      onRules();
    }

    // !skins / !skin — open the animal chooser. Equip by NAME (!cat, !bunny, …) is the main
    // way now; !skin<N> still works, and !skin0 / !skinoff / !skinnone clears back to the pic.
    const animalName = text.match(/^!([a-z]+)$/);
    const skinPick = text.match(/^!skin\s*(\d+|off|none)$/);
    if (skinPick && onSetSkin) {
      const n = /^\d+$/.test(skinPick[1]) ? Number(skinPick[1]) : 0;
      const profileImage = await getAvatar(event.chatterId);
      onSetSkin(event.chatterId, event.chatterName, event.chatterDisplayName, profileImage, n);
    } else if ((text === '!skins' || text === '!skin') && onSkins) {
      onSkins(event.chatterId);
    } else if (animalName && onSetSkinByName && skinNameSet.has(animalName[1])) {
      const profileImage = await getAvatar(event.chatterId);
      onSetSkinByName(event.chatterId, event.chatterName, event.chatterDisplayName, profileImage, animalName[1]);
    }

    // !reset <username> — broadcaster only
    if (text.startsWith('!reset ') && event.chatterId === broadcasterId && onReset) {
      onReset(text.slice(7).trim());
    }
  });

  return { authUrl: '', isReady: true };
}

export async function exchangeCode(
  clientId: string,
  clientSecret: string,
  code: string,
): Promise<void> {
  const res = await fetch(
    `https://id.twitch.tv/oauth2/token` +
    `?client_id=${clientId}` +
    `&client_secret=${clientSecret}` +
    `&code=${code}` +
    `&grant_type=authorization_code` +
    `&redirect_uri=${encodeURIComponent('http://localhost:3000/auth/callback')}`,
    { method: 'POST' },
  );
  const data = await res.json() as { access_token: string; refresh_token: string; expires_in: number };
  saveTokens(data.access_token, data.refresh_token, data.expires_in);
}

// List the channel's custom Channel-Point rewards (id + title + cost), so you can find
// the one to bind (and copy its id into TWITCH_REWARD_ID if you want an exact match).
export async function listRewards(broadcasterId: string) {
  if (!apiClient) return [];
  try {
    const rewards = await apiClient.channelPoints.getCustomRewards(broadcasterId);
    return rewards.map((r) => ({ id: r.id, title: r.title, cost: r.cost, isEnabled: r.isEnabled }));
  } catch {
    return [];
  }
}

// One-click create a "Roll the Dice" reward bound to a roll. Redemptions auto-fulfil
// (skip the request queue) so the points are spent immediately. Needs the
// `channel:manage:redemptions` scope (re-authorize at /auth/login after this update).
export async function createRollReward(broadcasterId: string, title = '🎲 Roll the Dice', cost = 100) {
  if (!apiClient) throw new Error('Twitch not connected — authorize at /auth/login first.');
  const reward = await apiClient.channelPoints.createCustomReward(broadcasterId, {
    title,
    cost,
    prompt: 'Roll the dice and move your token on the board!',
    autoFulfill: true,
    globalCooldown: 0,
  });
  return { id: reward.id, title: reward.title, cost: reward.cost };
}

export async function getChatters(
  clientId: string,
  broadcasterId: string,
): Promise<string[]> {
  if (!apiClient) return [];
  try {
    const chatters = await apiClient.chat.getChatters(broadcasterId);
    return chatters.data.map((c) => c.userId);
  } catch {
    return [];
  }
}
