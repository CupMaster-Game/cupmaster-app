import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { useCompetition } from '@/hooks/useCompetition';
import { cn } from '@/lib/cn';
import {
  EARNINGS_MIN_CLAIM_GD,
  GAME_ENERGY_PRICES_GD,
  GAME_ENERGY_PRICES_USD,
  GD_PER_POINT,
  GD_PER_USD_BUY,
  GD_PER_USD_SELL,
  PREDICTION_SUBMIT_POINTS,
} from '@backend/constants';
import type { LucideIcon } from 'lucide-react';
import {
  ArrowLeftRight,
  CalendarDays,
  Gamepad2,
  Gift,
  Scale,
  Table2,
  Trophy,
  Wallet,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';

// "What's new" guide shown once per device after sign-in. It combines the
// Champions League intro (for users who have not seen it yet) with the G$
// guide. The G$ part can be reopened from Help and from the Get G$ page.

const UCL_CODE = 'ucl-2026-27';
// Dismissing the guide (any button, close icon or backdrop) stores these keys.
// The Champions League key is the one the earlier stand-alone intro used, so
// users who saw that intro only get the G$ slides.
const UCL_SEEN_KEY = `cupmaster:intro-seen:${UCL_CODE}`;
const GD_SEEN_KEY = 'cupmaster:intro-seen:gooddollar';

const fmt = (n: bigint | string) => Number(n).toLocaleString('en-US');
// G$ paid for `points` (points are G$ since the G$ release).
const gd = (points: number) => fmt(BigInt(points) * GD_PER_POINT);
// A correct match prediction scores 30 (processFinishedMatchPredictions).
const PREDICTION_SUBMIT_GD = gd(PREDICTION_SUBMIT_POINTS[201]);
const CORRECT_PREDICTION_GD = gd(30);
const MIN_CLAIM = fmt(EARNINGS_MIN_CLAIM_GD);
const PLAY_PRICE = `${GAME_ENERGY_PRICES_GD[101]} G$, or $` + GAME_ENERGY_PRICES_USD[101];

interface Point {
  icon: LucideIcon;
  title: string;
  text: string;
}

interface Slide {
  key: string;
  tag: string;
  title: string;
  intro?: ReactNode;
  body: ReactNode;
}

function PointList({ points }: { points: readonly Point[] }) {
  return (
    <ul className="space-y-2">
      {points.map(({ icon: Icon, title, text }) => (
        <li
          key={title}
          className="flex gap-3 rounded-xl border border-border-subtle bg-bg-elevated/40 p-3"
        >
          <span className="flex h-9 w-9 flex-none items-center justify-center rounded-lg bg-brand-500/15 text-brand-300">
            <Icon className="h-5 w-5" />
          </span>
          <div>
            <div className="text-sm font-semibold text-text-primary">{title}</div>
            <p className="mt-0.5 text-xs leading-relaxed text-text-secondary">{text}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

const UCL_SLIDE: Slide = {
  key: 'ucl',
  tag: 'UEFA Champions League 2026/27',
  title: 'CupMaster now follows the Champions League',
  intro:
    'The World Cup is over. Fixtures and Standings now show the Champions League, and you can predict every upcoming match until the final.',
  body: (
    <PointList
      points={[
        {
          icon: CalendarDays,
          title: 'Predict every match',
          text: `Pick the winner or a draw for each Champions League match before kickoff. Every prediction earns ${PREDICTION_SUBMIT_GD} G$, and a correct one ${CORRECT_PREDICTION_GD} G$ more.`,
        },
        {
          icon: Scale,
          title: 'Knockout rule',
          text: 'Extra time counts. Penalties decide only the final, so a 2nd leg that is level after extra time is a draw.',
        },
        {
          icon: Table2,
          title: 'Standings',
          text: 'Follow the 36-club league phase table, then the knockout ties all the way to the final on 5 June 2027.',
        },
      ]}
    />
  ),
};

const GD_SLIDES: readonly Slide[] = [
  {
    key: 'gd-news',
    tag: 'GoodDollar (G$)',
    title: 'Points are now G$',
    intro:
      'We switched to GoodDollar (G$), a token on Celo. There are no more points: everything you earn is G$.',
    body: (
      <PointList
        points={[
          {
            icon: Gamepad2,
            title: 'Play and earn G$',
            text: `Every prediction earns ${PREDICTION_SUBMIT_GD} G$, and ${CORRECT_PREDICTION_GD} G$ more when it is right. Mini games pay their score in G$.`,
          },
          {
            icon: Trophy,
            title: `Claim from ${MIN_CLAIM} G$`,
            text: `Your earned G$ is on your Profile. Claim it to your wallet once you have ${MIN_CLAIM} G$. The leaderboard ranks players by earned G$.`,
          },
          {
            icon: Gift,
            title: 'Points race reward',
            text: 'The points leaderboard is closed. The top 100 players and everyone who bought energy since 28 July get a G$ reward, from 50 G$ up to 50,000 G$ depending on how much they spent. Find yours under Rewards on your Profile.',
          },
          {
            icon: Wallet,
            title: 'Energy',
            text: `A mini game play costs ${PLAY_PRICE} in stablecoin when you have no G$. Match predictions stay free.`,
          },
        ]}
      />
    ),
  },
  {
    key: 'gd-guide',
    tag: 'Guide',
    title: 'How to get G$',
    intro: 'Convert a stablecoin you already have (USDT, USDC or USDm) into G$:',
    body: (
      <div className="space-y-3">
        <ol className="space-y-2">
          {[
            'Tap your G$ balance at the top of the screen to open Get G$.',
            'Choose Buy G$, a stablecoin, and an amount from the list.',
            'Confirm the deposit in your wallet.',
            'Confirm the claim. The G$ lands in your wallet.',
          ].map((text, i) => (
            <li
              key={text}
              className="flex items-center gap-3 rounded-xl border border-border-subtle bg-bg-elevated/40 p-3"
            >
              <span className="flex h-7 w-7 flex-none items-center justify-center rounded-full bg-brand-500/15 text-sm font-bold text-brand-300">
                {i + 1}
              </span>
              <span className="text-sm leading-snug text-text-secondary">{text}</span>
            </li>
          ))}
        </ol>
        <div className="flex gap-3 rounded-xl border border-accent-blue/30 bg-accent-blue/10 p-3">
          <ArrowLeftRight className="h-5 w-5 flex-none text-accent-blue" />
          <p className="text-xs leading-relaxed text-text-secondary">
            $1 = {fmt(GD_PER_USD_BUY)} G$. You can sell G$ back to a stablecoin at{' '}
            {fmt(GD_PER_USD_SELL)} G$ = $1. Keep about $0.01 of stablecoin in your wallet for
            network fees.
          </p>
        </div>
      </div>
    ),
  },
];

function hasSeen(key: string): boolean {
  try {
    return window.localStorage.getItem(key) !== null;
  } catch {
    return false; // storage unavailable (private mode): show it this session
  }
}

function markSeen(key: string): void {
  try {
    window.localStorage.setItem(key, new Date().toISOString());
  } catch {
    // ignore storage failures; the modal just closes for this session
  }
}

interface GuideModalProps {
  open: boolean;
  slides: readonly Slide[];
  onClose: () => void;
  /** Shows a "Get G$" button on the last slide. */
  onGetGd?: (() => void) | undefined;
}

/** Slide-by-slide guide: Back / Next, then "Get G$" and "Got it" at the end. */
function GuideModal({ open, slides, onClose, onGetGd }: GuideModalProps) {
  const [index, setIndex] = useState(0);
  const slide = slides[Math.min(index, slides.length - 1)];
  if (!slide) return null;
  const isLast = index >= slides.length - 1;

  const close = () => {
    setIndex(0);
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title="What's new"
      footer={
        <div className="flex w-full gap-2">
          {index > 0 && (
            <Button
              variant="secondary"
              className="flex-1"
              onClick={() => {
                setIndex(index - 1);
              }}
            >
              Back
            </Button>
          )}
          {!isLast && (
            <Button
              className="flex-1"
              onClick={() => {
                setIndex(index + 1);
              }}
            >
              Next
            </Button>
          )}
          {isLast && onGetGd && (
            <Button
              className="flex-1 whitespace-nowrap"
              onClick={() => {
                close();
                onGetGd();
              }}
            >
              Get G$
            </Button>
          )}
          {isLast && (
            <Button
              variant={onGetGd ? 'secondary' : 'primary'}
              className="flex-1 whitespace-nowrap"
              onClick={close}
            >
              Got it
            </Button>
          )}
        </div>
      }
    >
      {/* Scrolls on short screens so the header and the buttons stay in view
          (11rem ≈ modal header + footer + body padding). */}
      <div className="max-h-[calc(100dvh-11rem)] space-y-4 overflow-y-auto">
        <div key={slide.key} className="animate-fade-in space-y-4">
          <div className="text-center">
            <p className="label text-brand-400">{slide.tag}</p>
            <h2 className="mt-1 text-xl font-extrabold tracking-tight">{slide.title}</h2>
            {slide.intro && (
              <p className="mt-2 text-sm leading-relaxed text-text-secondary">{slide.intro}</p>
            )}
          </div>
          {slide.body}
        </div>
        {slides.length > 1 && (
          <div className="flex justify-center gap-1.5" role="tablist" aria-label="Guide pages">
            {slides.map((s, i) => (
              <button
                key={s.key}
                type="button"
                role="tab"
                aria-selected={i === index}
                aria-label={`Page ${String(i + 1)}`}
                onClick={() => {
                  setIndex(i);
                }}
                className={cn(
                  'h-2 rounded-full transition-all',
                  i === index ? 'w-5 bg-brand-500' : 'w-2 bg-border-strong'
                )}
              />
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

/**
 * Shown once per device after sign-in: the Champions League intro (while it
 * is the current competition and the user has not seen it) followed by the
 * G$ guide (until the user dismisses it).
 */
export function WhatsNewModal() {
  const navigate = useNavigate();
  const { competition, loading } = useCompetition();
  const [uclSeen, setUclSeen] = useState(() => hasSeen(UCL_SEEN_KEY));
  const [gdSeen, setGdSeen] = useState(() => hasSeen(GD_SEEN_KEY));

  const showUcl = !uclSeen && competition?.code === UCL_CODE;
  const slides = [...(showUcl ? [UCL_SLIDE] : []), ...(gdSeen ? [] : GD_SLIDES)];
  // Wait for the competition before opening, so the Champions League slide
  // does not appear in front of a slide the user is already reading.
  const ready = uclSeen || !loading;

  const close = () => {
    markSeen(UCL_SEEN_KEY);
    markSeen(GD_SEEN_KEY);
    setUclSeen(true);
    setGdSeen(true);
  };

  return (
    <GuideModal
      open={ready && slides.length > 0}
      slides={slides}
      onClose={close}
      onGetGd={() => {
        navigate('/get-gd');
      }}
    />
  );
}

/** The G$ guide on demand (Help, Get G$ page). */
export function GdGuideModal({
  open,
  onClose,
  onGetGd,
}: {
  open: boolean;
  onClose: () => void;
  onGetGd?: () => void;
}) {
  return <GuideModal open={open} slides={GD_SLIDES} onClose={onClose} onGetGd={onGetGd} />;
}
