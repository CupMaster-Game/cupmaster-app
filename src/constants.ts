export const chainId = 42220;
export const rpcUrls = [
  'https://forno.celo.org',
  'https://rpc.ankr.com/celo',
  'https://celo-json-rpc.stakely.io',
  'https://rpc.celocolombia.org',
];

// ---------------------------------------------------------------------------
// Game Types
// - 101: football_trivia
// - 102: guess_the_player
// - 103: match_the_flag
// - 201: match_prediction
// - 202: group_prediction
// - 203: knockout_bracket_prediction
// ---------------------------------------------------------------------------

export const GAME_TYPE_IDS = [101, 102, 103, 201, 202, 203] as const;
export type GameTypeId = (typeof GAME_TYPE_IDS)[number];
const GAME_TYPE_NAMES: Record<GameTypeId, string> = {
  101: 'football_trivia',
  102: 'guess_the_player',
  103: 'match_the_flag',
  201: 'match_prediction',
  202: 'group_prediction',
  203: 'knockout_bracket_prediction',
};
export function getGameTypeName(gameTypeId: GameTypeId): string {
  return GAME_TYPE_NAMES[gameTypeId];
}

// Price of one energy. These are the on-chain priceByItem[gameType][token]
// values set by setup-game.ts in the contracts repo. The app pays with G$ when
// the wallet holds enough, otherwise with the stablecoin it holds the most of.
// The G$ prices are set on their own: mini games cost 85 G$ ($0.01 at the
// 8,500 G$ buy rate), group/bracket 500 G$. A G$ purchase is still recorded as
// the item's USD price in revenue (see revenueUsdForPayment).
// Match prediction (201) is free: every user gets 1000 energy at signup.
export const GAME_ENERGY_PRICES_USD: Record<GameTypeId, string> = {
  101: '0.01',
  102: '0.01',
  103: '0.01',
  201: '0',
  202: '0.05',
  203: '0.05',
};
export const GAME_ENERGY_PRICES_GD: Record<GameTypeId, string> = {
  101: '85',
  102: '85',
  103: '85',
  201: '0',
  202: '500',
  203: '500',
};

// Points a prediction earns as soon as it is made (its result can earn more
// later). Used when the prediction is stored and when earned G$ is summed.
export const PREDICTION_SUBMIT_POINTS = {
  201: 10,
  202: 350,
  203: 350,
} as const;

export const SIGNUP_ENERGIES = {
  101: 1,
  102: 1,
  103: 1,
  201: 1000,
  202: 0,
  203: 0,
};

// ---------------------------------------------------------------------------
// Item types (the contract's buy(itemTypeId, token))
// - 101-203: one energy for that game type (GAME_TYPE_IDS)
// - 401-420: conversion packs (CONVERSION_PACKS), never revenue
// ---------------------------------------------------------------------------

export const CUPMASTER_GAME_ADDRESS = '0x6f874c978f406b4752cEac1F4b9936845E4902Af';
export const USDT_ADDRESS = '0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e';
export const USDC_ADDRESS = '0xcebA9300f2b948710d2653dD7B07f33A8B32118C';
export const USDm_ADDRESS = '0x765DE816845861e75A25fCA122bb6898B8B1282a';
export const GD_ADDRESS = '0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A'; // GoodDollar (G$)

export const GD_TOKEN_ID = 4 as const;

export const PAYMENT_TOKENS = {
  1: { address: USDT_ADDRESS, symbol: 'USDT', decimals: 6 },
  2: { address: USDC_ADDRESS, symbol: 'USDC', decimals: 6 },
  3: { address: USDm_ADDRESS, symbol: 'USDm', decimals: 18 },
  4: { address: GD_ADDRESS, symbol: 'G$', decimals: 18 },
};

export type PaymentTokenId = keyof typeof PAYMENT_TOKENS;

// Stablecoins that can be converted to and from G$. They always count as $1.
export const STABLE_TOKEN_IDS = [1, 2, 3] as const;
export type StableTokenId = (typeof STABLE_TOKEN_IDS)[number];

// ---------------------------------------------------------------------------
// Deposit types (user_deposits.deposit_type)
// ---------------------------------------------------------------------------

// What each deposit is for. `payoutToken` is the token paid back to the user
// as a 'conversion' payout once the deposit is confirmed, or null for deposit
// types that produce no payout. Adding a type: add it here AND to the
// deposit_type CHECK in schema.sql (plus a migration).
export interface DepositTypeDef {
  depositToken: PaymentTokenId;
  payoutToken: PaymentTokenId | null;
}

export const DEPOSIT_TYPES = {
  usdt_to_gd: { depositToken: 1, payoutToken: GD_TOKEN_ID },
  usdc_to_gd: { depositToken: 2, payoutToken: GD_TOKEN_ID },
  usdm_to_gd: { depositToken: 3, payoutToken: GD_TOKEN_ID },
  gd_to_usdt: { depositToken: GD_TOKEN_ID, payoutToken: 1 },
  gd_to_usdc: { depositToken: GD_TOKEN_ID, payoutToken: 2 },
  gd_to_usdm: { depositToken: GD_TOKEN_ID, payoutToken: 3 },
} as const satisfies Record<string, DepositTypeDef>;

export type DepositType = keyof typeof DEPOSIT_TYPES;

// ---------------------------------------------------------------------------
// G$ economy
// ---------------------------------------------------------------------------

// Fixed rates, in G$ per 1 USD. Stablecoins count as exactly 1 USD.

// Turns a G$ purchase of an item without a G$ price in GAME_ENERGY_PRICES_GD
// back into USD revenue. Energy purchases use their own USD price instead.
export const GD_PER_USD_ITEM = 10_000n;

// Buying G$ (stablecoin → G$ conversions): $1 = 8,500 G$. Also used to turn the
// USD reward pool into G$.
export const GD_PER_USD_BUY = 8_500n;

// Selling G$ (G$ → stablecoin conversions): 9,000 G$ = $1.
export const GD_PER_USD_SELL = 9_000n;

// Per-conversion maximum, in human-readable USD (both directions; for G$ →
// stablecoin the USD value is the stablecoin received). There is no minimum:
// any amount works as long as both sides are greater than 0.
export const CONVERT_MAX_USD = '20';

// How long a deposit request is valid. The frontend must not submit the
// deposit after this (it requests a fresh one instead). The contract cannot
// enforce it, so a late deposit is still honoured at quoted_payout_amount.
export const DEPOSIT_TTL_MS = 5 * 60 * 1000;

// Conversion packs: fixed-price items bought with buy() to pay a conversion
// request (MiniPay blocks deposit() but allows buy()). The ItemBought price
// must equal the request's amount; the backend then confirms the request like
// a deposit. Never revenue.
//   'buy'  packs (401-410): Buy G$, priced in each stablecoin at `amount` USD
//   'sell' packs (411-420): Sell G$, priced at `amount` G$
// On-chain prices are set by setup-game.ts in the contracts repo.
export const CONVERSION_PACKS: Record<number, { side: 'buy' | 'sell'; amount: string }> = {
  401: { side: 'buy', amount: '0.01' },
  402: { side: 'buy', amount: '0.03' },
  403: { side: 'buy', amount: '0.05' },
  404: { side: 'buy', amount: '0.10' },
  405: { side: 'buy', amount: '0.20' },
  406: { side: 'buy', amount: '0.25' },
  407: { side: 'buy', amount: '0.50' },
  408: { side: 'buy', amount: '1' },
  409: { side: 'buy', amount: '2' },
  410: { side: 'buy', amount: '5' },
  411: { side: 'sell', amount: '50' },
  412: { side: 'sell', amount: '100' },
  413: { side: 'sell', amount: '250' },
  414: { side: 'sell', amount: '500' },
  415: { side: 'sell', amount: '1000' },
  416: { side: 'sell', amount: '2500' },
  417: { side: 'sell', amount: '5000' },
  418: { side: 'sell', amount: '10000' },
  419: { side: 'sell', amount: '25000' },
  420: { side: 'sell', amount: '50000' },
};

export function isConversionPack(itemTypeId: number): boolean {
  return Object.hasOwn(CONVERSION_PACKS, itemTypeId);
}

// ---------------------------------------------------------------------------
// Earned G$
// ---------------------------------------------------------------------------

// From the G$ release on there are no separate points: every point a player
// earns while an 'earnings' tournament is active (tournaments.payout_mode) is
// worth this many G$, and the leaderboard ranks by it. A player claims the
// unclaimed amount once it reaches EARNINGS_MIN_CLAIM_GD. The game result
// screens show a score as that many G$, so they assume 1 point = 1 G$.
export const GD_PER_POINT = 1n;
export const EARNINGS_MIN_CLAIM_GD = '500';

// ---------------------------------------------------------------------------
// Tournament payouts ('ranking' tournaments, the model before earned G$)
// ---------------------------------------------------------------------------

// Token used for tournament reward payouts. Matches keys in PAYMENT_TOKENS.
//   GD_TOKEN_ID (4) — current
//   1 (USDT)        — the World Cup setup
// Payouts already created keep the token they were signed with.
export const TOURNAMENT_PAYOUT_TOKEN_ID: PaymentTokenId = GD_TOKEN_ID;

// Minimum reward pool (revenue + inherited_revenue), in USD, required to
// trigger a payout. Revenue is stored in USD (see revenueUsdForPayment);
// the pool is converted to the payout token when paid out (G$: × GD_PER_USD_BUY).
// If the pool is below this, the tournament's revenue rolls over to the next
// tournament's inherited_revenue.
export const MIN_PAYOUT_THRESHOLD_USD = '2';

// ---------------------------------------------------------------------------
// Public stats (GET /stats)
// ---------------------------------------------------------------------------

// G$ integration start day (UTC). All dashboard stats are counted from here.
export const STATS_START_DATE = '2026-12-08';
