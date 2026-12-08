import {
  CONVERSION_PACKS,
  CUPMASTER_GAME_ADDRESS,
  GD_PER_USD_BUY,
  GD_PER_USD_SELL,
  GD_TOKEN_ID,
  PAYMENT_TOKENS,
  STABLE_TOKEN_IDS,
  type DepositType,
  type PaymentTokenId,
  type StableTokenId,
} from '@backend/constants';
import { formatUnits, parseUnits } from 'viem';

// G$ (GoodDollar) helpers shared by the Get G$ page, the convert / buy hooks
// and the reward lists. The conversion math mirrors quoteConversion() in the
// backend's utils/pricing.ts; the backend's quote is the one that is paid.

export const GAME_ADDRESS = CUPMASTER_GAME_ADDRESS as `0x${string}`;
export const GD = PAYMENT_TOKENS[GD_TOKEN_ID];
export const GD_ADDRESS = GD.address as `0x${string}`;

export type TokenInfo = (typeof PAYMENT_TOKENS)[PaymentTokenId];

export function tokenInfo(id: number): TokenInfo | undefined {
  return (PAYMENT_TOKENS as Record<number, TokenInfo | undefined>)[id];
}

export function tokenAddress(id: PaymentTokenId): `0x${string}` {
  return PAYMENT_TOKENS[id].address as `0x${string}`;
}

// MiniPay pays network fees in stablecoin, so keep a little stablecoin aside.
export const FEE_BUFFER_USD = '0.01';

// Approved once so later conversions and purchases skip the approve step.
export const APPROVAL_AMOUNTS: Record<PaymentTokenId, string> = {
  1: '100',
  2: '100',
  3: '100',
  4: '1000000',
};

// Normalises a token amount to 18 decimals so balances can be compared.
export function to18(amount: bigint, decimals: number): bigint {
  if (decimals === 18) return amount;
  if (decimals < 18) return amount * 10n ** BigInt(18 - decimals);
  return amount / 10n ** BigInt(decimals - 18);
}

// "12,345.5" for a token amount (smallest unit); "…" while unknown.
export function formatToken(
  amount: bigint | string | null | undefined,
  decimals: number,
  maxDecimals = 2
): string {
  if (amount === null || amount === undefined) return '…';
  const n = Number(formatUnits(BigInt(amount), decimals));
  return n.toLocaleString('en-US', { maximumFractionDigits: maxDecimals });
}

// "12,346" for a G$ amount in wei.
export function formatGd(wei: bigint | string | null | undefined, maxDecimals = 0): string {
  return formatToken(wei, GD.decimals, maxDecimals);
}

// "1,234 G$" / "0.42 USDT" for any payout row ({ amount, payment_token }).
export function formatPayoutAmount(payout: { amount: string; payment_token: number }): string {
  const token = tokenInfo(payout.payment_token);
  if (!token) return `${payout.amount} ?`;
  const decimals = payout.payment_token === GD_TOKEN_ID ? 2 : 4;
  return `${formatToken(payout.amount, token.decimals, decimals)} ${token.symbol}`;
}

// ---------------------------------------------------------------------------
// Conversions
// ---------------------------------------------------------------------------

// 'buy' = stablecoin → G$, 'sell' = G$ → stablecoin
export type Direction = 'buy' | 'sell';

export interface Pack {
  itemId: number;
  // Price of the pack: USD (stablecoin) for 'buy', G$ for 'sell'.
  amount: string;
}

// Conversion packs (fixed-price contract items) per direction, cheapest first.
export const PACKS: Record<Direction, readonly Pack[]> = {
  buy: packsFor('buy'),
  sell: packsFor('sell'),
};

function packsFor(side: Direction): Pack[] {
  return Object.entries(CONVERSION_PACKS)
    .filter(([, p]) => p.side === side)
    .map(([id, p]) => ({ itemId: Number(id), amount: p.amount }))
    .sort((a, b) => a.itemId - b.itemId);
}

// Pack selected by default for each direction: $0.10 and 10,000 G$.
export const DEFAULT_PACK: Record<Direction, number> = { buy: 404, sell: 418 };

export function depositTypeFor(direction: Direction, stableId: StableTokenId): DepositType {
  const sym = PAYMENT_TOKENS[stableId].symbol.toLowerCase();
  return (direction === 'buy' ? `${sym}_to_gd` : `gd_to_${sym}`) as DepositType;
}

export interface Quote {
  // Amount received, in the smallest unit of the "to" token.
  payout: bigint;
  // USD value of the conversion.
  usd: number;
}

// Quotes `amount` (human-readable, in the "from" token) at the fixed rates.
export function quoteConversion(
  direction: Direction,
  stableId: StableTokenId,
  amount: string
): Quote | null {
  const stable = PAYMENT_TOKENS[stableId];
  let fromWei: bigint;
  try {
    fromWei = parseUnits(amount, direction === 'buy' ? stable.decimals : GD.decimals);
  } catch {
    return null;
  }
  const scale = 10n ** BigInt(GD.decimals - stable.decimals);
  if (direction === 'buy') {
    return {
      payout: fromWei * scale * GD_PER_USD_BUY,
      usd: Number(formatUnits(fromWei, stable.decimals)),
    };
  }
  const payout = fromWei / (scale * GD_PER_USD_SELL);
  return { payout, usd: Number(formatUnits(payout, stable.decimals)) };
}

// True when some stablecoin balance covers the network fee buffer.
export function hasFeeBalance(balances: Partial<Record<PaymentTokenId, bigint>>): boolean {
  const minFee = parseUnits(FEE_BUFFER_USD, 18);
  return STABLE_TOKEN_IDS.some((id) => {
    const b = balances[id];
    return b !== undefined && to18(b, PAYMENT_TOKENS[id].decimals) >= minFee;
  });
}
