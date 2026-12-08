import fs from 'node:fs/promises';
import path from 'node:path';
import { findExistingTxHashes } from '../db/purchases.ts';
import { getBlock, getBlockNumber } from '../utils/celo-rpc-reader.ts';

// Most blocks to scan in a single tick, so one getLogs stays small and fast
// while catching up after downtime.
const MAX_BLOCKS_PER_TICK = 2000n;

// How far behind the chain head we stay, to avoid re-orged blocks.
const CONFIRMATIONS = 5n;

interface ScannedLog {
  transactionHash: string;
  blockNumber: bigint;
}

export interface BlockScanOptions<TLog extends ScannedLog> {
  /** Event name, used only for log lines (e.g. 'ItemBought'). */
  label: string;
  /** File holding the next block to scan, relative to the cwd. */
  progressFile: string;
  /**
   * Where to start when there is no progress file yet: a block number, or
   * `{ lookbackFromHead }` to start that many blocks behind the chain head
   * (for events that matter only from now on).
   */
  defaultStart: bigint | { lookbackFromHead: bigint };
  getLogs: (fromBlock: bigint, toBlock: bigint) => Promise<TLog[]>;
  /** Handles one log whose transaction is not yet in user_transactions. */
  processLog: (log: TLog, blockTimeCache: Map<bigint, Date>) => Promise<void>;
}

async function readNextBlock(progressFile: string): Promise<bigint | null> {
  try {
    const raw = (await fs.readFile(progressFile, 'utf8')).trim();
    if (raw) return BigInt(raw);
  } catch {
    /* file missing or unreadable — the caller falls back to defaultStart */
  }
  return null;
}

async function writeNextBlock(progressFile: string, block: bigint): Promise<void> {
  await fs.mkdir(path.dirname(progressFile), { recursive: true });
  await fs.writeFile(progressFile, block.toString());
}

/**
 * Shared driver for the on-chain backfill jobs. Fetches the configured event
 * from the next unscanned block range (capped at MAX_BLOCKS_PER_TICK), finds
 * which transaction hashes are not yet in user_transactions with a single
 * query, and hands each missing one to `processLog`. Persists the next block
 * so the following tick resumes where this one stopped.
 *
 * `processLog` logs and returns for logs it cannot use (unknown buyer, no
 * matching request…). Anything it throws (e.g. an RPC failure) aborts the tick
 * before progress is saved, so the same range is retried on the next tick.
 */
export async function runBlockScan<TLog extends ScannedLog>(
  options: BlockScanOptions<TLog>
): Promise<void> {
  const { label, progressFile, defaultStart, getLogs, processLog } = options;

  const latestBlock = (await getBlockNumber()) - CONFIRMATIONS;
  const fromBlock =
    (await readNextBlock(progressFile)) ??
    (typeof defaultStart === 'bigint' ? defaultStart : latestBlock - defaultStart.lookbackFromHead);
  if (fromBlock > latestBlock) return; // nothing new on-chain yet

  const maxToBlock = fromBlock + MAX_BLOCKS_PER_TICK - 1n;
  const toBlock = latestBlock < maxToBlock ? latestBlock : maxToBlock;

  console.log(`sync ${label}: scanning blocks [${fromBlock.toString()}, ${toBlock.toString()}]`);
  const logs = await getLogs(fromBlock, toBlock);

  if (logs.length > 0) {
    const processed = await findExistingTxHashes([...new Set(logs.map((l) => l.transactionHash))]);
    // Cache block timestamps so several events in one block hit the RPC once.
    const blockTimeCache = new Map<bigint, Date>();

    for (const log of logs) {
      if (processed.has(log.transactionHash)) continue;
      await processLog(log, blockTimeCache);
      // Guard against duplicate logs of one transaction within the batch.
      processed.add(log.transactionHash);
    }
  }

  await writeNextBlock(progressFile, toBlock + 1n);
}

/** Block timestamp as a Date, memoized per scan tick. */
export async function getBlockTime(
  blockNumber: bigint,
  blockTimeCache: Map<bigint, Date>
): Promise<Date> {
  const cached = blockTimeCache.get(blockNumber);
  if (cached) return cached;

  const block = await getBlock(blockNumber);
  const txTime = new Date(Number(block.timestamp) * 1000);
  blockTimeCache.set(blockNumber, txTime);
  return txTime;
}
