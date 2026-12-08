import { ArrowLeftRight, Trophy } from 'lucide-react';
import { formatUnits } from 'viem';
import { GdIcon } from '@/components/gd/GdIcon';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { useAuth } from '@/hooks/useAuth';
import { useClaim } from '@/hooks/useClaim';
import { useTokenBalances } from '@/hooks/useTokenBalances';
import { formatPayoutAmount, tokenInfo } from '@/lib/gd';
import { GD_TOKEN_ID } from '@backend/constants';
import type { PendingClaim } from '@/types';
import { useEffect } from 'react';

const PAYOUT_TYPE_LABELS: Record<string, string> = {
  tournament_reward: 'Tournament Reward',
  conversion: 'Conversion',
};

function payoutLabel(type: string): string {
  return PAYOUT_TYPE_LABELS[type] ?? 'Reward';
}

// G$ payouts show the G$ amount ("1,234.5 G$"). Stablecoin payouts are
// USD-pegged, so they show the dollar value next to the token amount.
function formatClaim(claim: PendingClaim): { main: string; sub: string | null } | null {
  const token = tokenInfo(claim.payment_token);
  if (!token) return null;
  if (claim.payment_token === GD_TOKEN_ID) {
    return { main: formatPayoutAmount(claim), sub: null };
  }
  const value = Number(formatUnits(BigInt(claim.amount), token.decimals));
  return {
    main: value.toLocaleString(undefined, {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }),
    sub: formatPayoutAmount(claim),
  };
}

export function PendingClaims() {
  const { user, refreshUser } = useAuth();
  const { claim, claimStatus, claimingId, resetClaimStatus } = useClaim();
  const { refetch: refetchBalances } = useTokenBalances();

  // Refresh the profile once a claim is recorded so the reward drops off the
  // list; clear a rejected/errored status after surfacing it.
  useEffect(() => {
    if (claimStatus === 'success') {
      void refreshUser();
      void refetchBalances();
      resetClaimStatus();
    }
  }, [claimStatus, refreshUser, refetchBalances, resetClaimStatus]);

  // Earnings payouts are claimed from the Earned G$ card.
  const claims = (user?.pending_claims ?? []).filter((c) => c.payout_type !== 'earnings');
  if (claims.length === 0) {
    return (
      <Card className="px-4 py-6 text-center text-sm text-text-muted">
        No rewards to claim right now. Keep playing!
      </Card>
    );
  }

  const claiming = claimStatus === 'awaiting_wallet' || claimStatus === 'confirming' || claimStatus === 'submitting';

  return (
    <div className="space-y-2">
      {(claimStatus === 'rejected' || claimStatus === 'error') && (
        <p className="px-1 text-xs text-accent-red">
          {claimStatus === 'rejected'
            ? 'Claim cancelled. You can try again.'
            : 'Something went wrong. Please try again.'}
        </p>
      )}
      {claims.map((c) => {
        const fmt = formatClaim(c);
        const isThis = claimingId === c.payout_id;
        return (
          <Card key={c.payout_id} className="overflow-hidden">
            <div className="flex items-center gap-3 p-4">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-accent-gold/15">
                {c.payout_type === 'conversion' ? (
                  <ArrowLeftRight className="h-6 w-6 text-accent-gold" />
                ) : (
                  <Trophy className="h-6 w-6 text-accent-gold" />
                )}
              </div>
              <div className="flex-1">
                <h3 className="text-sm font-bold">{payoutLabel(c.payout_type)}</h3>
                {fmt ? (
                  <p className="flex items-center gap-1 text-xs text-text-muted">
                    {c.payment_token === GD_TOKEN_ID && <GdIcon className="h-4 w-4 text-[8px]" />}
                    <span className="font-semibold text-text-secondary">{fmt.main}</span>
                    {fmt.sub && <span>· {fmt.sub}</span>}
                  </p>
                ) : (
                  <p className="text-xs text-text-muted">Unsupported payout token</p>
                )}
              </div>
              <Button
                size="sm"
                disabled={!fmt || claiming}
                onClick={() => {
                  void claim(c);
                }}
              >
                {isThis && claiming ? 'Claiming…' : 'Claim'}
              </Button>
            </div>
          </Card>
        );
      })}
    </div>
  );
}
