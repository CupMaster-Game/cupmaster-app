import { Link } from 'react-router-dom';
import { HelpCircle, Trophy } from 'lucide-react';
import { GdIcon } from '@/components/gd/GdIcon';
import { Logo } from '@/components/ui/Logo';
import { Avatar } from '@/components/ui/Avatar';
import { useAuth } from '@/hooks/useAuth';
import { useTokenBalances } from '@/hooks/useTokenBalances';
import { cn } from '@/lib/cn';
import { formatGd, GD } from '@/lib/gd';
import { formatUnits } from 'viem';

// Amounts from here on are shortened ("123.5K"); smaller ones are shown in
// full ("21,701"), since "21.7K" is easy to miss when looking for a balance.
const COMPACT_FROM = 100_000;

// G$ amount for the top bar; "…" while it loads. The bar shows the wallet's G$
// balance (opens Get G$) and the earned G$ (opens Profile).
function topBarGd(wei: bigint | undefined): string {
  if (wei === undefined) return '…';
  const n = Number(formatUnits(wei, GD.decimals));
  if (n < COMPACT_FROM) return formatGd(wei);
  return n.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 });
}

// Tighter chips on phones narrower than 360px, so both amounts fit.
const CHIP = 'chip shrink-0 whitespace-nowrap text-sm max-[359px]:gap-1 max-[359px]:px-1.5';

export function TopBar() {
  const { user } = useAuth();
  const { gdBalance } = useTokenBalances();
  if (!user) return null;

  return (
    <header className="safe-top sticky top-0 z-30 bg-bg-base/80 px-4 pb-3 pt-3 backdrop-blur-md">
      {/* When space runs out (narrow phone, large text) the logo shrinks away
          first, then the help icon, so the amounts and the avatar stay visible. */}
      <div className="flex items-center justify-between gap-1">
        <Link to="/fixture" aria-label="Home" className="min-w-0 shrink-[9999] overflow-hidden">
          <Logo className="max-w-none" />
        </Link>
        <div className="flex min-w-0 items-center gap-2 max-[359px]:gap-1">
          <Link
            to="/get-gd"
            aria-label="G$ balance. Get G$"
            className={cn(CHIP, 'hover:border-accent-blue/50')}
          >
            <GdIcon className="h-4 w-4 text-[8px]" />
            <span className="font-semibold text-text-primary">{topBarGd(gdBalance)}</span>
          </Link>
          <Link
            to="/profile"
            aria-label="Earned G$. Open your profile to claim"
            className={cn(CHIP, 'hover:border-accent-gold/50')}
          >
            <Trophy className="h-4 w-4 text-accent-gold" />
            <span className="font-semibold text-text-primary">
              {topBarGd(BigInt(user.earnings.earned))}
            </span>
          </Link>
          <Link
            to="/help"
            aria-label="Help"
            className="inline-flex h-9 w-9 min-w-0 items-center justify-center overflow-hidden rounded-full text-text-secondary hover:bg-bg-elevated hover:text-text-primary max-[359px]:w-7"
          >
            <HelpCircle className="h-5 w-5" />
          </Link>
          <Link
            to="/profile"
            className="relative inline-block shrink-0"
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
