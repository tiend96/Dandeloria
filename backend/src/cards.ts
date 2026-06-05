// ── Card catalogue + booster pull logic ──────────────────────────────────────
// To add a card: append one entry to CARDS with a name, image path, and rarity
// (1–5). Drop the matching PNG into overlay/assets/cards/ at that path. That's it.

export interface Rarity {
  stars: number;   // 1–5, also the rarity key
  label: string;
  color: string;   // glow / frame accent
  weight: number;  // relative pull weight (need not sum to 100)
}

// Pull odds per tier. 5★ at ~1% is the rare "wow"; lower tiers stay generous.
export const RARITIES: Record<number, Rarity> = {
  1: { stars: 1, label: 'Common',    color: '#9fb3c8', weight: 50 },
  2: { stars: 2, label: 'Uncommon',  color: '#7ed492', weight: 28 },
  3: { stars: 3, label: 'Rare',      color: '#5aa9e6', weight: 15 },
  4: { stars: 4, label: 'Epic',      color: '#b277e0', weight: 6 },
  5: { stars: 5, label: 'Legendary', color: '#f2c04d', weight: 1 },
};

// Each card carries one automatic, PASSIVE effect (applies whenever owned):
//   Coin effects (applied to a tile's coin gain/loss via applyCardEffects):
//     gain-mult  → multiply a coin/bonus gain by `value`  (×2, ×3)
//     gain-add   → increase a gain by `value` fraction      (+25% → 0.25)
//     loss-mult  → keep `value` fraction of a loss          (half loss → 0.5)
//     loss-negate→ cancel a loss entirely                   (value ignored)
//   Event effects (checked in processRoll on House / Duel tiles, value ignored):
//     house-steal  → landing on someone else's house ALWAYS steals it (not just on a 6)
//     house-protect→ YOUR house can't be stolen (a thief's 6/steal becomes plain rent)
//     duel-protect → you can't lose coins when picked as a duel defender
export type CardEffectKind =
  | 'gain-mult' | 'gain-add' | 'loss-mult' | 'loss-negate'
  | 'house-steal' | 'house-protect' | 'duel-protect';
export interface CardEffect { kind: CardEffectKind; value: number; label: string; icon: string; }

export interface Card {
  id: string;
  name: string;
  image: string;   // path served by the overlay; swap the PNG here later
  rarity: number;  // 1–5, keys into RARITIES
  effect: CardEffect;
}

// NOTE: the card IDs (test1.. / card6..) double as the art filename in
// overlay/assets/cards/<id>.png. To change art, drop a PNG at that path (see README in
// the response). New cards without art just render a blank frame until you add one.
export const CARDS: Card[] = [
  // ── 1★ commons (×4) ──
  { id: 'card6', name: 'ChopChop gets you a discount',    image: 'assets/cards/ChopCard.png', rarity: 1, effect: { kind: 'gain-add',     value: 0.15, label: 'Lucky +15%',       icon: '🪙' } },
  { id: 'card7', name: 'Chou tends to your wounds',     image: 'assets/cards/ChouCard.png', rarity: 1, effect: { kind: 'loss-mult',    value: 0.75, label: 'Loss −25%',        icon: '🧥' } },
  { id: 'card8', name: 'Chili tries his best',    image: 'assets/cards/ChiliCard.png', rarity: 1, effect: { kind: 'gain-add',     value: 0.10, label: 'Lucky +10%',       icon: '🌿' } },
  // ── 2★ uncommons (×2) ──
    { id: 'test1', name: 'Hanako gives you pastries',   image: 'assets/cards/HanakoCard.png', rarity: 2, effect: { kind: 'gain-add',     value: 0.25, label: 'Lucky +25%',       icon: '🍀' } },
  { id: 'test2', name: 'Calming Chinchilla Plant',   image: 'assets/cards/ChinchillaPlant.png', rarity: 2, effect: { kind: 'loss-mult',    value: 0.5,  label: 'Loss Halved',      icon: '🛡️' } },
  // ── 3★ rares (×2) ──
  { id: 'test3', name: 'Chonk Protecc',      image: 'assets/cards/Chonkcard.png', rarity: 3, effect: { kind: 'loss-negate',  value: 0,    label: 'Loss Blocked',     icon: '🧱' } },
  { id: 'card10', name: "Chowder's Charm", image: 'assets/cards/ChowderCard.png', rarity: 3, effect: { kind: 'duel-protect', value: 0,  label: 'Duel Loss Protection',    icon: '⚔️' } },
  // ── 4★ epic (×1) ──
  { id: 'card9', name: 'Horsewa Squatter',      image: 'assets/cards/horsewa.png', rarity: 4, effect: { kind: 'house-protect', value: 0,    label: 'House Protected',  icon: '🏡' } },
  { id: 'test4', name: "Chora's Genuine Crystal",   image: 'assets/cards/ChoraCard.png', rarity: 4, effect: { kind: 'gain-mult',    value: 3,    label: 'Triple Money',     icon: '👑' } },
  // ── 5★ legendary (×1) ──
  { id: 'test5', name: 'This is mine, peasant',     image: 'assets/cards/MikeImg.jpg', rarity: 5, effect: { kind: 'house-steal',  value: 0,    label: 'Guaranteed Property Steal', icon: '🗝️' } },
];

export const CARD_BY_ID: Record<string, Card> = Object.fromEntries(CARDS.map((c) => [c.id, c]));

// Replace the whole card catalogue (dashboard editor): swap CARDS' contents in place so every
// `import { CARDS }` consumer sees the new list, and rebuild the CARD_BY_ID index.
export function applyCardsConfig(cards: Card[]): void {
  CARDS.length = 0;
  CARDS.push(...cards);
  for (const k of Object.keys(CARD_BY_ID)) delete CARD_BY_ID[k];
  for (const c of CARDS) CARD_BY_ID[c.id] = c;
}

// Update rarity pull odds (dashboard): mutate RARITIES in place so rollCard() picks up the new
// weights live. Accepts `{ tier: weight }` or `{ tier: { weight,label,color } }`. `weight` is a
// RELATIVE pull weight (they need not sum to 100 — rollCard renormalises over active tiers).
export function applyRaritiesConfig(r: Record<string, number | Partial<Rarity>>): void {
  for (const [k, v] of Object.entries(r)) {
    const tier = Number(k);
    if (!RARITIES[tier]) continue;
    if (typeof v === 'number') { if (Number.isFinite(v)) RARITIES[tier].weight = Math.max(0, v); }
    else if (v && typeof v === 'object') {
      if (v.weight != null && Number.isFinite(v.weight)) RARITIES[tier].weight = Math.max(0, v.weight);
      if (v.label != null) RARITIES[tier].label = String(v.label);
      if (v.color != null) RARITIES[tier].color = String(v.color);
    }
  }
}

// Tiers that actually have at least one card, so odds renormalise as you add tiers.
function activeTiers(): number[] {
  return [...new Set(CARDS.map((c) => c.rarity))].sort((a, b) => a - b);
}

// How many cards a booster gives: 65% → 1, 25% → 2, 10% → 3. Duplicates are allowed
// (each rolled independently) and shown as separate cards. The welcome + passing-START
// packs use these same odds (no longer a more-generous rate).
export function rollBoosterSize(): number {
  const r = Math.random();
  return r < 0.10 ? 3 : r < 0.35 ? 2 : 1;
}

/** Roll one card: pick a rarity tier by weight, then a uniform card within it. */
export function rollCard(forcedRarity?: number): Card {
  let tier = forcedRarity;
  if (!tier) {
    const tiers = activeTiers();
    const total = tiers.reduce((s, t) => s + RARITIES[t].weight, 0);
    let r = Math.random() * total;
    tier = tiers[tiers.length - 1];
    for (const t of tiers) {
      r -= RARITIES[t].weight;
      if (r <= 0) { tier = t; break; }
    }
  }
  const pool = CARDS.filter((c) => c.rarity === tier);
  return pool[Math.floor(Math.random() * pool.length)] ?? CARDS[0];
}

/** Does this viewer own any card with the given effect kind? (For passive event cards.) */
export function ownsEffectKind(counts: Record<string, number>, kind: CardEffectKind): boolean {
  return CARDS.some((c) => c.effect.kind === kind && (counts[c.id] ?? 0) > 0);
}

/** The display label+icon of the (first) card with this effect kind, for toasts. */
export function effectLabel(kind: CardEffectKind): { label: string; icon: string; name: string } | null {
  const c = CARDS.find((x) => x.effect.kind === kind);
  return c ? { label: c.effect.label, icon: c.effect.icon, name: c.name } : null;
}

/** The full card for an effect kind, shaped like an activation (for the overlay's
 *  event-card activation animation — 🗝️ steal / 🏡 protect / ⚔️ duel-protect). */
export function eventCard(kind: CardEffectKind) {
  const c = CARDS.find((x) => x.effect.kind === kind);
  return c ? { ...decorate(c), kind: c.effect.kind, effectLabel: c.effect.label, icon: c.effect.icon } : null;
}

/** Flatten rarity meta + the effect blurb onto a card for the overlay. */
export function decorate(card: Card) {
  const r = RARITIES[card.rarity];
  return {
    id: card.id, name: card.name, image: card.image, rarity: card.rarity,
    stars: r.stars, color: r.color, label: r.label,
    effectLabel: card.effect.label, effectIcon: card.effect.icon,
  };
}

/** Owned cards only, richest first — for the inventory popup. */
export function buildInventory(counts: Record<string, number>) {
  const cards = CARDS.filter((c) => (counts[c.id] ?? 0) > 0)
    .map((c) => ({ ...decorate(c), count: counts[c.id] }))
    .sort((a, b) => b.rarity - a.rarity);
  const totalCount = cards.reduce((s, c) => s + c.count, 0);
  return { cards, distinct: cards.length, totalCount };
}

/** Every card with owned/locked state + completion — for the collection book. */
export function buildCollection(counts: Record<string, number>) {
  const entries = CARDS.map((c) => ({ ...decorate(c), count: counts[c.id] ?? 0, owned: (counts[c.id] ?? 0) > 0 }));
  const owned = entries.filter((e) => e.owned).length;
  return { entries, owned, total: CARDS.length, percent: Math.round((owned / CARDS.length) * 100) };
}

function activation(card: Card, delta: number) {
  return { ...decorate(card), kind: card.effect.kind, effectLabel: card.effect.label, icon: card.effect.icon, delta };
}

/**
 * Apply the single most impactful owned card to a coin delta.
 * Gains pick the best multiplier/bonus; losses prefer a full negate, else the
 * strongest mitigation. Returns the adjusted coins + the activated card (or null).
 */
export function applyCardEffects(coins: number, ownedIds: string[]) {
  const owned = ownedIds.map((id) => CARD_BY_ID[id]).filter(Boolean) as Card[];
  if (!coins || !owned.length) return { coins, activated: null as ReturnType<typeof activation> | null };

  if (coins > 0) {
    let best: Card | null = null;
    let bestMult = 1;
    for (const c of owned) {
      const m = c.effect.kind === 'gain-mult' ? c.effect.value
              : c.effect.kind === 'gain-add'  ? 1 + c.effect.value
              : 1;
      if (m > bestMult) { bestMult = m; best = c; }
    }
    if (best) {
      const newCoins = Math.round(coins * bestMult);
      return { coins: newCoins, activated: activation(best, newCoins - coins) };
    }
  } else {
    const negate = owned.find((c) => c.effect.kind === 'loss-negate');
    if (negate) return { coins: 0, activated: activation(negate, -coins) };
    let best: Card | null = null;
    let bestFrac = 1;
    for (const c of owned) {
      if (c.effect.kind === 'loss-mult' && c.effect.value < bestFrac) { bestFrac = c.effect.value; best = c; }
    }
    if (best) {
      const newCoins = Math.round(coins * bestFrac);
      return { coins: newCoins, activated: activation(best, newCoins - coins) };
    }
  }
  return { coins, activated: null as ReturnType<typeof activation> | null };
}
