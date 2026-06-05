import { RefreshingAuthProvider } from '@twurple/auth';
import { ApiClient } from '@twurple/api';
import { EventSubWsListener } from '@twurple/eventsub-ws';
import { saveTokens, getStoredTokens } from './db';

let apiClient: ApiClient | null = null;
let wsListener: EventSubWsListener | null = null;

export function getApiClient(): ApiClient | null {
  return apiClient;
}

export interface TwitchHandlers {
  onRoll: (twitchId: string, username: string, displayName: string, profileImage: string) => Promise<void>;
  onLeaderboard?: () => void;
  onReset?: (username: string) => void;
  onInventory?: (twitchId: string) => void;
  onCollection?: (twitchId: string) => void;
  onDice?: (twitchId: string) => void;
  onMoney?: (twitchId: string) => void;
  onHouses?: () => void;
  onMap?: (twitchId: string) => void;
  onRules?: () => void;
  onSkins?: (twitchId: string) => void;
  onSetSkin?: (twitchId: string, username: string, displayName: string, profileImage: string, n: number) => void;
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
    onMoney, onHouses, onMap, onRules, onSkins, onSetSkin,
  } = handlers;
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
    const user = await apiClient!.users.getUserById(event.userId);
    await onRoll(
      event.userId,
      event.userName,
      event.userDisplayName,
      user?.profilePictureUrl ?? '',
    );
  });

  // Chat command !roll
  wsListener.onChannelChatMessage(broadcasterId, broadcasterId, async (event) => {
    const text = event.messageText.trim().toLowerCase();

    if (text === '!roll') {
      const user = await apiClient!.users.getUserById(event.chatterId);
      onRoll(
        event.chatterId,
        event.chatterName,
        event.chatterDisplayName,
        user?.profilePictureUrl ?? '',
      );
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

    if (text === '!dice' && onDice) {
      onDice(event.chatterId);
    }

    if ((text === '!money' || text === '!rank' || text === '!coins') && onMoney) {
      onMoney(event.chatterId);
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

    // !skins / !skin — open the animal chooser; !skin<N> / !skin0 / !skinoff — pick/clear.
    const skinPick = text.match(/^!skin\s*(\d+|off|none)$/);
    if (skinPick && onSetSkin) {
      const n = /^\d+$/.test(skinPick[1]) ? Number(skinPick[1]) : 0;
      const user = await apiClient!.users.getUserById(event.chatterId);
      onSetSkin(event.chatterId, event.chatterName, event.chatterDisplayName, user?.profilePictureUrl ?? '', n);
    } else if ((text === '!skins' || text === '!skin') && onSkins) {
      onSkins(event.chatterId);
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
