import type postgres from 'postgres';
import { parseUnits, toHex } from 'viem';
import {
  EARNINGS_MIN_CLAIM_GD,
  GD_PER_POINT,
  GD_TOKEN_ID,
  PAYMENT_TOKENS,
  PREDICTION_SUBMIT_POINTS,
} from '../constants.ts';
import { getCupmasterSeed } from '../utils/celo-rpc-reader.ts';
import { getSigner, randomActionId, signClaim } from '../utils/signer.ts';
import { sql, withTransaction } from './index.ts';
import type { PendingPayoutRow } from './payouts.ts';

// Earned G$: from the G$ release on, points are G$ (GD_PER_POINT). While an
// 'earnings' tournament is active, a player earns:
//   - the submit points of every prediction made in it (PREDICTION_SUBMIT_POINTS)
//   - every game result (mini game score, prediction result) recorded since it
//     started, so a prediction made before the switch still earns its result.
// A player claims the unclaimed amount (earned minus the 'earnings' payouts
// already created) as one signed G$ payout once it reaches EARNINGS_MIN_CLAIM_GD.

type Sql = postgres.Sql | postgres.ReservedSql | postgres.TransactionSql;

const GD = PAYMENT_TOKENS[GD_TOKEN_ID];
const POINT_WEI = parseUnits('1', GD.decimals) * GD_PER_POINT;
const MIN_CLAIM_WEI = parseUnits(EARNINGS_MIN_CLAIM_GD, GD.decimals);

export interface EarningsTournament {
  tournament_id: string;
  tournament_start_date: Date;
}

export interface EarnedLeaderboardEntry {
  user_id: string;
  name: string;
  address: string;
  flag: string;
  /** Earned G$ (whole G$). */
  earned: number;
  rank: number;
}

export interface UserEarnings {
  /** Total earned in the current earnings tournament, G$ wei. */
  earned: string;
  /** Earnings payouts claimed on-chain, G$ wei. */
  claimed: string;
  /** Earnings payouts signed but not yet claimed on-chain, G$ wei. */
  pending: string;
  /** Earned but not yet turned into a payout, G$ wei. */
  available: string;
  /** Smallest amount that can be claimed, G$ wei. */
  min_claim: string;
}

/** The active 'earnings' tournament, or null before the switch. */
export async function getEarningsTournament(db: Sql = sql): Promise<EarningsTournament | null> {
  const rows = await db<EarningsTournament[]>`
    SELECT tournament_id, tournament_start_date
    FROM   tournaments
    WHERE  payout_mode = 'earnings'
      AND  tournament_start_date <= now() AND tournament_end_date >= now()
    ORDER BY tournament_start_date DESC
    LIMIT 1
  `;
  return rows[0] ?? null;
}

// One row per point source (user_id, points); see the header comment. The
// result rows are found through the k-ordered primary key.
function pointRows(db: Sql, t: EarningsTournament, userId: string | null) {
  const forUser = userId === null ? db`` : db`AND gp.user_id = ${userId}`;
  return db`
    SELECT gp.user_id,
           CASE gp.game_type
             WHEN 201 THEN ${PREDICTION_SUBMIT_POINTS[201]}::int
             WHEN 202 THEN ${PREDICTION_SUBMIT_POINTS[202]}::int
             WHEN 203 THEN ${PREDICTION_SUBMIT_POINTS[203]}::int
           END AS points
    FROM   game_plays gp
    WHERE  gp.tournament_id = ${t.tournament_id}
      AND  gp.game_type IN (201, 202, 203)
      ${forUser}
    UNION ALL
    SELECT gp.user_id, gpr.score AS points
    FROM   game_play_results gpr
    JOIN   game_plays gp ON gp.game_play_id = gpr.game_play_id
    WHERE  gpr.game_play_result_id >= generate_id_at_det(${t.tournament_start_date}::timestamptz)
      ${forUser}
  `;
}

/** Everyone with earned G$ in the active earnings tournament, ranked. */
export async function fetchEarnedLeaderboard(): Promise<EarnedLeaderboardEntry[]> {
  const t = await getEarningsTournament();
  if (!t) return [];
  return sql<EarnedLeaderboardEntry[]>`
    SELECT u.user_id, u.name, u.address, u.flag,
           (p.points * ${GD_PER_POINT.toString()}::bigint)::bigint::int AS earned,
           RANK() OVER (ORDER BY p.points DESC)::int AS rank
    FROM (
      SELECT user_id, SUM(points)::bigint AS points
      FROM   (${pointRows(sql, t, null)}) pr
      GROUP BY user_id
    ) p
    JOIN users_with_data u ON u.user_id = p.user_id
    WHERE p.points > 0
      AND NOT u.is_banned
    ORDER BY rank, u.user_id
  `;
}

async function earnedWei(db: Sql, t: EarningsTournament, userId: string): Promise<bigint> {
  const rows = await db<{ points: string }[]>`
    SELECT COALESCE(SUM(points), 0)::text AS points FROM (${pointRows(db, t, userId)}) pr
  `;
  return BigInt(rows[0]?.points ?? '0') * POINT_WEI;
}

interface EarningsPayoutSums {
  claimed: bigint;
  pending: bigint;
}

async function earningsPayoutSums(
  db: Sql,
  t: EarningsTournament,
  userId: string
): Promise<EarningsPayoutSums> {
  const rows = await db<{ claimed: string; pending: string }[]>`
    SELECT COALESCE(SUM(p.amount) FILTER (WHERE c.payout_id IS NOT NULL), 0)::text AS claimed,
           COALESCE(SUM(p.amount) FILTER (WHERE c.payout_id IS NULL), 0)::text     AS pending
    FROM   user_payouts p
    LEFT JOIN user_claims c ON c.payout_id = p.payout_id
    WHERE  p.user_id = ${userId}
      AND  p.payout_type = 'earnings'
      AND  p.tournament_id = ${t.tournament_id}
  `;
  return { claimed: BigInt(rows[0]?.claimed ?? '0'), pending: BigInt(rows[0]?.pending ?? '0') };
}

/** The user's earned G$ split into claimed / pending / available. */
export async function getUserEarnings(userId: string): Promise<UserEarnings> {
  const t = await getEarningsTournament();
  if (!t) {
    return {
      earned: '0',
      claimed: '0',
      pending: '0',
      available: '0',
      min_claim: MIN_CLAIM_WEI.toString(),
    };
  }
  const [earned, sums] = await Promise.all([
    earnedWei(sql, t, userId),
    earningsPayoutSums(sql, t, userId),
  ]);
  const available = earned - sums.claimed - sums.pending;
  return {
    earned: earned.toString(),
    claimed: sums.claimed.toString(),
    pending: sums.pending.toString(),
    available: (available > 0n ? available : 0n).toString(),
    min_claim: MIN_CLAIM_WEI.toString(),
  };
}

export type ClaimEarningsOutcome =
  | { ok: true; payout: PendingPayoutRow }
  | { ok: false; error: 'no_earnings_tournament' }
  | { ok: false; error: 'below_minimum'; available: string; min_claim: string };

/**
 * Turns the user's available earned G$ into one signed 'earnings' payout the
 * user then claims on-chain (POST /user_claims/submit records the claim). If an
 * earlier earnings payout is still unclaimed, that one is returned instead, so
 * a user never holds two at once. Serialized per user with an advisory lock.
 */
export async function claimEarnings(
  userId: string,
  address: string
): Promise<ClaimEarningsOutcome> {
  // RPC read outside the transaction (SEED is cached after the first call).
  const seed = await getCupmasterSeed();

  return withTransaction(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(${userId}::bigint)`;

    const t = await getEarningsTournament(tx);
    if (!t) return { ok: false, error: 'no_earnings_tournament' } as const;

    const open = await tx<PendingPayoutRow[]>`
      SELECT p.payout_id, p.payout_type, p.action_id, p.amount::text AS amount, p.payment_token, p.signature
      FROM   user_payouts p
      WHERE  p.user_id = ${userId}
        AND  p.payout_type = 'earnings'
        AND  NOT EXISTS (SELECT 1 FROM user_claims c WHERE c.payout_id = p.payout_id)
      ORDER BY p.payout_id
      LIMIT 1
    `;
    if (open[0]) return { ok: true, payout: open[0] } as const;

    const [earned, sums] = await Promise.all([
      earnedWei(tx, t, userId),
      earningsPayoutSums(tx, t, userId),
    ]);
    const available = earned - sums.claimed - sums.pending;
    if (available < MIN_CLAIM_WEI) {
      return {
        ok: false,
        error: 'below_minimum',
        available: (available > 0n ? available : 0n).toString(),
        min_claim: MIN_CLAIM_WEI.toString(),
      } as const;
    }

    const actionIdBigInt = randomActionId();
    const actionId = toHex(actionIdBigInt);
    const signature = await signClaim(
      getSigner(),
      seed,
      actionIdBigInt,
      address,
      GD.address,
      available
    );
    const rows = await tx<PendingPayoutRow[]>`
      INSERT INTO user_payouts (user_id, payout_type, action_id, amount, payment_token, signature, tournament_id)
      VALUES (${userId}, 'earnings', ${actionId}, ${available.toString()}, ${GD_TOKEN_ID}, ${signature}, ${t.tournament_id})
      RETURNING payout_id, payout_type, action_id, amount::text AS amount, payment_token, signature
    `;
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    return { ok: true, payout: rows[0]! } as const;
  });
}
