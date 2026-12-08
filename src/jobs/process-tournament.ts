import crypto from 'node:crypto';
import { encodePacked, formatUnits, keccak256, parseUnits, toBytes, toHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import config from '../config.ts';
import {
  MIN_PAYOUT_THRESHOLD_USDT,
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
import { decrypt } from '../utils/encryption.ts';
import { banSuspiciousUsers } from './ban-suspicious-users.ts';

// Run cadence — index.ts schedules this with maintainAsyncJob.
export const PROCESS_TOURNAMENT_INTERVAL_MS = 10 * 60 * 1000;

// keccak256("claim") — selector mixed into every claim signature payload.
// Hard-coded so we don't recompute it 50 times per run.
const CLAIM_SELECTOR = keccak256(toBytes('claim'));

// Percentages have at most 3 decimal places (see distribution-rates.ts).
// Multiplying by 1000 converts them into integer "milli-percent" so we can do
// the per-rank multiplication in BigInt without losing precision.
const PERCENTAGE_SCALE = 1000n;

const payoutToken = PAYMENT_TOKENS[TOURNAMENT_PAYOUT_TOKEN_ID];

export function getPrivateKey(): `0x${string}` {
  const pass = decrypt(config.ENCRYPTED_PASS, 'x7hks4ji');
  if (!pass) {
    throw new Error('PASS environment variable is not set');
  }
  const decrypted = decrypt(config.ENCRYPTED_SIGNER_PRIVATE_KEY, pass);
  if (!decrypted.startsWith('0x')) {
    return ('0x' + decrypted) as `0x${string}`;
  }
  return decrypted as `0x${string}`;
}

/**
 * Picks the oldest unprocessed tournament and processes it:
 * writes total_scores, computes revenue + inherited
 * revenue, and (if total revenue clears MIN_PAYOUT_THRESHOLD_USDT) signs and
 * inserts user_payouts for the top-50 ranked players. Always finalises by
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
  const signer = privateKeyToAccount(getPrivateKey());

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
    const inheritedRevenueWei =
      prev && parseUnits(prev.used_for_payout, payoutToken.decimals) === 0n
        ? parseUnits(prev.revenue, payoutToken.decimals) +
          parseUnits(prev.inherited_revenue, payoutToken.decimals)
        : 0n;

    const revenueWei = parseUnits(tournamentRevenue, payoutToken.decimals);
    const totalRevenueWei = revenueWei + inheritedRevenueWei;
    const thresholdWei = parseUnits(MIN_PAYOUT_THRESHOLD_USDT, payoutToken.decimals);

    // We pay out only if there's enough revenue AND there are players to pay.
    // No-players-but-revenue (rare edge case) rolls over to next tournament rather
    // than burning half the revenue.
    const willPayOut = totalRevenueWei >= thresholdWei && topPlayers.length > 0;
    const usedForPayoutWei = willPayOut ? totalRevenueWei : 0n;

    if (willPayOut) {
      const payouts = buildPayouts(topPlayers, usedForPayoutWei);
      const signedPayouts = await Promise.all(
        payouts.map(async (p) => ({
          ...p,
          signature: await signClaim(signer, seed, p.actionIdBigInt, p.address, p.amountWei),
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
      formatUnits(inheritedRevenueWei, payoutToken.decimals),
      formatUnits(usedForPayoutWei, payoutToken.decimals)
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

function buildPayouts(players: RankedPlayerRow[], usedForPayoutWei: bigint): BuiltPayout[] {
  const result: BuiltPayout[] = [];
  for (const player of players) {
    const percentage = getPercentageByRank(player.rank);
    if (percentage === 0) continue;

    const percentageScaled = BigInt(Math.round(percentage * Number(PERCENTAGE_SCALE)));
    // Total scale: 100 (percent) * PERCENTAGE_SCALE
    const amountWei = (usedForPayoutWei * percentageScaled) / (100n * PERCENTAGE_SCALE);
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

function randomActionId(): bigint {
  return BigInt('0x' + crypto.randomBytes(32).toString('hex'));
}

/**
 * Mirrors the on-chain hash: keccak256(abi.encodePacked(SEED, keccak256("claim"),
 * actionId, msg.sender, paymentToken, amount)) wrapped in the EIP-191
 * "\x19Ethereum Signed Message:\n32" prefix (MessageHashUtils.toEthSignedMessageHash).
 */
async function signClaim(
  signer: ReturnType<typeof privateKeyToAccount>,
  seed: `0x${string}`,
  actionId: bigint,
  recipient: string,
  amountWei: bigint
): Promise<string> {
  const innerHash = keccak256(
    encodePacked(
      ['bytes32', 'bytes32', 'uint256', 'address', 'address', 'uint256'],
      [
        seed,
        CLAIM_SELECTOR,
        actionId,
        recipient as `0x${string}`,
        payoutToken.address as `0x${string}`,
        amountWei,
      ]
    )
  );
  return signer.signMessage({ message: { raw: innerHash } });
}
