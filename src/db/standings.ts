import { makeSmartCached } from '../utils/smart-cache.ts';
import { sql } from './index.ts';

// Per-team standing as exposed to the client. BIGINT team_id comes back as a
// string from postgres.js. group_name is joined in from competition_teams and
// is null for a single league table (UCL league phase).
export interface StandingView {
  team_id: string;
  group_name: string | null;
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

async function fetchAllStandings(competitionId: string): Promise<StandingView[]> {
  return sql<StandingView[]>`
    SELECT s.team_id,
           ct.group_name,
           s.rank,
           s.played,
           s.win,
           s.draw,
           s.lose,
           s.goals_for,
           s.goals_against,
           s.goals_diff,
           s.points
    FROM   team_standings s
    LEFT JOIN competition_teams ct
           ON ct.competition_id = s.competition_id
          AND ct.team_id        = s.team_id
    WHERE  s.competition_id = ${competitionId}
    ORDER BY ct.group_name NULLS FIRST, s.rank
  `;
}

// Standings change only after a match finishes; the fetch-standings job already
// gates API calls on that. A short cache keeps the public endpoint cheap.
export const getCachedStandings = makeSmartCached(fetchAllStandings, {
  cacheSeconds: 30,
  autoRefresh: true,
});

/**
 * True when at least one fixture result was recorded within the given interval
 * (e.g. '1 hour'), optionally only for one competition. fixture_results is
 * insert-only and its id encodes the insert time, so `date_from_id` gives us
 * "recently finished" without an extra column. The fetch-standings and
 * process-predictions jobs use this to skip work when nothing changed.
 */
export async function hasRecentlyFinishedMatch(
  interval: string,
  competitionId?: string
): Promise<boolean> {
  const rows =
    competitionId === undefined
      ? await sql<{ exists: boolean }[]>`
          SELECT EXISTS (
            SELECT 1 FROM fixture_results
            WHERE date_from_id(fixture_result_id) > now() - ${interval}::interval
          ) AS exists
        `
      : await sql<{ exists: boolean }[]>`
          SELECT EXISTS (
            SELECT 1
            FROM   fixture_results fr
            JOIN   fixtures f         ON f.fixture_id    = fr.fixture_id
            JOIN   match_schedules ms ON ms.match_number = f.match_number
            WHERE  ms.competition_id = ${competitionId}
              AND  date_from_id(fr.fixture_result_id) > now() - ${interval}::interval
          ) AS exists
        `;
  return rows[0]?.exists ?? false;
}
