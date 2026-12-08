import { executeClaim } from '@/hooks/useClaim';
import { getAuthedApi } from '@/lib/api';
import { isUserRejection } from '@/lib/tx';
import type { PendingClaim } from '@/types';
import { useCallback, useState } from 'react';
import { useAccount, usePublicClient, useWriteContract } from 'wagmi';

// Claims earned G$: asks the backend to turn the available earned G$ into a
// signed payout (POST /user/earnings/claim; an unclaimed earlier one is
// returned instead), then claims it on-chain like any other payout.

export type EarningsClaimStatus =
  | null
  | 'requesting'
  | 'awaiting_wallet'
  | 'confirming'
  | 'submitting'
  | 'success';

export function useEarningsClaim() {
  const { address } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const [status, setStatus] = useState<EarningsClaimStatus>(null);
  const [error, setError] = useState<string | null>(null);

  const claim = useCallback(
    async (openPayout: PendingClaim | null): Promise<boolean> => {
      const authed = getAuthedApi(address);
      if (!authed || !address || !publicClient) {
        setError('Please sign in again.');
        return false;
      }
      setError(null);
      try {
        let payout = openPayout;
        if (!payout) {
          setStatus('requesting');
          const res = await authed.user.earnings.claim.$post();
          const body = (await res.json()) as { payout?: PendingClaim; error?: string };
          if (!res.ok || !body.payout) {
            setStatus(null);
            setError(body.error ?? 'Could not start the claim. Please try again.');
            return false;
          }
          payout = body.payout;
        }
        setStatus('awaiting_wallet');
        await executeClaim({
          writeContractAsync,
          publicClient,
          address,
          pendingClaim: payout,
          onConfirming: () => {
            setStatus('confirming');
          },
          onSubmitting: () => {
            setStatus('submitting');
          },
        });
        setStatus('success');
        return true;
      } catch (err) {
        setStatus(null);
        if (isUserRejection(err)) {
          setError('Claim cancelled. You can try again.');
        } else {
          console.error('Earnings claim error', err);
          setError('Something went wrong. Please try again.');
        }
        return false;
      }
    },
    [address, publicClient, writeContractAsync]
  );

  const reset = useCallback(() => {
    setStatus(null);
  }, []);

  return { claim, status, error, reset };
}
