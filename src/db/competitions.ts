import config from '../config.ts';
import { makeSmartCached } from '../utils/smart-cache.ts';
import { sql } from './index.ts';

export type CompetitionFormat = 'groups_knockout' | 'league_knockout';
export type CompetitionTeamType = 'national' | 'club';
export type CompetitionDataSource = 'api-football' | 'uefa';

// Mirrors the `competitions` table. BIGINT ids come back as strings from
// postgres.js; INT[] comes back as number[].
export interface Competition {
  competition_id: string;
  code: string;
  name: string;
  format: CompetitionFormat;
  team_type: CompetitionTeamType;
  data_source: CompetitionDataSource;
  source_competition_id: string;
  source_season: string;
  match_number_base: number;
  prediction_types: number[];
  starts_at: Date;
  ends_at: Date;
  current_from: Date;
}

const COLUMNS = sql`
  competition_id, code, name, format, team_type, data_source, source_competition_id,
  source_season, match_number_base, prediction_types, starts_at, ends_at, current_from
`;

export async function getCompetitionByCode(code: string): Promise<Competition | null> {
  const rows = await sql<Competition[]>`
    SELECT ${COLUMNS} FROM competitions WHERE code = ${code}
  `;
  return rows[0] ?? null;
}

/**
 * The current competition: the row with the latest `current_from` that has
 * already passed, or the one named by CURRENT_COMPETITION_CODE. Switching to a
 * new competition means inserting a row, so this stays insert-only.
 */
async function fetchCurrentCompetition(): Promise<Competition | null> {
  if (config.CURRENT_COMPETITION_CODE) {
    const forced = await getCompetitionByCode(config.CURRENT_COMPETITION_CODE);
    if (!forced) {
      throw new Error(
        `CURRENT_COMPETITION_CODE=${config.CURRENT_COMPETITION_CODE} matches no competitions row`
      );
    }
    return forced;
  }
  const rows = await sql<Competition[]>`
    SELECT ${COLUMNS}
    FROM   competitions
    WHERE  current_from <= now()
    ORDER BY current_from DESC
    LIMIT 1
  `;
  return rows[0] ?? null;
}

const getCachedCurrentCompetition = makeSmartCached(fetchCurrentCompetition, {
  cacheSeconds: 60,
  autoRefresh: true,
});

/** Current competition (cached for 60 s), or null when none is configured. */
export async function getCurrentCompetition(): Promise<Competition | null> {
  return (await getCachedCurrentCompetition()) ?? null;
}

/** Like getCurrentCompetition, but throws when there is none. */
export async function requireCurrentCompetition(): Promise<Competition> {
  const competition = await getCurrentCompetition();
  if (!competition) throw new Error('No current competition');
  return competition;
}

/** Public shape served by GET /competitions/current. */
export interface CompetitionView {
  code: string;
  name: string;
  format: CompetitionFormat;
  team_type: CompetitionTeamType;
  prediction_types: number[];
  starts_at: string;
  ends_at: string;
}

export function toCompetitionView(c: Competition): CompetitionView {
  return {
    code: c.code,
    name: c.name,
    format: c.format,
    team_type: c.team_type,
    prediction_types: c.prediction_types,
    starts_at: c.starts_at.toISOString(),
    ends_at: c.ends_at.toISOString(),
  };
}

/**
 * True while football jobs should still do work for the competition: until one
 * day after its final (`ends_at`).
 */
export function isCompetitionActive(c: Competition, now = new Date()): boolean {
  return now.getTime() <= c.ends_at.getTime() + 24 * 60 * 60 * 1000;
}

// ---------------------------------------------------------------------------
// Teams of a competition (for Standings)
// ---------------------------------------------------------------------------

export interface CompetitionTeamRow {
  team_id: string;
  api_team_id: number;
  team_name: string;
  country_code: string;
  logo: string;
  group_name: string | null;
  team_type: CompetitionTeamType;
}

async function fetchCompetitionTeams(competitionId: string): Promise<CompetitionTeamRow[]> {
  return sql<CompetitionTeamRow[]>`
    SELECT t.team_id, t.api_team_id, t.team_name, t.country_code, t.logo,
           ct.group_name, t.team_type
    FROM   competition_teams ct
    JOIN   teams t ON t.team_id = ct.team_id
    WHERE  ct.competition_id = ${competitionId}
    ORDER BY ct.group_name NULLS FIRST, t.team_name
  `;
}

export const getCachedCompetitionTeams = makeSmartCached(fetchCompetitionTeams, {
  cacheSeconds: 300,
  autoRefresh: true,
});
