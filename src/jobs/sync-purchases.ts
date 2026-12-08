import { GAME_TYPE_IDS, isConversionPack } from '../constants.ts';
import { DepositAlreadyConfirmedError, findDepositForPayment } from '../db/deposits.ts';
import { processPurchase } from '../db/purchases.ts';
import { findUserIdByAddress } from '../db/users.ts';
import { confirmDepositEvent, DepositMismatchError, tokenIdByAddress } from '../deposits.ts';
import { getItemBoughtLogs, type ItemBoughtLog } from '../utils/celo-rpc-reader.ts';
import { revenueUsdForPayment } from '../utils/pricing.ts';
import { getBlockTime, runBlockScan } from './block-scanner.ts';

// Run cadence — index.ts schedules this with maintainAsyncJob.
export const SYNC_PURCHASES_INTERVAL_MS = 30 * 1000;

// File holding the next block to scan from. If it doesn't exist we start from
// START_BLOCK (the block around which the contract started being used).
const PROGRESS_FILE = './data/sync-purchases-last-block.txt';
const START_BLOCK = 67814440n;

const VALID_ITEM_TYPES = new Set<number>(GAME_TYPE_IDS);

/**
 * Recovers purchases whose ItemBought transaction never made it into
 * user_transactions (e.g. the frontend's /purchase/submit call failed),
 * processing each one the way /purchase/submit does. Conversion packs
 * (CONVERSION_PACKS) are not purchases: they pay a conversion request, so they
 * are confirmed the way /convert/submit does (no revenue).
 */
export async function runSyncPurchasesJob(): Promise<void> {
  await runBlockScan<ItemBoughtLog>({
    label: 'purchases',
    progressFile: PROGRESS_FILE,
    defaultStart: START_BLOCK,
    getLogs: getItemBoughtLogs,
    processLog: processItemBoughtLog,
  });
}

async function processItemBoughtLog(
  log: ItemBoughtLog,
  blockTimeCache: Map<bigint, Date>
): Promise<void> {
  const txHash = log.transactionHash;
  const itemTypeId = Number(log.args.itemTypeId);
  const buyer = log.args.buyer.toLowerCase();

  if (isConversionPack(itemTypeId)) {
    await processConversionPackLog(log, blockTimeCache);
    return;
  }

  console.log(`sync-purchases: buyer ${buyer} tx ${txHash} (item ${String(itemTypeId)})`);

  if (!VALID_ITEM_TYPES.has(itemTypeId)) {
    console.warn(`sync-purchases: skipping ${txHash} — invalid item type ${String(itemTypeId)}`);
    return;
  }

  const userId = await findUserIdByAddress(buyer);
  if (!userId) {
    console.warn(`sync-purchases: skipping ${txHash} — no user for buyer ${buyer}`);
    return;
  }

  const txTime = await getBlockTime(log.blockNumber, blockTimeCache);
  const eventParams = {
    itemTypeId,
    buyer,
    paymentToken: log.args.paymentToken,
    price: log.args.price.toString(),
  };
  const revenue = revenueUsdForPayment(log.args.paymentToken, log.args.price, itemTypeId);

  const result = await processPurchase(userId, txHash, txTime, revenue, itemTypeId, eventParams);
  console.log(
    `sync-purchases: recovered purchase ${txHash} (item ${String(itemTypeId)}) -> tx ${result.transaction_id}`
  );
}

/**
 * A conversion pack bought without the app submitting it to /convert/submit:
 * match it to the buyer's newest open request with the same token and amount
 * and confirm it. Unmatched packs are logged; the tokens stay in the contract.
 */
async function processConversionPackLog(
  log: ItemBoughtLog,
  blockTimeCache: Map<bigint, Date>
): Promise<void> {
  const buyer = log.args.buyer.toLowerCase();
  const describe = () =>
    `pack ${String(log.args.itemTypeId)} (price ${log.args.price.toString()} of ` +
    `${log.args.paymentToken}) from ${buyer} (tx ${log.transactionHash})`;

  const tokenId = tokenIdByAddress(log.args.paymentToken);
  const userId = await findUserIdByAddress(buyer);
  if (tokenId === null || userId === null) {
    console.warn(`sync-purchases: unmatched conversion ${describe()}: unknown token or player`);
    return;
  }

  const txTime = await getBlockTime(log.blockNumber, blockTimeCache);
  const deposit = await findDepositForPayment({
    userId,
    paymentToken: tokenId,
    amount: log.args.price,
    txTime,
  });
  if (!deposit) {
    console.warn(
      `sync-purchases: unmatched conversion ${describe()}: no open request with this token and amount`
    );
    return;
  }

  try {
    const { payout_id } = await confirmDepositEvent({
      deposit,
      player: buyer,
      paymentToken: log.args.paymentToken,
      amount: log.args.price,
      txHash: log.transactionHash,
      txTime,
      source: 'pack',
      packItemTypeId: Number(log.args.itemTypeId),
    });
    console.log(
      `sync-purchases: recovered conversion ${log.transactionHash} (deposit ${deposit.deposit_id}, ` +
        `payout ${payout_id ?? 'none'}) for ${buyer}`
    );
  } catch (err) {
    if (err instanceof DepositAlreadyConfirmedError) return;
    if (err instanceof DepositMismatchError) {
      console.warn(`sync-purchases: unmatched conversion ${describe()}: ${err.message}`);
      return;
    }
    throw err;
  }
}
