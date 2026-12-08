// api-football source adapter. Serves only the finished FIFA World Cup 2026
// (league 1, season 2026); the key is no longer active, so this is kept so the
// World Cup competition still has a source, not as a fallback for new ones.
// The World Cup schedule was seeded from scripts/world-cup-2026-seed.sql; the
// sync links these matches to it by fixture id or kickoff time.

import config from '../config.ts';
import type {
  CompetitionSource,
  FinalStatus,
  LiveStatus,
  SourceMatch,
  SourceStanding,
  SourceTeam,
} from './types.ts';

// api-sports caps the ?ids= filter at 20 fixtures per request.
const MAX_IDS_PER_REQUEST = 20;

// api-sports status.short -> fixture_live_results.status_short. Finished states
// collapse to FT. Statuses absent here (PST/CANC/SUSP/INT/ABD/...) aren't recorded.
const LIVE_STATUS_MAP: Record<string, LiveStatus> = {
  NS: 'NS',
  '1H': '1H',
  HT: 'HT',
  '2H': '2H',
  ET: 'ET',
  BT: 'ET', // break time before/within extra time
  P: 'P',
  FT: 'FT',
  AET: 'FT',
  PEN: 'FT',
};
const FINISHED_STATUSES = new Set<string>(['FT', 'AET', 'PEN']);

interface ApiTeam {
  id: number;
  name?: string;
  logo?: string;
}

interface ApiFixtureEntry {
  fixture: {
    id: number;
    date: string;
    status: { short: string };
    venue: { name: string | null; city: string | null };
  };
  league: { round: string };
  teams: { home: ApiTeam | null; away: ApiTeam | null };
  goals: { home: number | null; away: number | null };
  score: { penalty: { home: number | null; away: number | null } };
}

interface ApiStandingEntry {
  rank: number;
  team: ApiTeam;
  points: number;
  goalsDiff: number;
  group: string;
  all: {
    played: number;
    win: number;
    draw: number;
    lose: number;
    goals: { for: number; against: number };
  };
}

async function apiGet<T>(path: string, params: Record<string, string>): Promise<T[]> {
  if (!config.FOOTBALL_DATA_API_KEY) {
    throw new Error('api-football: FOOTBALL_DATA_API_KEY is not set');
  }
  const url = new URL(path, config.FOOTBALL_DATA_API_BASE_URL);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, { headers: { 'x-apisports-key': config.FOOTBALL_DATA_API_KEY } });
  if (!res.ok) {
    throw new Error(`GET ${url.pathname} -> HTTP ${String(res.status)}: ${await res.text()}`);
  }
  const json = (await res.json()) as { response: T[]; errors?: unknown };
  const errs = json.errors;
  const hasErrors = Array.isArray(errs)
    ? errs.length > 0
    : typeof errs === 'object' && errs !== null && Object.keys(errs).length > 0;
  if (hasErrors) {
    throw new Error(`GET ${url.pathname} -> API errors: ${JSON.stringify(errs)}`);
  }
  return json.response;
}

function mapTeam(t: ApiTeam | null): SourceTeam | null {
  if (!t || !(t.id > 0)) return null;
  const name = t.name ?? String(t.id);
  return {
    sourceTeamId: t.id,
    name,
    code: name.slice(0, 3).toUpperCase(),
    logoUrl: t.logo ?? null,
  };
}

function mapFixture(fx: ApiFixtureEntry): SourceMatch {
  const apiStatus = fx.fixture.status.short;
  const liveStatus = LIVE_STATUS_MAP[apiStatus];
  const team1Score = fx.goals.home ?? 0;
  const team2Score = fx.goals.away ?? 0;
  const isFinished = FINISHED_STATUSES.has(apiStatus);
  return {
    sourceMatchId: String(fx.fixture.id),
    kickoff: new Date(fx.fixture.date).toISOString(),
    roundType: fx.league.round.startsWith('Group') ? 'group' : 'knockout',
    round: fx.league.round,
    matchday: null,
    leg: null,
    firstLegSourceMatchId: null,
    venueName: fx.fixture.venue.name ?? 'TBD',
    venueCity: fx.fixture.venue.city ?? 'TBD',
    team1: mapTeam(fx.teams.home),
    team2: mapTeam(fx.teams.away),
    live: liveStatus ? { status: liveStatus, team1: team1Score, team2: team2Score } : null,
    final: isFinished
      ? {
          status: apiStatus as FinalStatus,
          team1: team1Score,
          team2: team2Score,
          // Only shootout-decided matches carry a penalty score.
          team1Penalty: apiStatus === 'PEN' ? fx.score.penalty.home : null,
          team2Penalty: apiStatus === 'PEN' ? fx.score.penalty.away : null,
        }
      : null,
  };
}

export function createApiFootballSource(leagueId: string, season: string): CompetitionSource {
  return {
    name: 'api-football',

    async fetchMatches() {
      const fixtures = await apiGet<ApiFixtureEntry>('/fixtures', { league: leagueId, season });
      return fixtures.map(mapFixture);
    },

    async fetchMatchesByIds(ids) {
      const out: SourceMatch[] = [];
      for (let i = 0; i < ids.length; i += MAX_IDS_PER_REQUEST) {
        const batch = ids.slice(i, i + MAX_IDS_PER_REQUEST);
        const fixtures = await apiGet<ApiFixtureEntry>('/fixtures', { ids: batch.join('-') });
        out.push(...fixtures.map(mapFixture));
      }
      return out;
    },

    async fetchStandings() {
      const res = await apiGet<{ league: { standings: ApiStandingEntry[][] } }>('/standings', {
        league: leagueId,
        season,
      });
      const out: SourceStanding[] = [];
      for (const group of res[0]?.league.standings ?? []) {
        for (const entry of group) {
          // Skip the API's extra tables (e.g. "Ranking of third-placed teams").
          if (entry.group.replace('Group ', '').length !== 1) continue;
          const team = mapTeam(entry.team);
          if (!team) continue;
          out.push({
            team,
            groupName: entry.group,
            rank: entry.rank,
            played: entry.all.played,
            win: entry.all.win,
            draw: entry.all.draw,
            lose: entry.all.lose,
            goalsFor: entry.all.goals.for,
            goalsAgainst: entry.all.goals.against,
            goalsDiff: entry.goalsDiff,
            points: entry.points,
          });
        }
      }
      return out;
    },
  };
}
