import { Card } from '@/components/ui/Card';
import { TeamCrest } from '@/components/ui/TeamCrest';
import { cn } from '@/lib/cn';
import { formatDayMonth } from '@/lib/date';
import { truncateTeamName } from '@/lib/team';
import type { ApiFixture, ApiFixtureTeam } from '@/types';
import { Crown } from 'lucide-react';
import { useMemo } from 'react';

interface Tie {
  key: string;
  round: string;
  legs: ApiFixture[]; // 1 (single match / first leg only) or 2, in leg order
}

interface KnockoutTiesProps {
  fixtures: readonly ApiFixture[];
}

function scoreOf(f: ApiFixture, team: ApiFixtureTeam): number | null {
  if (f.team1_score === null || f.team2_score === null || !f.team1 || !f.team2) return null;
  if (f.team1.team_id === team.team_id) return f.team1_score;
  if (f.team2.team_id === team.team_id) return f.team2_score;
  return null;
}

function penaltiesOf(f: ApiFixture, team: ApiFixtureTeam): number | null {
  if (!f.team1 || !f.team2) return null;
  if (f.team1.team_id === team.team_id) return f.team1_penalty;
  if (f.team2.team_id === team.team_id) return f.team2_penalty;
  return null;
}

/**
 * Groups knockout fixtures into ties (two legs linked by
 * first_leg_match_number, or a single match such as the final), by round in
 * kickoff order.
 */
function buildTies(fixtures: readonly ApiFixture[]): { round: string; ties: Tie[] }[] {
  const knockout = fixtures.filter((f) => f.round_type === 'knockout');
  const secondLegByFirst = new Map<number, ApiFixture>();
  for (const f of knockout) {
    if (f.leg === 2 && f.first_leg_match_number !== null) {
      secondLegByFirst.set(f.first_leg_match_number, f);
    }
  }
  const linkedSecondLegs = new Set([...secondLegByFirst.values()].map((f) => f.match_number));
  const ties: Tie[] = [];
  for (const f of knockout) {
    if (linkedSecondLegs.has(f.match_number)) continue;
    const second = secondLegByFirst.get(f.match_number);
    ties.push({ key: String(f.match_number), round: f.round, legs: second ? [f, second] : [f] });
  }
  const rounds = new Map<string, { start: string; ties: Tie[] }>();
  for (const t of ties) {
    const start = t.legs[0]?.match_time ?? '';
    const r = rounds.get(t.round);
    if (r) {
      r.ties.push(t);
      if (start < r.start) r.start = start;
    } else {
      rounds.set(t.round, { start, ties: [t] });
    }
  }
  return [...rounds.entries()]
    .sort((a, b) => a[1].start.localeCompare(b[1].start))
    .map(([round, r]) => ({
      round,
      ties: r.ties.sort((a, b) =>
        (a.legs[0]?.match_time ?? '').localeCompare(b.legs[0]?.match_time ?? '')
      ),
    }));
}

export function KnockoutTies({ fixtures }: KnockoutTiesProps) {
  const rounds = useMemo(() => buildTies(fixtures), [fixtures]);

  if (rounds.length === 0) {
    return (
      <Card className="px-4 py-6 text-center text-sm text-text-muted">
        Knockout ties appear here after the draw at the end of the league phase.
      </Card>
    );
  }

  return (
    <div className="space-y-5">
      {rounds.map(({ round, ties }) => (
        <section key={round} className="space-y-2">
          <h3 className="label px-1 text-brand-400">{round}</h3>
          {ties.map((tie) => (
            <TieCard key={tie.key} tie={tie} />
          ))}
        </section>
      ))}
    </div>
  );
}

function TieCard({ tie }: { tie: Tie }) {
  const first = tie.legs[0];
  const second = tie.legs[1];
  if (!first) return null;
  // Team A / B are the first leg's team1 / team2; rows read from their side.
  const teamA = first.team1;
  const teamB = first.team2;
  const twoLegs = second !== undefined;
  const last = second ?? first;

  let aggA: number | null = null;
  let aggB: number | null = null;
  let winner: 'A' | 'B' | null = null;
  if (teamA && teamB) {
    const a1 = scoreOf(first, teamA);
    const b1 = scoreOf(first, teamB);
    const a2 = second ? scoreOf(second, teamA) : 0;
    const b2 = second ? scoreOf(second, teamB) : 0;
    if (a1 !== null && b1 !== null && a2 !== null && b2 !== null) {
      aggA = a1 + a2;
      aggB = b1 + b2;
    }
    if (last.status === 'finished' && aggA !== null && aggB !== null) {
      if (aggA !== aggB) {
        winner = aggA > aggB ? 'A' : 'B';
      } else {
        const pa = penaltiesOf(last, teamA);
        const pb = penaltiesOf(last, teamB);
        if (pa !== null && pb !== null && pa !== pb) winner = pa > pb ? 'A' : 'B';
      }
    }
  }
  const showAggregate = twoLegs && aggA !== null && aggB !== null && second.status !== 'scheduled';

  return (
    <Card className="px-4 py-3">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1 space-y-1.5">
          <TeamRow team={teamA} won={winner === 'A'} />
          <TeamRow team={teamB} won={winner === 'B'} />
        </div>
        {tie.legs.map((leg) => (
          <LegColumn
            key={leg.match_number}
            leg={leg}
            label={twoLegs ? (leg.leg === 2 ? '2nd' : '1st') : null}
            teamA={teamA}
            teamB={teamB}
          />
        ))}
        {showAggregate && (
          <div className="flex w-9 flex-col items-center gap-1.5 text-sm font-bold">
            <span className="text-[9px] font-semibold uppercase tracking-wider text-text-muted">
              Agg
            </span>
            <span className={cn(winner === 'A' && 'text-brand-300')}>{aggA}</span>
            <span className={cn(winner === 'B' && 'text-brand-300')}>{aggB}</span>
          </div>
        )}
      </div>
    </Card>
  );
}

function TeamRow({ team, won }: { team: ApiFixtureTeam | null; won: boolean }) {
  return (
    <div className="flex items-center gap-2 text-sm">
      {team ? (
        <TeamCrest logo={team.logo} name={team.team_name} className="h-5 w-5" />
      ) : (
        <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-bg-elevated text-[10px] font-bold text-text-muted">
          ?
        </span>
      )}
      <span className={cn('truncate', won && 'font-bold text-brand-300')}>
        {team ? truncateTeamName(team.team_name) : 'TBD'}
      </span>
      {won && <Crown className="h-3.5 w-3.5 shrink-0 text-brand-400" />}
    </div>
  );
}

function LegColumn({
  leg,
  label,
  teamA,
  teamB,
}: {
  leg: ApiFixture;
  label: string | null;
  teamA: ApiFixtureTeam | null;
  teamB: ApiFixtureTeam | null;
}) {
  const hasScore = leg.status !== 'scheduled' && teamA !== null && teamB !== null;
  const a = hasScore ? scoreOf(leg, teamA) : null;
  const b = hasScore ? scoreOf(leg, teamB) : null;
  const pa = hasScore ? penaltiesOf(leg, teamA) : null;
  const pb = hasScore ? penaltiesOf(leg, teamB) : null;
  const { day, month } = formatDayMonth(new Date(leg.match_time));
  return (
    <div className="flex w-10 flex-col items-center gap-1.5 text-sm">
      <span className="text-[9px] font-semibold uppercase tracking-wider text-text-muted">
        {label ?? `${day} ${month}`}
      </span>
      {a !== null && b !== null ? (
        <>
          <span className={cn(leg.status === 'live' && 'text-accent-red')}>
            {a}
            {pa !== null && <sup className="ml-0.5 text-[9px] text-text-muted">({pa})</sup>}
          </span>
          <span className={cn(leg.status === 'live' && 'text-accent-red')}>
            {b}
            {pb !== null && <sup className="ml-0.5 text-[9px] text-text-muted">({pb})</sup>}
          </span>
        </>
      ) : (
        <span className="py-2 text-[10px] text-text-faint">{label ? `${day} ${month}` : 'vs'}</span>
      )}
    </div>
  );
}
