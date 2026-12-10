import { GdGuideModal } from '@/components/announcements/WhatsNewModal';
import { GdIcon } from '@/components/gd/GdIcon';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Modal } from '@/components/ui/Modal';
import { PageHeader } from '@/components/ui/PageHeader';
import { Tabs } from '@/components/ui/Tabs';
import { useAuth } from '@/hooks/useAuth';
import { CLAIM_STEPS, DEPOSIT_STEPS, useConvert, type ConvertStep } from '@/hooks/useConvert';
import { useTokenBalances, type TokenBalances } from '@/hooks/useTokenBalances';
import { cn } from '@/lib/cn';
import {
  DEFAULT_PACK,
  depositTypeFor,
  FEE_BUFFER_USD,
  formatPayoutAmount,
  formatToken,
  PACKS,
  quoteConversion,
  to18,
  type Direction,
  type Pack,
} from '@/lib/gd';
import type { PendingClaim } from '@/types';
import {
  CONVERT_MAX_USD,
  EARNINGS_MIN_CLAIM_GD,
  GAME_ENERGY_PRICES_GD,
  GD_PER_USD_BUY,
  GD_PER_USD_SELL,
  GD_TOKEN_ID,
  PAYMENT_TOKENS,
  STABLE_TOKEN_IDS,
  type PaymentTokenId,
  type StableTokenId,
} from '@backend/constants';
import {
  AlertCircle,
  ArrowDownUp,
  BookOpen,
  Check,
  ChevronDown,
  Gamepad2,
  Loader2,
  PartyPopper,
  Trophy,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { parseUnits } from 'viem';

const STEP_LABELS: Partial<Record<ConvertStep, string>> = {
  requesting: 'Preparing…',
  approving: 'Approve in your wallet',
  depositing: 'Confirm the deposit in your wallet',
  confirming_deposit: 'Waiting for confirmation…',
  processing: 'Preparing your claim…',
  claiming: 'Confirm the claim in your wallet',
  confirming_claim: 'Waiting for confirmation…',
};

const fmtNum = (n: bigint | string) => Number(n).toLocaleString('en-US');

// Option text in the amount select: "0.10" for stablecoins, "10,000" for G$.
function packLabel(direction: Direction, pack: Pack): string {
  return direction === 'buy' ? pack.amount : fmtNum(pack.amount);
}

// Whether `balance` (smallest unit, undefined = unknown) covers a pack in
// `tokenId`. Stablecoins keep ~$0.01 for the network fee.
function canAffordPack(pack: Pack, tokenId: PaymentTokenId, balance: bigint | undefined): boolean {
  if (balance === undefined) return true;
  const token = PAYMENT_TOKENS[tokenId];
  const fee = tokenId === GD_TOKEN_ID ? 0n : parseUnits(FEE_BUFFER_USD, token.decimals);
  return balance >= parseUnits(pack.amount, token.decimals) + fee;
}

// The stablecoin with the highest balance (USDT while balances load).
function richestStable(balances: TokenBalances): StableTokenId {
  let best: StableTokenId = STABLE_TOKEN_IDS[0];
  for (const id of STABLE_TOKEN_IDS) {
    const a = balances[id];
    const b = balances[best];
    if (a === undefined) continue;
    if (
      b === undefined ||
      to18(a, PAYMENT_TOKENS[id].decimals) > to18(b, PAYMENT_TOKENS[best].decimals)
    ) {
      best = id;
    }
  }
  return best;
}

interface ProgressInfo {
  direction: Direction;
  title: string;
  fromText: string | null;
  toText: string;
}

export function GetGdPage() {
  const navigate = useNavigate();
  const { user, refreshUser } = useAuth();
  const { balances, refetch } = useTokenBalances();
  const { step, error, payout, depositSent, deposit, claim, reset, clearError } = useConvert();
  const [direction, setDirection] = useState<Direction>('buy');
  const [stableChoice, setStableChoice] = useState<StableTokenId | null>(null);
  const [packId, setPackId] = useState(DEFAULT_PACK.buy);
  const [progress, setProgress] = useState<ProgressInfo | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);

  const stableId = stableChoice ?? richestStable(balances);
  const stable = PAYMENT_TOKENS[stableId];
  const fromId: PaymentTokenId = direction === 'buy' ? stableId : GD_TOKEN_ID;
  const toId: PaymentTokenId = direction === 'buy' ? GD_TOKEN_ID : stableId;
  const from = PAYMENT_TOKENS[fromId];
  const to = PAYMENT_TOKENS[toId];

  // Conversions are paid by buying a fixed-price pack (MiniPay allows buy()).
  const packs = PACKS[direction];
  const pack = packs.find((p) => p.itemId === packId) ?? packs[0];
  const quote = pack ? quoteConversion(direction, stableId, pack.amount) : null;
  const toDecimals = direction === 'buy' ? 0 : 4;

  let amountError: string | null = null;
  if (!pack || !quote) amountError = 'Pick an amount';
  else if (quote.payout === 0n) amountError = 'Amount is too small';
  else if (quote.usd > Number(CONVERT_MAX_USD)) amountError = `Maximum is $${CONVERT_MAX_USD}`;
  const affordable = pack ? canAffordPack(pack, fromId, balances[fromId]) : false;

  const busy = DEPOSIT_STEPS.includes(step) || CLAIM_STEPS.includes(step);
  const pendingConversions = (user?.pending_claims ?? []).filter(
    (c) => c.payout_type === 'conversion' && c.payout_id !== payout?.payout_id
  );

  const switchDirection = (next: Direction) => {
    if (busy || next === direction) return;
    setDirection(next);
    setPackId(DEFAULT_PACK[next]);
    clearError();
  };

  const refreshAll = () => {
    void refetch();
    void refreshUser();
  };

  const handleConvert = async () => {
    if (busy || amountError || !pack || !quote) return;
    setProgress({
      direction,
      title: `Convert ${from.symbol} → ${to.symbol}`,
      fromText: `${packLabel(direction, pack)} ${from.symbol}`,
      toText: `${formatToken(quote.payout, to.decimals, toDecimals)} ${to.symbol}`,
    });
    await deposit(depositTypeFor(direction, stableId), pack.amount, pack.itemId);
    refreshAll();
  };

  const handleClaim = async (target: PendingClaim | null) => {
    await claim(target);
    refreshAll();
  };

  const openPendingClaim = (c: PendingClaim) => {
    setProgress({
      direction: c.payment_token === GD_TOKEN_ID ? 'buy' : 'sell',
      title: 'Finish your conversion',
      fromText: null,
      toText: formatPayoutAmount(c),
    });
    void handleClaim(c);
  };

  const closeProgress = () => {
    if (busy) return;
    setProgress(null);
    reset();
  };

  const rateText =
    direction === 'buy'
      ? `1 ${stable.symbol} = ${fmtNum(GD_PER_USD_BUY)} G$`
      : `${fmtNum(GD_PER_USD_SELL)} G$ = 1 ${stable.symbol}`;

  return (
    <div className="space-y-4 pb-4">
      <PageHeader
        title="Get G$"
        subtitle="Convert stablecoins to G$ and back."
        action={
          <Button
            variant="secondary"
            size="sm"
            className="shrink-0 whitespace-nowrap"
            iconLeft={<BookOpen className="h-4 w-4" />}
            onClick={() => {
              setGuideOpen(true);
            }}
          >
            How it works
          </Button>
        }
      />

      {pendingConversions.length > 0 && (
        <Card className="border-accent-gold/40 p-4">
          <h2 className="text-sm font-bold">Ready to claim</h2>
          <p className="text-xs text-text-muted">
            One more transaction sends these tokens to your wallet.
          </p>
          <ul className="mt-3 space-y-2">
            {pendingConversions.map((c) => (
              <li key={c.payout_id} className="flex items-center gap-3">
                <span className="flex-1 text-base font-extrabold">{formatPayoutAmount(c)}</span>
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    openPendingClaim(c);
                  }}
                >
                  Claim
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card className="space-y-3 p-4">
        <Tabs<Direction>
          value={direction}
          onChange={switchDirection}
          options={[
            { value: 'buy', label: 'Buy G$' },
            { value: 'sell', label: 'Sell G$' },
          ]}
        />

        <TokenBox
          label="From"
          tokenId={fromId}
          stableId={stableId}
          balance={balances[fromId]}
          onSelectStable={direction === 'buy' ? setStableChoice : undefined}
        >
          <div className="relative min-w-[5.5rem] max-w-[11rem] flex-1">
            <select
              aria-label={`Amount in ${from.symbol}`}
              value={pack?.itemId}
              disabled={busy}
              onChange={(e) => {
                setPackId(Number(e.target.value));
                clearError();
              }}
              className="w-full cursor-pointer appearance-none rounded-xl border border-border-default bg-bg-surface py-1.5 pl-3 pr-9 text-xl font-extrabold text-text-primary focus:border-brand-500 focus:outline-none"
            >
              {packs.map((p) => (
                <option key={p.itemId} value={p.itemId}>
                  {packLabel(direction, p)}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" />
          </div>
        </TokenBox>

        <div className="relative z-10 -my-1 flex justify-center">
          <button
            type="button"
            aria-label="Switch direction"
            disabled={busy}
            onClick={() => {
              switchDirection(direction === 'buy' ? 'sell' : 'buy');
            }}
            className="rounded-xl border-4 border-bg-surface bg-brand-500 p-1.5 text-bg-base transition-transform hover:bg-brand-400 active:scale-95 disabled:opacity-50"
          >
            <ArrowDownUp className="h-4 w-4" />
          </button>
        </div>

        <TokenBox
          label="To"
          tokenId={toId}
          stableId={stableId}
          balance={balances[toId]}
          onSelectStable={direction === 'sell' ? setStableChoice : undefined}
        >
          <span
            className={cn(
              'min-w-[5.5rem] flex-1 truncate py-1.5 text-2xl font-extrabold',
              amountError ? 'text-text-faint' : 'text-text-primary'
            )}
          >
            {amountError || !quote ? '—' : formatToken(quote.payout, to.decimals, toDecimals)}
          </span>
        </TokenBox>

        <p className="text-xs text-text-muted">Rate: {rateText}</p>

        {amountError ? (
          <ErrorBox>{amountError}</ErrorBox>
        ) : (
          !affordable && (
            <ErrorBox>
              Not enough {from.symbol} for this amount
              {fromId === GD_TOKEN_ID ? '' : ' (keep about $0.01 extra for the network fee)'}.
            </ErrorBox>
          )
        )}

        <Button
          fullWidth
          size="lg"
          disabled={busy || !!amountError || !affordable}
          onClick={() => {
            void handleConvert();
          }}
        >
          Convert {from.symbol} → {to.symbol}
        </Button>
        <p className="text-center text-[11px] text-text-faint">
          You will confirm 2 transactions: a deposit, then a claim.
        </p>
      </Card>

      <Card className="space-y-2 p-4">
        <h2 className="text-sm font-bold">What is G$ for?</h2>
        <InfoRow icon={<Gamepad2 className="h-4 w-4" />}>
          A mini game play costs {GAME_ENERGY_PRICES_GD[101]} G$. Match predictions are free.
        </InfoRow>
        <InfoRow icon={<Trophy className="h-4 w-4" />}>
          Games and predictions pay G$. Claim what you earn on your Profile once you have{' '}
          {fmtNum(EARNINGS_MIN_CLAIM_GD)} G$.
        </InfoRow>
      </Card>

      {progress && (
        <ConvertProgressModal
          info={progress}
          step={step}
          error={error}
          payout={payout}
          depositSent={depositSent}
          busy={busy}
          onClaim={() => {
            void handleClaim(payout);
          }}
          onClose={closeProgress}
          onPlay={() => {
            closeProgress();
            navigate('/games');
          }}
        />
      )}

      <GdGuideModal
        open={guideOpen}
        onClose={() => {
          setGuideOpen(false);
        }}
      />
    </div>
  );
}

function TokenBox({
  label,
  tokenId,
  stableId,
  balance,
  onSelectStable,
  children,
}: {
  label: string;
  tokenId: PaymentTokenId;
  stableId: StableTokenId;
  balance: bigint | undefined;
  onSelectStable: ((id: StableTokenId) => void) | undefined;
  children: ReactNode;
}) {
  const token = PAYMENT_TOKENS[tokenId];
  return (
    <div className="rounded-2xl border border-border-subtle bg-bg-elevated/60 p-3">
      <div className="mb-2 flex items-center justify-between text-xs text-text-muted">
        <span className="font-semibold">{label}</span>
        <span>
          Balance: {formatToken(balance, token.decimals, tokenId === GD_TOKEN_ID ? 0 : 2)}{' '}
          {token.symbol}
        </span>
      </div>
      {/* The amount keeps its width; on narrow phones the stablecoin buttons
          move to a second line instead of covering it. */}
      <div className="flex flex-wrap items-center gap-2">
        {children}
        {onSelectStable ? (
          <div className="ml-auto flex flex-wrap gap-1" role="radiogroup" aria-label={`${label} stablecoin`}>
            {STABLE_TOKEN_IDS.map((id) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={id === stableId}
                onClick={() => {
                  onSelectStable(id);
                }}
                className={cn(
                  'rounded-lg border px-2 py-1 text-xs font-bold transition-colors',
                  id === stableId
                    ? 'border-brand-500 bg-brand-500/15 text-brand-300'
                    : 'border-border-default text-text-secondary hover:border-border-strong'
                )}
              >
                {PAYMENT_TOKENS[id].symbol}
              </button>
            ))}
          </div>
        ) : (
          <span className="ml-auto flex items-center gap-1.5 text-base font-extrabold">
            {tokenId === GD_TOKEN_ID && <GdIcon />}
            {token.symbol}
          </span>
        )}
      </div>
    </div>
  );
}

function ErrorBox({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-xl border border-accent-red/40 bg-accent-red/10 px-3 py-2 text-xs font-medium text-accent-red">
      {children}
    </div>
  );
}

function InfoRow({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-start gap-2 text-xs leading-relaxed text-text-secondary">
      <span className="mt-0.5 text-brand-400">{icon}</span>
      <span>{children}</span>
    </div>
  );
}

type RowState = 'done' | 'active' | 'ready' | 'error' | 'pending';

function ConvertProgressModal({
  info,
  step,
  error,
  payout,
  depositSent,
  busy,
  onClaim,
  onClose,
  onPlay,
}: {
  info: ProgressInfo;
  step: ConvertStep;
  error: string | null;
  payout: PendingClaim | null;
  depositSent: boolean;
  busy: boolean;
  onClaim: () => void;
  onClose: () => void;
  onPlay: () => void;
}) {
  const inDeposit = DEPOSIT_STEPS.includes(step);
  const inClaim = CLAIM_STEPS.includes(step);
  const done = step === 'done';
  const step1Done = depositSent || !(step === 'idle' || inDeposit) || (step === 'idle' && !!payout);
  // Stopped with an error and nothing left to do here (the deposit failed, or
  // it went through but its claim will show up under "Ready to claim").
  const stopped = step === 'idle' && !payout && !!error;
  const receiveText = payout ? formatPayoutAmount(payout) : info.toText;

  const rows: { n: number; title: string; state: RowState; detail: string }[] = [
    {
      n: 1,
      title: 'Deposit',
      state: step1Done ? 'done' : inDeposit ? 'active' : stopped ? 'error' : 'pending',
      detail: inDeposit
        ? (STEP_LABELS[step] ?? '')
        : info.fromText
          ? `Send ${info.fromText}`
          : 'Done',
    },
    {
      n: 2,
      title: 'Claim',
      state: done ? 'done' : inClaim ? 'active' : step === 'claim_ready' ? 'ready' : 'pending',
      detail: inClaim ? (STEP_LABELS[step] ?? '') : `Receive ${receiveText}`,
    },
  ];

  return (
    <Modal
      open
      onClose={onClose}
      title={info.title}
      hideClose={busy}
      dismissOnBackdrop={!busy}
    >
      {info.fromText && (
        <p className="-mt-2 mb-4 text-sm text-text-muted">
          {info.fromText} → {info.toText}
        </p>
      )}

      {done ? (
        <div className="space-y-4 py-2 text-center">
          <PartyPopper className="mx-auto h-10 w-10 text-accent-gold" />
          <p className="text-base font-bold">{receiveText} added to your wallet</p>
          <div className="flex gap-2">
            {info.direction === 'buy' && (
              <Button className="flex-1" onClick={onPlay}>
                Play games
              </Button>
            )}
            <Button
              className="flex-1"
              variant={info.direction === 'buy' ? 'secondary' : 'primary'}
              onClick={onClose}
            >
              Done
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {rows.map((r) => (
            <StepRow key={r.n} {...r} />
          ))}

          {error && <ErrorBox>{error}</ErrorBox>}

          {step === 'claim_ready' && (
            <Button fullWidth onClick={onClaim}>
              Claim {receiveText}
            </Button>
          )}
          {stopped && (
            <Button fullWidth variant="secondary" onClick={onClose}>
              Close
            </Button>
          )}
          <p className="text-center text-[11px] text-text-faint">
            {step === 'claim_ready'
              ? 'If you close this, your tokens stay under "Ready to claim".'
              : 'You will confirm 2 transactions: a deposit, then a claim.'}
          </p>
        </div>
      )}
    </Modal>
  );
}

function StepRow({
  n,
  title,
  state,
  detail,
}: {
  n: number;
  title: string;
  state: RowState;
  detail: string;
}) {
  const highlighted = state === 'active' || state === 'ready';
  return (
    <div
      className={cn(
        'flex items-center gap-3 rounded-xl border p-3',
        highlighted ? 'border-brand-500/40 bg-brand-500/10' : 'border-transparent bg-bg-elevated/60'
      )}
    >
      <span
        className={cn(
          'flex h-7 w-7 flex-none items-center justify-center rounded-full text-sm font-bold',
          state === 'done' && 'bg-brand-500 text-bg-base',
          state === 'active' && 'text-brand-400',
          state === 'ready' && 'bg-brand-500/20 text-brand-300',
          state === 'error' && 'bg-accent-red text-white',
          state === 'pending' && 'bg-bg-inset text-text-faint'
        )}
      >
        {state === 'done' ? (
          <Check className="h-4 w-4" />
        ) : state === 'active' ? (
          <Loader2 className="h-5 w-5 animate-spin" />
        ) : state === 'error' ? (
          <AlertCircle className="h-4 w-4" />
        ) : (
          n
        )}
      </span>
      <div className="min-w-0">
        <div className="text-sm font-bold">
          Step {n} · {title}
        </div>
        <div className="text-xs text-text-muted">{detail}</div>
      </div>
    </div>
  );
}
