import { formatUnits, parseUnits, toHex } from 'viem';
import {
  MIN_PAYOUT_THRESHOLD_USD,
  PAYMENT_TOKENS,
  TOURNAMENT_PAYOUT_TOKEN_ID,
} from '../constants.ts';
import { withTransaction } from '../db/index.ts';
import {
  countPendingStartedMatchPredictions,
  fetchPreviousTournamentResult,
  fetchTopRankedPlayers,
  fetchTournamentRevenue,
  findOldestUnprocessedTournament,
  insertTournamentResult,
  insertTournamentTotalScores,
  insertUserPayouts,
  type PayoutInsert,
  type RankedPlayerRow,
} from '../db/tournaments.ts';
import { getPercentageByRank } from '../distribution-rates.ts';
import { getCupmasterSeed } from '../utils/celo-rpc-reader.ts';
import { usdToTokenWei } from '../utils/pricing.ts';
import { getSigner, randomActionId, signClaim, type Signer } from '../utils/signer.ts';
import { banSuspiciousUsers } from './ban-suspicious-users.ts';

// Run cadence — index.ts schedules this with maintainAsyncJob.
export const PROCESS_TOURNAMENT_INTERVAL_MS = 10 * 60 * 1000;

// Percentages have at most 3 decimal places (see distribution-rates.ts).
// Multiplying by 1000 converts them into integer "milli-percent" so we can do
// the per-rank multiplication in BigInt without losing precision.
const PERCENTAGE_SCALE = 1000n;

// Revenue and the reward pool are kept in USD (user_transactions.revenue is
// USD whatever token was paid). They are handled here in 18-decimal fixed point
// and converted to the payout token only when the payouts are built.
const USD_DECIMALS = 18;

const payoutToken = PAYMENT_TOKENS[TOURNAMENT_PAYOUT_TOKEN_ID];

/**
 * Picks the oldest unprocessed tournament and processes it:
 * writes total_scores, computes revenue + inherited
 * revenue (USD), and (if the total clears MIN_PAYOUT_THRESHOLD_USD) converts
 * it to the payout token (G$ at GD_PER_USD_BUY), signs and inserts
 * user_payouts for the top-25 ranked players. Always finalises by
 * inserting tournament_results, which marks the tournament processed.
 *
 * Concurrency: every step inside the transaction sits behind a
 * pg_advisory_xact_lock keyed on the tournament_id, so multiple backend
 * instances racing this job will serialize per-tournament. The transaction
 * also re-checks for a result row after taking the lock, so the second
 * instance returns immediately when the first commits.
 *
 * Returns the tournament_id that was processed, or null if there was nothing
 * to do this tick.
 */
export async function processTournamentTick(): Promise<string | null> {
  const tournament = await findOldestUnprocessedTournament();
  if (!tournament) return null;

  // Wait for every predicted match that has kicked off to have its result.
  const pending = await countPendingStartedMatchPredictions(tournament.tournament_id);
  if (pending > 0) {
    console.warn(
      `process-tournament: tournament ${tournament.tournament_id} ended but ${String(pending)} ` +
        `match prediction(s) await a result; payout waits`
    );
    return null;
  }

  // SEED is fetched once and cached. Doing it before opening the transaction
  // keeps the RPC call out of the transaction's lock window.
  const seed = await getCupmasterSeed();
  const signer = getSigner();

  await withTransaction(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(${tournament.tournament_id}::bigint)`;

    // Re-check after taking the lock: another instance may have processed
    // this tournament between our findOldestUnprocessedTournament() and the
    // lock acquisition.
    const already = await tx`
      SELECT 1 FROM tournament_results
      WHERE  tournament_id = ${tournament.tournament_id}
    `;
    if (already.length > 0) return;

    // Ban cheaters before computing the tournament's leaderboard so banned users are
    // excluded from tournament_total_scores and from any payout.
    await banSuspiciousUsers(tournament.tournament_id, tx);

    await insertTournamentTotalScores(tx, tournament.tournament_id);

    const topPlayers = await fetchTopRankedPlayers(tx, tournament.tournament_id);
    const tournamentRevenue = await fetchTournamentRevenue(tx, tournament.tournament_id);
    const prev = await fetchPreviousTournamentResult(tx, tournament.tournament_id);

    // Inherited revenue rolls over only if the previous tournamnet's payout was
    // skipped (used_for_payout = 0).
    const inheritedRevenueUsd =
      prev && parseUnits(prev.used_for_payout, USD_DECIMALS) === 0n
        ? parseUnits(prev.revenue, USD_DECIMALS) + parseUnits(prev.inherited_revenue, USD_DECIMALS)
        : 0n;

    const revenueUsd = parseUnits(tournamentRevenue, USD_DECIMALS);
    const totalRevenueUsd = revenueUsd + inheritedRevenueUsd;
    const thresholdUsd = parseUnits(MIN_PAYOUT_THRESHOLD_USD, USD_DECIMALS);

    // We pay out only if there's enough revenue AND there are players to pay.
    // No-players-but-revenue (rare edge case) rolls over to next tournament rather
    // than burning half the revenue.
    const willPayOut = totalRevenueUsd >= thresholdUsd && topPlayers.length > 0;
    const usedForPayoutUsd = willPayOut ? totalRevenueUsd : 0n;

    if (willPayOut) {
      const poolWei = usdToTokenWei(usedForPayoutUsd, USD_DECIMALS, TOURNAMENT_PAYOUT_TOKEN_ID);
      const payouts = buildPayouts(topPlayers, poolWei);
      const signedPayouts = await Promise.all(
        payouts.map(async (p) => ({
          ...p,
          signature: await signPayout(signer, seed, p.actionIdBigInt, p.address, p.amountWei),
        }))
      );

      const payoutInserts: PayoutInsert[] = signedPayouts.map((p) => ({
        user_id: p.user_id,
        action_id: p.action_id,
        amount: p.amountWei.toString(),
        payment_token: TOURNAMENT_PAYOUT_TOKEN_ID,
        signature: p.signature,
      }));

      await insertUserPayouts(tx, tournament.tournament_id, payoutInserts);
    }

    await insertTournamentResult(
      tx,
      tournament.tournament_id,
      tournamentRevenue,
      formatUnits(inheritedRevenueUsd, USD_DECIMALS),
      formatUnits(usedForPayoutUsd, USD_DECIMALS)
    );
  });

  return tournament.tournament_id;
}

/**
 * One job tick: drain every unprocessed tournament back-to-back. Catches the system
 * up after downtime without waiting 10 minutes per tournament. maintainAsyncJob
 * (see index.ts) handles the inter-run sleep.
 */
export async function runProcessTournamentJob(): Promise<void> {
  for (;;) {
    const processedId = await processTournamentTick();
    if (processedId === null) break;
    console.log(`processed tournament ${processedId}`);
  }
}

interface BuiltPayout {
  user_id: string;
  address: string;
  amountWei: bigint;
  actionIdBigInt: bigint;
  action_id: string;
}

// `poolWei` is the whole reward pool in the payout token's smallest unit.
function buildPayouts(players: RankedPlayerRow[], poolWei: bigint): BuiltPayout[] {
  const result: BuiltPayout[] = [];
  for (const player of players) {
    const percentage = getPercentageByRank(player.rank);
    if (percentage === 0) continue;

    const percentageScaled = BigInt(Math.round(percentage * Number(PERCENTAGE_SCALE)));
    // Total scale: 100 (percent) * PERCENTAGE_SCALE
    const amountWei = (poolWei * percentageScaled) / (100n * PERCENTAGE_SCALE);
    if (amountWei === 0n) continue;

    const actionIdBigInt = randomActionId();
    result.push({
      user_id: player.user_id,
      address: player.address,
      amountWei,
      actionIdBigInt,
      action_id: toHex(actionIdBigInt),
    });
  }
  return result;
}

// Signs the claim for a tournament reward in the payout token.
function signPayout(
  signer: Signer,
  seed: `0x${string}`,
  actionId: bigint,
  recipient: string,
  amountWei: bigint
): Promise<string> {
  return signClaim(signer, seed, actionId, recipient, payoutToken.address, amountWei);
}
