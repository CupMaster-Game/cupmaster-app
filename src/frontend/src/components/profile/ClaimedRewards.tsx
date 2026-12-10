import { Card } from '@/components/ui/Card';
import { useAuth } from '@/hooks/useAuth';
import { formatDayMonth } from '@/lib/date';
import { formatPayoutAmount } from '@/lib/gd';
import { Check } from 'lucide-react';

const LABELS: Record<string, string> = {
  tournament_reward: 'Tournament Reward',
  earnings: 'Earned G$',
};

// "9 Dec 2026"
function claimDate(iso: string): string {
  const date = new Date(iso);
  const { day, month } = formatDayMonth(date);
  return `${day} ${month} ${String(date.getFullYear())}`;
}

/**
 * The last few rewards the player has claimed, so a reward does not just
 * vanish from the Rewards list once it is in the wallet. Hidden when empty.
 */
export function ClaimedRewards() {
  const { user } = useAuth();
  const rewards = user?.claimed_rewards ?? [];
  if (rewards.length === 0) return null;

  return (
    <Card className="p-4">
      <h3 className="text-sm font-bold">Claimed</h3>
      <p className="text-xs text-text-muted">Already sent to your wallet.</p>
      <ul className="mt-2 divide-y divide-border-subtle">
        {rewards.map((r) => (
          <li key={r.payout_id} className="flex items-center gap-3 py-2.5 last:pb-0">
            <span className="flex h-6 w-6 flex-none items-center justify-center rounded-full bg-brand-500/15 text-brand-300">
              <Check className="h-3.5 w-3.5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">{LABELS[r.payout_type] ?? 'Reward'}</p>
              <p className="text-xs text-text-muted">{claimDate(r.claimed_at)}</p>
            </div>
            <span className="text-sm font-bold">{formatPayoutAmount(r)}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
