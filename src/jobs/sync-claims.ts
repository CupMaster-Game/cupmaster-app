import { toHex } from 'viem';
import { findPayoutByActionId, processClaim } from '../db/payouts.ts';
import { findUserIdByAddress } from '../db/users.ts';
import { type ClaimedLog, getClaimedLogs } from '../utils/celo-rpc-reader.ts';
import { getBlockTime, runBlockScan } from './block-scanner.ts';

// Run cadence — index.ts schedules this with maintainAsyncJob.
export const SYNC_CLAIMS_INTERVAL_MS = 60 * 1000;

const PROGRESS_FILE = './data/sync-claims-next-block.txt';
// Without saved progress, start about a day behind the head (Celo makes a
// block a second). Older missed claims are not backfilled.
const LOOKBACK_BLOCKS = 86_400n;

/**
 * Backfills claims that the live /user_claims/submit flow missed: the payout
 * was claimed on-chain but the frontend never submitted the tx hash, so it
 * would stay under "Ready to claim". Mirrors the endpoint's validation, minus
 * the checks that only make sense for an authenticated request (the on-chain
 * player is the source of truth here).
 */
export async function runSyncClaimsJob(): Promise<void> {
  await runBlockScan<ClaimedLog>({
    label: 'claims',
    progressFile: PROGRESS_FILE,
    defaultStart: { lookbackFromHead: LOOKBACK_BLOCKS },
    getLogs: getClaimedLogs,
    processLog: processClaimedLog,
  });
}

async function processClaimedLog(
  log: ClaimedLog,
  blockTimeCache: Map<bigint, Date>
): Promise<void> {
  const player = log.args.player.toLowerCase();
  const actionIdHex = toHex(log.args.actionId);

  const payout = await findPayoutByActionId(actionIdHex);
  if (!payout) {
    console.warn(`sync-claims: tx ${log.transactionHash}: no payout for action ${actionIdHex}`);
    return;
  }
  if (payout.claim_transaction_id !== null) return; // already recorded under another tx

  const userId = await findUserIdByAddress(player);
  if (userId === null || payout.user_id !== userId) {
    console.warn(
      `sync-claims: tx ${log.transactionHash}: payout ${payout.payout_id} does not belong to ` +
        `player ${player}`
    );
    return;
  }

  const txTime = await getBlockTime(log.blockNumber, blockTimeCache);
  const eventParams = {
    actionId: actionIdHex,
    player,
    paymentToken: log.args.paymentToken,
    amount: log.args.amount.toString(),
  };

  try {
    await processClaim(userId, payout.payout_id, log.transactionHash, txTime, eventParams);
  } catch (err) {
    // The endpoint recorded it between our lookup and the insert.
    if (err instanceof Error && err.message === 'Payout already claimed') return;
    throw err;
  }
  console.log(`sync-claims: recovered claim ${log.transactionHash} (payout ${payout.payout_id})`);
}
