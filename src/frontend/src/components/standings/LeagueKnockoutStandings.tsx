import { GroupTable, type GroupTableTeam, type TableZone } from '@/components/standings/GroupTable';
import { KnockoutTies } from '@/components/standings/KnockoutTies';
import { Card } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { Tabs } from '@/components/ui/Tabs';
import { api } from '@/lib/api';
import type { ApiFixture, Competition } from '@/types';
import { Table2, Trophy } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

type Tab = 'league' | 'knockout';

interface ApiTeam {
  team_id: string;
  team_name: string;
  country_code: string;
  logo: string;
}

interface ApiStanding {
  team_id: string;
  rank: number;
  played: number;
  win: number;
  draw: number;
  lose: number;
  goals_for: number;
  goals_against: number;
  goals_diff: number;
  points: number;
}

// UCL league phase: places 1–8 go to the Round of 16, 9–24 to the knockout
// play-offs, 25–36 are out.
const LEAGUE_ZONES: readonly TableZone[] = [
  { from: 1, to: 8, label: 'Round of 16', barClassName: 'bg-brand-500' },
  { from: 9, to: 24, label: 'Play-offs', barClassName: 'bg-accent-blue' },
  { from: 25, to: 36, label: 'Eliminated', barClassName: 'bg-accent-red/70' },
];

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Standings for a league + knockout competition (UCL): one league-phase table
 * in UEFA rank order, and the knockout ties. The Knockout tab is the default
 * once the league phase is over. No prediction call-to-action: only match
 * prediction is offered.
 */
export function LeagueKnockoutStandings({ competition }: { competition: Competition }) {
  const [tabChoice, setTabChoice] = useState<Tab | null>(null);
  const [now] = useState(() => Date.now());
  const [teams, setTeams] = useState<ApiTeam[]>([]);
  const [standings, setStandings] = useState<ApiStanding[]>([]);
  const [fixtures, setFixtures] = useState<ApiFixture[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      api.competitions.current.teams.$get().then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status.toString()}`);
        return res.json();
      }),
      api.standings
        .$get()
        .then(async (res) => (res.ok ? res.json() : { standings: [] }))
        .catch(() => ({ standings: [] as ApiStanding[] })),
      api.fixtures
        .$get()
        .then(async (res) => (res.ok ? res.json() : { fixtures: [] }))
        .catch(() => ({ fixtures: [] as ApiFixture[] })),
    ])
      .then(([teamsData, standingsData, fixturesData]) => {
        if (cancelled) return;
        setTeams(teamsData.teams);
        setStandings(standingsData.standings);
        setFixtures(fixturesData.fixtures);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        console.error('[LeagueKnockoutStandings] failed to load', err);
        setError('Could not load standings. Please try again.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // League Phase until a day after its last match, Knockout after that.
  const defaultTab = useMemo<Tab>(() => {
    let lastLeague = 0;
    for (const f of fixtures) {
      if (f.round_type === 'league') lastLeague = Math.max(lastLeague, Date.parse(f.match_time));
    }
    return lastLeague > 0 && now > lastLeague + DAY_MS ? 'knockout' : 'league';
  }, [fixtures, now]);
  const tab = tabChoice ?? defaultTab;

  const table = useMemo<GroupTableTeam[]>(() => {
    const byTeam = new Map(standings.map((s) => [s.team_id, s]));
    return [...teams]
      .sort((a, b) => {
        const sa = byTeam.get(a.team_id);
        const sb = byTeam.get(b.team_id);
        if (sa && !sb) return -1;
        if (!sa && sb) return 1;
        if (sa && sb && sa.rank !== sb.rank) return sa.rank - sb.rank;
        return a.team_name.localeCompare(b.team_name);
      })
      .map((t) => {
        const s = byTeam.get(t.team_id);
        return {
          team_id: t.team_id,
          team_name: t.team_name,
          country_code: t.country_code,
          logo: t.logo,
          standing: s
            ? {
                played: s.played,
                win: s.win,
                draw: s.draw,
                lose: s.lose,
                goals_diff: s.goals_diff,
                points: s.points,
              }
            : undefined,
        };
      });
  }, [teams, standings]);

  return (
    <div className="space-y-4 pb-4">
      <PageHeader title="Standings" subtitle={competition.name} />

      <Tabs<Tab>
        value={tab}
        onChange={setTabChoice}
        options={[
          { value: 'league', label: 'League Phase', icon: <Table2 className="h-4 w-4" /> },
          { value: 'knockout', label: 'Knockout', icon: <Trophy className="h-4 w-4" /> },
        ]}
      />

      {loading && (
        <Card className="px-4 py-6 text-center text-sm text-text-muted">Loading standings…</Card>
      )}
      {!loading && error && (
        <Card className="px-4 py-6 text-center text-sm text-accent-red">{error}</Card>
      )}
      {!loading && !error && tab === 'league' && (
        <GroupTable group="" title="League Phase" teams={table} zones={LEAGUE_ZONES} />
      )}
      {!loading && !error && tab === 'knockout' && <KnockoutTies fixtures={fixtures} />}
    </div>
  );
}
