import { Link } from 'react-router-dom';
import { HelpCircle, Trophy } from 'lucide-react';
import { GdIcon } from '@/components/gd/GdIcon';
import { Logo } from '@/components/ui/Logo';
import { Avatar } from '@/components/ui/Avatar';
import { useAuth } from '@/hooks/useAuth';
import { useTokenBalances } from '@/hooks/useTokenBalances';
import { GD } from '@/lib/gd';
import { formatUnits } from 'viem';

// "12.3K" style G$ amount for the top bar; "…" while it loads. The bar shows
// the wallet's G$ balance (opens Get G$) and the earned G$ (opens Profile).
function compactGd(wei: bigint | undefined): string {
  if (wei === undefined) return '…';
  return Number(formatUnits(wei, GD.decimals)).toLocaleString('en-US', {
    notation: 'compact',
    maximumFractionDigits: 1,
  });
}

export function TopBar() {
  const { user } = useAuth();
  const { gdBalance } = useTokenBalances();
  if (!user) return null;

  return (
    <header className="safe-top sticky top-0 z-30 bg-bg-base/80 px-4 pb-3 pt-3 backdrop-blur-md">
      <div className="flex items-center justify-between">
        <Link to="/fixture" aria-label="Home">
          <Logo />
        </Link>
        <div className="flex items-center gap-2">
          <Link
            to="/get-gd"
            aria-label="G$ balance. Get G$"
            className="chip text-sm hover:border-accent-blue/50"
          >
            <GdIcon className="h-4 w-4 text-[8px]" />
            <span className="font-semibold text-text-primary">{compactGd(gdBalance)}</span>
          </Link>
          <Link
            to="/profile"
            aria-label="Earned G$. Open your profile to claim"
            className="chip text-sm hover:border-accent-gold/50"
          >
            <Trophy className="h-4 w-4 text-accent-gold" />
            <span className="font-semibold text-text-primary">
              {compactGd(BigInt(user.earnings.earned))}
            </span>
          </Link>
          <Link
            to="/help"
            aria-label="Help"
            className="inline-flex h-9 w-9 items-center justify-center rounded-full text-text-secondary hover:bg-bg-elevated hover:text-text-primary"
          >
            <HelpCircle className="h-5 w-5" />
          </Link>
          <Link
            to="/profile"
            className="relative inline-block"
            aria-label="Profile"
          >
            <Avatar name={user.name} size="md" ring="brand" />
            <span className="absolute -bottom-1 -right-1 inline-block overflow-hidden rounded-full ring-2 ring-bg-base">
              <img
                src={'/assets/team-logos/' + user.flag}
                alt=""
                className="h-4 w-4 object-cover"
              />
            </span>
          </Link>
        </div>
      </div>
    </header>
  );
}
