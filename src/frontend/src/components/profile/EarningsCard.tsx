import { GdIcon } from '@/components/gd/GdIcon';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { useAuth } from '@/hooks/useAuth';
import { useEarningsClaim, type EarningsClaimStatus } from '@/hooks/useEarningsClaim';
import { useTokenBalances } from '@/hooks/useTokenBalances';
import { formatGd } from '@/lib/gd';
import { useEffect } from 'react';

const STATUS_LABELS: Partial<Record<NonNullable<EarningsClaimStatus>, string>> = {
  requesting: 'Preparing…',
  awaiting_wallet: 'Confirm in your wallet…',
  confirming: 'Waiting for confirmation…',
  submitting: 'Finishing…',
};

/**
 * Earned G$ on the Profile page: total earned, claimed and unclaimed, and a
 * Claim button once the unclaimed amount reaches the minimum (or an earlier
 * earnings payout is still waiting to be claimed).
 */
export function EarningsCard() {
  const { user, refreshUser } = useAuth();
  const { refetch } = useTokenBalances();
  const { claim, status, error, reset } = useEarningsClaim();

  useEffect(() => {
    if (status === 'success') {
      void refreshUser();
      void refetch();
      reset();
    }
  }, [status, refreshUser, refetch, reset]);

  if (!user) return null;
  const e = user.earnings;
  const available = BigInt(e.available);
  const pending = BigInt(e.pending);
  const minClaim = BigInt(e.min_claim);
  const openPayout = user.pending_claims.find((c) => c.payout_type === 'earnings') ?? null;
  const claimAmount = openPayout ? BigInt(openPayout.amount) : available;
  const canClaim = openPayout !== null || available >= minClaim;
  const busy = status !== null && status !== 'success';
  const progress = minClaim > 0n ? Math.min(100, Number((available * 100n) / minClaim)) : 100;

  return (
    <Card className="space-y-4 p-4">
      <div className="flex items-center justify-between">
        <div>
          <p className="label">Earned G$</p>
          <p className="mt-1 flex items-center gap-2 text-3xl font-extrabold">
            <GdIcon className="h-7 w-7 text-[11px]" />
            {formatGd(e.earned)}
          </p>
        </div>
        <p className="max-w-[9rem] text-right text-xs leading-relaxed text-text-muted">
          Every game and prediction earns G$.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-border-subtle bg-border-subtle">
        <div className="bg-bg-elevated/60 p-3">
          <p className="text-xs text-text-muted">Claimed</p>
          <p className="text-lg font-bold">{formatGd(e.claimed)} G$</p>
        </div>
        <div className="bg-bg-elevated/60 p-3">
          <p className="text-xs text-text-muted">Unclaimed</p>
          <p className="text-lg font-bold text-brand-300">{formatGd(available + pending)} G$</p>
        </div>
      </div>

      {!canClaim && (
        <div className="space-y-1.5">
          <div className="h-2 overflow-hidden rounded-full bg-bg-inset">
            <div className="h-full rounded-full bg-brand-500" style={{ width: `${String(progress)}%` }} />
          </div>
          <p className="text-xs text-text-muted">
            You can claim from {formatGd(minClaim)} G$. {formatGd(minClaim - available)} G$ to go.
          </p>
        </div>
      )}

      {error && <p className="text-xs text-accent-red">{error}</p>}

      <Button
        fullWidth
        disabled={!canClaim || busy}
        onClick={() => {
          void claim(openPayout);
        }}
      >
        {busy
          ? (STATUS_LABELS[status] ?? 'Working…')
          : canClaim
            ? `Claim ${formatGd(claimAmount)} G$`
            : `Claim from ${formatGd(minClaim)} G$`}
      </Button>
    </Card>
  );
}
