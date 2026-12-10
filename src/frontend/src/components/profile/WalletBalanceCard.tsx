import { GdIcon } from '@/components/gd/GdIcon';
import { Card } from '@/components/ui/Card';
import { useTokenBalances } from '@/hooks/useTokenBalances';
import { formatGd } from '@/lib/gd';
import { Link } from 'react-router-dom';

/**
 * G$ in the player's own wallet. Separate from Earned G$: claimed rewards,
 * conversions and G$ from anywhere else all end up here.
 */
export function WalletBalanceCard() {
  const { gdBalance } = useTokenBalances();
  return (
    <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
      <div>
        <p className="label">Wallet balance</p>
        <p className="mt-1 flex items-center gap-2 text-3xl font-extrabold">
          <GdIcon className="h-7 w-7 text-[11px]" />
          {formatGd(gdBalance)}
          <span className="text-base font-bold text-text-muted">G$</span>
        </p>
      </div>
      <Link to="/get-gd" className="btn-secondary px-3 py-1.5 text-xs">
        Buy or sell G$
      </Link>
    </Card>
  );
}
