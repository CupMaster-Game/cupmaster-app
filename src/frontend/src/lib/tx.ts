import {
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
  UserRejectedRequestError,
  type PublicClient,
  type TransactionReceipt,
} from 'viem';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Polls for a receipt, treating "not found yet" as transient: RPC nodes can lag
// a block or two behind the wallet that sent the transaction.
export async function waitForReceiptResilient(
  client: PublicClient,
  hash: `0x${string}`,
  { timeoutMs = 60_000, pollMs = 1_500 }: { timeoutMs?: number; pollMs?: number } = {}
): Promise<TransactionReceipt> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await client.getTransactionReceipt({ hash });
    } catch (err) {
      const transient =
        err instanceof TransactionReceiptNotFoundError || err instanceof TransactionNotFoundError;
      if (!transient || Date.now() >= deadline) throw err;
      await sleep(pollMs);
    }
  }
}

// Waits for a receipt and throws if the transaction reverted.
export async function waitForSuccess(
  client: PublicClient,
  hash: `0x${string}`,
  what: string
): Promise<TransactionReceipt> {
  const receipt = await waitForReceiptResilient(client, hash);
  if (receipt.status === 'reverted') throw new Error(`${what} transaction reverted`);
  return receipt;
}

// True when the user dismissed the request in their wallet.
export function isUserRejection(err: unknown): boolean {
  const e = err as { code?: number; message?: string; cause?: unknown } | null;
  const lowered = e?.message?.toLowerCase() ?? '';
  return (
    err instanceof UserRejectedRequestError ||
    e?.cause instanceof UserRejectedRequestError ||
    e?.code === 4001 ||
    lowered.includes('rejected') ||
    lowered.includes('denied by user')
  );
}
