import { executeClaim } from '@/hooks/useClaim';
import { getAuthedApi, type ApiClient } from '@/lib/api';
import { ATTRIBUTION_SUFFIX } from '@/lib/attribution';
import {
  APPROVAL_AMOUNTS,
  FEE_BUFFER_USD,
  GAME_ADDRESS,
  hasFeeBalance,
  tokenAddress,
} from '@/lib/gd';
import { isUserRejection, waitForSuccess } from '@/lib/tx';
import type { PendingClaim } from '@/types';
import cupmasterGameAbi from '@backend/abis/cupmaster-game.abi';
import erc20Abi from '@backend/abis/erc20.abi';
import {
  DEPOSIT_TYPES,
  GD_TOKEN_ID,
  PAYMENT_TOKENS,
  STABLE_TOKEN_IDS,
  type DepositType,
  type PaymentTokenId,
} from '@backend/constants';
import { useCallback, useState } from 'react';
import { parseUnits } from 'viem';
import { useAccount, usePublicClient, useWriteContract } from 'wagmi';

/**
 * Stablecoin ⇄ G$ conversion: two on-chain transactions.
 *   Step 1 (deposit): the backend creates a deposit request, then the user
 *                     buys the matching conversion pack with the "from" token
 *                     (MiniPay blocks deposit() but allows buy()).
 *   Step 2 (claim):   the backend verifies the purchase and signs a claim for
 *                     the "to" token, which the user claims.
 */
export type ConvertStep =
  | 'idle'
  // step 1
  | 'requesting'
  | 'approving'
  | 'depositing'
  | 'confirming_deposit'
  | 'processing'
  // step 2
  | 'claim_ready'
  | 'claiming'
  | 'confirming_claim'
  | 'done';

export const DEPOSIT_STEPS: readonly ConvertStep[] = [
  'requesting',
  'approving',
  'depositing',
  'confirming_deposit',
  'processing',
];
export const CLAIM_STEPS: readonly ConvertStep[] = ['claiming', 'confirming_claim'];

// Treat a deposit request as expired this long before its expires_at, so the
// pack is never bought for a request that is about to run out.
const QUOTE_SAFETY_MS = 30_000;

interface DepositQuote {
  action_id: string;
  amount: string;
  quoted_payout_amount: string;
  expires_at: string;
}

class ConvertError extends Error {
  userMessage: string;
  constructor(message: string, userMessage: string) {
    super(message);
    this.userMessage = userMessage;
  }
}

// The deposit went through on-chain but /convert/submit kept failing.
class SubmitError extends Error {}

export function useConvert() {
  const { address } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const [step, setStep] = useState<ConvertStep>('idle');
  const [error, setError] = useState<string | null>(null);
  const [payout, setPayout] = useState<PendingClaim | null>(null);
  // True once the deposit tx is confirmed on-chain (even if the submit fails).
  const [depositSent, setDepositSent] = useState(false);

  const fail = useCallback((err: unknown, fallback: string) => {
    if (isUserRejection(err)) {
      setError('You rejected the transaction in your wallet.');
    } else {
      console.error(fallback, err);
      setError(err instanceof ConvertError ? err.userMessage : fallback);
    }
  }, []);

  /**
   * Step 1. `amountHuman` is in the "from" token and must be the price of
   * conversion pack `packItemId`.
   */
  const deposit = useCallback(
    async (depositType: DepositType, amountHuman: string, packItemId: number) => {
      setError(null);
      setPayout(null);
      setDepositSent(false);
      const fromId: PaymentTokenId = DEPOSIT_TYPES[depositType].depositToken;
      const token = PAYMENT_TOKENS[fromId];
      const fromAddress = tokenAddress(fromId);
      const authed = getAuthedApi(address);
      if (!authed || !address || !publicClient) {
        setError('Please sign in again.');
        return false;
      }

      const readBalance = (id: PaymentTokenId) =>
        publicClient.readContract({
          address: tokenAddress(id),
          abi: erc20Abi,
          functionName: 'balanceOf',
          args: [address],
        });

      try {
        setStep('requesting');
        const amount = parseUnits(amountHuman, token.decimals);

        // Balance checks. Network fees are paid in stablecoin on MiniPay.
        const balance = await readBalance(fromId);
        if (fromId === GD_TOKEN_ID) {
          if (balance < amount) {
            throw new ConvertError('Not enough G$', 'Not enough G$.');
          }
          const stables = await Promise.all(STABLE_TOKEN_IDS.map(readBalance));
          const byId = Object.fromEntries(STABLE_TOKEN_IDS.map((id, i) => [id, stables[i]]));
          if (!hasFeeBalance(byId)) {
            throw new ConvertError(
              'No stablecoin for the network fee',
              'You need about $0.01 of stablecoin in your wallet for the network fee.'
            );
          }
        } else if (balance < amount + parseUnits(FEE_BUFFER_USD, token.decimals)) {
          throw new ConvertError(
            `Not enough ${token.symbol}`,
            `Not enough ${token.symbol}. Keep about $0.01 extra for the network fee.`
          );
        }

        // The pack's on-chain price must be exactly the amount being converted.
        const price = await publicClient.readContract({
          address: GAME_ADDRESS,
          abi: cupmasterGameAbi,
          functionName: 'priceByItem',
          args: [BigInt(packItemId), fromAddress],
        });
        if (price !== amount) {
          throw new ConvertError(
            `Pack ${String(packItemId)} price for ${token.symbol} is ${price.toString()}, expected ${amount.toString()}`,
            'This amount is not available yet. Please pick another one.'
          );
        }

        // Signed deposit request from the backend (valid for 5 minutes). Fetch
        // a fresh one right before the buy if this one is about to run out.
        let quote = await requestQuote(authed, depositType, amountHuman);
        const freshQuote = async () => {
          if (Date.parse(quote.expires_at) - Date.now() < QUOTE_SAFETY_MS) {
            quote = await requestQuote(authed, depositType, amountHuman);
          }
          return quote;
        };

        // Approve (once, a large amount) if needed.
        const allowance = await publicClient.readContract({
          address: fromAddress,
          abi: erc20Abi,
          functionName: 'allowance',
          args: [address, GAME_ADDRESS],
        });
        if (allowance < amount) {
          setStep('approving');
          const big = parseUnits(APPROVAL_AMOUNTS[fromId], token.decimals);
          const approveHash = await writeContractAsync({
            address: fromAddress,
            abi: erc20Abi,
            functionName: 'approve',
            args: [GAME_ADDRESS, amount > big ? amount : big],
            dataSuffix: ATTRIBUTION_SUFFIX,
          });
          await waitForSuccess(publicClient, approveHash, 'Approve');
        }

        // buy(packItemId, token): the pack's price is the deposit; the backend
        // matches the ItemBought event to the request (action_id).
        setStep('depositing');
        const { action_id } = await freshQuote();
        const hash = await writeContractAsync({
          address: GAME_ADDRESS,
          abi: cupmasterGameAbi,
          functionName: 'buy',
          args: [BigInt(packItemId), fromAddress],
          dataSuffix: ATTRIBUTION_SUFFIX,
        });
        setStep('confirming_deposit');
        await waitForSuccess(publicClient, hash, 'Buy');

        // The backend verifies the pack purchase and returns the signed claim.
        setDepositSent(true);
        setStep('processing');
        const signedPayout = await submitDeposit(authed, hash, action_id);
        setPayout(signedPayout);
        setStep('claim_ready');
        return true;
      } catch (err) {
        setStep('idle');
        if (err instanceof SubmitError) {
          console.error('Deposit submit failed', err);
          setError(
            'Your deposit went through. Your tokens will appear under "Ready to claim" in a minute or two.'
          );
        } else {
          fail(err, 'The deposit failed. Please try again.');
        }
        return false;
      }
    },
    [address, publicClient, writeContractAsync, fail]
  );

  /** Step 2: claim `target` (the payout from step 1, or a pending one). */
  const claim = useCallback(
    async (target: PendingClaim | null = payout) => {
      if (!target || !address || !publicClient) return false;
      setError(null);
      setPayout(target);
      setStep('claiming');
      try {
        await executeClaim({
          writeContractAsync,
          publicClient,
          address,
          pendingClaim: target,
          onConfirming: () => {
            setStep('confirming_claim');
          },
        });
        setStep('done');
        return true;
      } catch (err) {
        setStep('claim_ready');
        fail(err, 'The claim failed. Please try again.');
        return false;
      }
    },
    [address, publicClient, writeContractAsync, payout, fail]
  );

  const reset = useCallback(() => {
    setStep('idle');
    setError(null);
    setPayout(null);
    setDepositSent(false);
  }, []);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  return { step, error, payout, depositSent, deposit, claim, reset, clearError };
}

async function requestQuote(
  authed: ApiClient,
  depositType: DepositType,
  amount: string
): Promise<DepositQuote> {
  const res = await authed.convert.request.$post({
    json: { deposit_type: depositType, amount },
  });
  const data = (await res.json()) as DepositQuote | { error?: string };
  if (!res.ok || !('action_id' in data)) {
    const message = 'error' in data && data.error ? data.error : 'Deposit request failed';
    throw new ConvertError(message, message);
  }
  return data;
}

// Retries /convert/submit a few times: RPC nodes can lag a block behind.
async function submitDeposit(
  authed: ApiClient,
  txHash: `0x${string}`,
  actionId: string
): Promise<PendingClaim> {
  let lastError = '';
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await authed.convert.submit.$post({
        json: { tx_hash: txHash, action_id: actionId },
      });
      const body = (await res.json()) as { payout?: PendingClaim; error?: string };
      if (res.ok && body.payout) return body.payout;
      lastError = `HTTP ${String(res.status)}: ${body.error ?? res.statusText}`;
      if (res.status >= 400 && res.status < 500 && res.status !== 404) break;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 1500 * attempt));
  }
  throw new SubmitError(`Deposit submission failed (tx ${txHash}). Last error: ${lastError}`);
}
