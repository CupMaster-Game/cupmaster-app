import { toHex } from 'viem';
import { DepositAlreadyConfirmedError, findDepositByActionId } from '../db/deposits.ts';
import { findUserIdByAddress } from '../db/users.ts';
import { confirmDepositEvent, DepositMismatchError } from '../deposits.ts';
import { type DepositedLog, getDepositedLogs } from '../utils/celo-rpc-reader.ts';
import { getBlockTime, runBlockScan } from './block-scanner.ts';

// Run cadence — index.ts schedules this with maintainAsyncJob.
export const SYNC_DEPOSITS_INTERVAL_MS = 60 * 1000;

const PROGRESS_FILE = './data/sync-deposits-next-block.txt';
// Deposits only exist since the G$ release, so without saved progress we start
// about a day behind the head (Celo makes a block a second).
const LOOKBACK_BLOCKS = 86_400n;

/**
 * Backfills deposit() calls the live /convert/submit flow missed (the user
 * deposited on-chain but the tx hash never reached the backend). The app pays
 * conversions with conversion packs (see sync-purchases.ts) because MiniPay
 * blocks deposit(), but other wallets can still use the signed deposit params
 * that /convert/request returns.
 */
export async function runSyncDepositsJob(): Promise<void> {
  await runBlockScan<DepositedLog>({
    label: 'deposits',
    progressFile: PROGRESS_FILE,
    defaultStart: { lookbackFromHead: LOOKBACK_BLOCKS },
    getLogs: getDepositedLogs,
    processLog: processDepositedLog,
  });
}

async function processDepositedLog(
  log: DepositedLog,
  blockTimeCache: Map<bigint, Date>
): Promise<void> {
  const player = log.args.player.toLowerCase();
  const actionIdHex = toHex(log.args.actionId);

  const deposit = await findDepositByActionId(actionIdHex);
  if (!deposit) {
    console.warn(`sync-deposits: tx ${log.transactionHash}: no request for action ${actionIdHex}`);
    return;
  }
  if (deposit.confirmation_id !== null) return; // already confirmed

  const userId = await findUserIdByAddress(player);
  if (userId === null || userId !== deposit.user_id) {
    console.warn(
      `sync-deposits: tx ${log.transactionHash}: request ${deposit.deposit_id} does not belong ` +
        `to player ${player}`
    );
    return;
  }

  try {
    const { payout_id } = await confirmDepositEvent({
      deposit,
      player,
      paymentToken: log.args.paymentToken,
      amount: log.args.amount,
      txHash: log.transactionHash,
      txTime: await getBlockTime(log.blockNumber, blockTimeCache),
      source: 'deposit',
    });
    console.log(
      `sync-deposits: recovered deposit ${log.transactionHash} (request ${deposit.deposit_id}, ` +
        `payout ${payout_id ?? 'none'})`
    );
  } catch (err) {
    if (err instanceof DepositAlreadyConfirmedError) return;
    if (err instanceof DepositMismatchError) {
      console.warn(`sync-deposits: tx ${log.transactionHash}: ${err.message}`);
      return;
    }
    throw err;
  }
}
