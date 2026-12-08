import { getAuthedApi } from '@/lib/api';
import { ATTRIBUTION_SUFFIX } from '@/lib/attribution';
import { GAME_ADDRESS, tokenInfo } from '@/lib/gd';
import { isUserRejection, waitForSuccess } from '@/lib/tx';
import type { PendingClaim } from '@/types';
import cupmasterGameAbi from '@backend/abis/cupmaster-game.abi';
import { useCallback, useState } from 'react';
import type { PublicClient } from 'viem';
import { useAccount, usePublicClient, useWriteContract } from 'wagmi';

// Claims an unclaimed on-chain payout (a tournament reward or a conversion):
// calls claim(actionId, paymentToken, amount, signature) on the CupMasterGame
// contract, waits for confirmation, then submits the tx hash to the backend
// which records the claim.

export type ClaimStatus =
  | null
  | 'awaiting_wallet'
  | 'confirming'
  | 'submitting'
  | 'rejected'
  | 'error'
  | 'success';

type WriteContractAsync = ReturnType<typeof useWriteContract>['writeContractAsync'];

/**
 * Sends the claim transaction for `pendingClaim` and records it with the
 * backend. Throws on failure; a failed backend submit is only logged, since
 * the claim is on-chain already and the Claimed sync job records it.
 */
export async function executeClaim({
  writeContractAsync,
  publicClient,
  address,
  pendingClaim,
  onConfirming,
  onSubmitting,
}: {
  writeContractAsync: WriteContractAsync;
  publicClient: PublicClient;
  address: `0x${string}`;
  pendingClaim: PendingClaim;
  onConfirming?: () => void;
  onSubmitting?: () => void;
}): Promise<void> {
  const token = tokenInfo(pendingClaim.payment_token);
  if (!token) throw new Error(`Unsupported payout token ${String(pendingClaim.payment_token)}`);

  const txHash = await writeContractAsync({
    address: GAME_ADDRESS,
    abi: cupmasterGameAbi,
    functionName: 'claim',
    args: [
      BigInt(pendingClaim.action_id),
      token.address as `0x${string}`,
      BigInt(pendingClaim.amount),
      pendingClaim.signature as `0x${string}`,
    ],
    dataSuffix: ATTRIBUTION_SUFFIX,
  });

  onConfirming?.();
  await waitForSuccess(publicClient, txHash, 'Claim');

  onSubmitting?.();
  try {
    const authed = getAuthedApi(address);
    const res = await authed?.user_claims.submit.$post({ json: { tx_hash: txHash } });
    if (!res?.ok) console.error('Claim submit failed', res?.status);
  } catch (err) {
    console.error('Claim submit failed', err);
  }
}

export function useClaim() {
  const { address } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const [claimStatus, setClaimStatus] = useState<ClaimStatus>(null);
  const [claimingId, setClaimingId] = useState<string | null>(null);

  const resetClaimStatus = useCallback(() => {
    setClaimStatus(null);
  }, []);

  const claim = useCallback(
    async (pendingClaim: PendingClaim): Promise<boolean> => {
      if (!publicClient || !address) {
        setClaimStatus('error');
        return false;
      }

      setClaimingId(pendingClaim.payout_id);
      setClaimStatus('awaiting_wallet');

      try {
        await executeClaim({
          writeContractAsync,
          publicClient,
          address,
          pendingClaim,
          onConfirming: () => {
            setClaimStatus('confirming');
          },
          onSubmitting: () => {
            setClaimStatus('submitting');
          },
        });
        setClaimStatus('success');
        return true;
      } catch (err) {
        if (isUserRejection(err)) {
          setClaimStatus('rejected');
        } else {
          console.error('Claim error', err);
          setClaimStatus('error');
        }
        return false;
      } finally {
        setClaimingId(null);
      }
    },
    [address, publicClient, writeContractAsync]
  );

  return { claim, claimStatus, claimingId, resetClaimStatus };
}
