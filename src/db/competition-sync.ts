// Writes a competition's source data (see src/sources) into the football
// tables. Used by the sync-schedule, fetch-live-results and fetch-standings jobs
// and by scripts/sync-competition.ts.

import type postgres from 'postgres';
import type { SourceMatch, SourceName, SourceStanding, SourceTeam } from '../sources/types.ts';
import type { Competition } from './competitions.ts';
import { withTransaction } from './index.ts';

type Tx = postgres.ReservedSql;

/** Crest file name under assets/team-logos/ for a source team. */
export function logoFileFor(source: SourceName, sourceTeamId: number): string {
  // UEFA ids get a prefix so they can't collide with api-football file names.
  return source === 'uefa' ? `uefa-${String(sourceTeamId)}.png` : `${String(sourceTeamId)}.png`;
}

// ---------------------------------------------------------------------------
// Teams and memberships
// ---------------------------------------------------------------------------

class TeamResolver {
  private readonly teamIdBySourceId = new Map<number, string>();
  private readonly members = new Set<string>();
  readonly created: SourceTeam[] = [];

  private readonly tx: Tx;
  private readonly competition: Competition;

  constructor(tx: Tx, competition: Competition) {
    this.tx = tx;
    this.competition = competition;
  }

  async load(): Promise<void> {
    const teams = await this.tx<{ api_team_id: number; team_id: string }[]>`
      SELECT api_team_id, team_id FROM teams WHERE source = ${this.competition.data_source}
    `;
    for (const t of teams) this.teamIdBySourceId.set(t.api_team_id, t.team_id);
    const members = await this.tx<{ team_id: string }[]>`
      SELECT team_id FROM competition_teams WHERE competition_id = ${this.competition.competition_id}
    `;
    for (const m of members) this.members.add(m.team_id);
  }

  /** team_id for a source team, inserting the team and its membership if new. */
  async resolve(team: SourceTeam, groupName: string | null = null): Promise<string> {
    let teamId = this.teamIdBySourceId.get(team.sourceTeamId);
    if (teamId === undefined) {
      const source = this.competition.data_source;
      // teams is insert-only: a known team keeps its stored name and crest.
      await this.tx`
        INSERT INTO teams (source, api_team_id, team_name, country_code, logo, team_type)
        VALUES (${source}, ${team.sourceTeamId}, ${team.name}, ${team.code},
                ${logoFileFor(source, team.sourceTeamId)}, ${this.competition.team_type})
        ON CONFLICT (source, api_team_id) DO NOTHING
      `;
      const rows = await this.tx<{ team_id: string }[]>`
        SELECT team_id FROM teams WHERE source = ${source} AND api_team_id = ${team.sourceTeamId}
      `;
      const row = rows[0];
      if (!row) throw new Error(`team ${String(team.sourceTeamId)} could not be stored`);
      teamId = row.team_id;
      this.teamIdBySourceId.set(team.sourceTeamId, teamId);
      this.created.push(team);
    }
    if (!this.members.has(teamId)) {
      await this.tx`
        INSERT INTO competition_teams (competition_id, team_id, group_name)
        VALUES (${this.competition.competition_id}, ${teamId}, ${groupName})
        ON CONFLICT (competition_id, team_id) DO NOTHING
      `;
      this.members.add(teamId);
    }
    return teamId;
  }
}

// ---------------------------------------------------------------------------
// Schedule, fixtures and results
// ---------------------------------------------------------------------------

interface ScheduleRow {
  match_number: number;
  source_match_id: string | null;
  match_time: Date;
  round_type: string;
  round: string;
  venue_name: string;
  venue_city: string;
  matchday: number | null;
  leg: number | null;
  first_leg_match_number: number | null;
}

export interface MatchSyncSummary {
  scheduleInserted: number;
  scheduleUpdated: number;
  fixturesInserted: number;
  resultsInserted: number;
  teamsCreated: SourceTeam[];
}

function compareMatches(a: SourceMatch, b: SourceMatch): number {
  if (a.kickoff !== b.kickoff) return a.kickoff < b.kickoff ? -1 : 1;
  const na = Number(a.sourceMatchId);
  const nb = Number(b.sourceMatchId);
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
  return a.sourceMatchId.localeCompare(b.sourceMatchId);
}

/**
 * Upserts the competition's schedule from the source's full match list, then
 * inserts fixtures once both teams are known and final results for finished
 * matches. Runs in one transaction behind an advisory lock on the competition,
 * so an initial import and a scheduled run can overlap or retry safely.
 *
 * New matches get the next free number in the competition's block
 * (match_number_base + 1 upwards) in kickoff order; numbers are never reused
 * or renumbered. A schedule row's time, venue and round change only before
 * kickoff. Competitions on api-football have a seeded schedule: their matches
 * are linked to it (by fixture id, then kickoff time), never inserted.
 */
export async function syncCompetitionMatches(
  competition: Competition,
  matches: SourceMatch[]
): Promise<MatchSyncSummary> {
  const summary: MatchSyncSummary = {
    scheduleInserted: 0,
    scheduleUpdated: 0,
    fixturesInserted: 0,
    resultsInserted: 0,
    teamsCreated: [],
  };
  const cid = competition.competition_id;
  const source = competition.data_source;
  const sorted = [...matches].sort(compareMatches);

  await withTransaction(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(${cid}::bigint)`;

    const teams = new TeamResolver(tx, competition);
    await teams.load();

    const schedule = await tx<ScheduleRow[]>`
      SELECT match_number, source_match_id, match_time, round_type, round, venue_name,
             venue_city, matchday, leg, first_leg_match_number
      FROM   match_schedules
      WHERE  competition_id = ${cid}
    `;
    const bySourceId = new Map<string, ScheduleRow>();
    for (const row of schedule) {
      if (row.source_match_id !== null) bySourceId.set(row.source_match_id, row);
    }
    const maxRows = await tx<{ max: number | null }[]>`
      SELECT max(match_number) AS max FROM match_schedules WHERE competition_id = ${cid}
    `;
    let nextMatchNumber = Math.max(maxRows[0]?.max ?? 0, competition.match_number_base) + 1;
    const blockEnd = competition.match_number_base + 9999;
    const now = Date.now();

    for (const m of sorted) {
      let row = bySourceId.get(m.sourceMatchId);
      const firstLeg =
        m.firstLegSourceMatchId !== null
          ? (bySourceId.get(m.firstLegSourceMatchId)?.match_number ?? null)
          : null;

      if (!row && source === 'api-football') {
        row = await linkSeededScheduleRow(tx, competition, m, schedule);
        if (row) bySourceId.set(m.sourceMatchId, row);
      }

      if (!row) {
        if (source === 'api-football') {
          console.warn(`sync: no seeded schedule row for ${source} match ${m.sourceMatchId}`);
          continue;
        }
        if (nextMatchNumber > blockEnd) {
          throw new Error(`sync: match-number block of ${competition.code} is full`);
        }
        const inserted = await tx<ScheduleRow[]>`
          INSERT INTO match_schedules
            (match_number, competition_id, source_match_id, match_time, round_type, round,
             venue_name, venue_city, matchday, leg, first_leg_match_number)
          VALUES
            (${nextMatchNumber}, ${cid}, ${m.sourceMatchId}, ${m.kickoff}::timestamptz,
             ${m.roundType}, ${m.round}, ${m.venueName}, ${m.venueCity}, ${m.matchday},
             ${m.leg}, ${firstLeg})
          RETURNING match_number, source_match_id, match_time, round_type, round, venue_name,
                    venue_city, matchday, leg, first_leg_match_number
        `;
        row = inserted[0];
        if (!row) throw new Error(`sync: schedule insert failed for ${m.sourceMatchId}`);
        nextMatchNumber++;
        bySourceId.set(m.sourceMatchId, row);
        summary.scheduleInserted++;
      } else if (source === 'uefa') {
        const notStarted = row.match_time.getTime() > now;
        const changed =
          row.match_time.getTime() !== new Date(m.kickoff).getTime() ||
          row.venue_name !== m.venueName ||
          row.venue_city !== m.venueCity ||
          row.round !== m.round ||
          row.round_type !== m.roundType ||
          row.matchday !== m.matchday ||
          row.leg !== m.leg;
        if (notStarted && changed) {
          await tx`
            UPDATE match_schedules
            SET    match_time = ${m.kickoff}::timestamptz,
                   venue_name = ${m.venueName},
                   venue_city = ${m.venueCity},
                   round      = ${m.round},
                   round_type = ${m.roundType},
                   matchday   = ${m.matchday},
                   leg        = ${m.leg}
            WHERE  match_number = ${row.match_number}
          `;
          summary.scheduleUpdated++;
        }
        if (row.first_leg_match_number === null && firstLeg !== null) {
          await tx`
            UPDATE match_schedules SET first_leg_match_number = ${firstLeg}
            WHERE  match_number = ${row.match_number}
          `;
          row.first_leg_match_number = firstLeg;
        }
      }

      if (!m.team1 || !m.team2) continue; // placeholder slot (draw not made yet)
      const team1Id = await teams.resolve(m.team1);
      const team2Id = await teams.resolve(m.team2);
      const fixtureId = await ensureFixture(tx, source, m, row.match_number, team1Id, team2Id);
      if (fixtureId === null) continue;
      if (fixtureId.inserted) summary.fixturesInserted++;

      if (m.final) {
        const res = await tx`
          INSERT INTO fixture_results
            (fixture_id, status_short, team1_score, team2_score, team1_penalty, team2_penalty)
          VALUES
            (${fixtureId.id}, ${m.final.status}, ${m.final.team1}, ${m.final.team2},
             ${m.final.team1Penalty}, ${m.final.team2Penalty})
          ON CONFLICT (fixture_id) DO NOTHING
          RETURNING fixture_id
        `;
        if (res.length > 0) summary.resultsInserted++;
      }
    }
    summary.teamsCreated = teams.created;
  });

  return summary;
}

/**
 * Links an api-football match to the seeded World Cup schedule: first through
 * an existing fixture with that id, else by kickoff time among rows that have
 * no fixture yet (the original matching rule). Stores source_match_id on the
 * row so the next run finds it directly.
 */
async function linkSeededScheduleRow(
  tx: Tx,
  competition: Competition,
  m: SourceMatch,
  schedule: ScheduleRow[]
): Promise<ScheduleRow | undefined> {
  const byFixture = await tx<{ match_number: number }[]>`
    SELECT f.match_number
    FROM   fixtures f
    JOIN   match_schedules ms ON ms.match_number = f.match_number
    WHERE  f.source = ${competition.data_source}
      AND  f.api_fixture_id = ${Number(m.sourceMatchId)}
      AND  ms.competition_id = ${competition.competition_id}
  `;
  let matchNumber = byFixture[0]?.match_number;
  if (matchNumber === undefined) {
    const byTime = await tx<{ match_number: number }[]>`
      SELECT ms.match_number
      FROM   match_schedules ms
      WHERE  ms.competition_id = ${competition.competition_id}
        AND  ms.source_match_id IS NULL
        AND  ms.match_time = ${m.kickoff}::timestamptz
        AND  NOT EXISTS (SELECT 1 FROM fixtures f WHERE f.match_number = ms.match_number)
      ORDER BY ms.match_number
      LIMIT 1
    `;
    matchNumber = byTime[0]?.match_number;
  }
  if (matchNumber === undefined) return undefined;
  const row = schedule.find((r) => r.match_number === matchNumber);
  if (row?.source_match_id !== null) return row;
  await tx`
    UPDATE match_schedules SET source_match_id = ${m.sourceMatchId}
    WHERE  match_number = ${matchNumber} AND source_match_id IS NULL
  `;
  row.source_match_id = m.sourceMatchId;
  return row;
}

/**
 * Inserts the fixture for a schedule row once both teams are known. Fixtures
 * are insert-only: if the source later reports different teams, the stored row
 * stays and a warning is logged. Returns null when no fixture can be used.
 */
async function ensureFixture(
  tx: Tx,
  source: SourceName,
  m: SourceMatch,
  matchNumber: number,
  team1Id: string,
  team2Id: string
): Promise<{ id: string; inserted: boolean } | null> {
  const apiFixtureId = Number(m.sourceMatchId);
  const inserted = await tx<{ fixture_id: string }[]>`
    INSERT INTO fixtures (source, api_fixture_id, match_number, team1_id, team2_id)
    VALUES (${source}, ${apiFixtureId}, ${matchNumber}, ${team1Id}, ${team2Id})
    ON CONFLICT DO NOTHING
    RETURNING fixture_id
  `;
  if (inserted[0]) return { id: inserted[0].fixture_id, inserted: true };

  const existing = await tx<
    { fixture_id: string; match_number: number; team1_id: string; team2_id: string }[]
  >`
    SELECT fixture_id, match_number, team1_id, team2_id
    FROM   fixtures
    WHERE  match_number = ${matchNumber}
  `;
  const fx = existing[0];
  if (!fx) {
    console.warn(
      `sync: ${source} match ${m.sourceMatchId} is already stored on another match number; skipped`
    );
    return null;
  }
  if (fx.team1_id !== team1Id || fx.team2_id !== team2Id) {
    console.warn(
      `sync: match ${String(matchNumber)} (${source} ${m.sourceMatchId}) teams changed on the ` +
        `source; leaving stored teams unchanged`
    );
  }
  return { id: fx.fixture_id, inserted: false };
}

// ---------------------------------------------------------------------------
// Standings
// ---------------------------------------------------------------------------

/**
 * Upserts the competition's standings rows. Rows are only rewritten when a
 * value changed, so unchanged refreshes are no-ops. Returns rows written.
 */
export async function syncCompetitionStandings(
  competition: Competition,
  standings: SourceStanding[]
): Promise<{ updated: number; teamsCreated: SourceTeam[] }> {
  let updated = 0;
  let teamsCreated: SourceTeam[] = [];
  await withTransaction(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(${competition.competition_id}::bigint)`;
    const teams = new TeamResolver(tx, competition);
    await teams.load();
    for (const s of standings) {
      const teamId = await teams.resolve(s.team, s.groupName);
      const rows = await tx`
        INSERT INTO team_standings
          (competition_id, team_id, rank, played, win, draw, lose, goals_for, goals_against,
           goals_diff, points, last_updated)
        VALUES
          (${competition.competition_id}, ${teamId}, ${s.rank}, ${s.played}, ${s.win}, ${s.draw},
           ${s.lose}, ${s.goalsFor}, ${s.goalsAgainst}, ${s.goalsDiff}, ${s.points}, now())
        ON CONFLICT (competition_id, team_id) DO UPDATE
          SET rank          = EXCLUDED.rank,
              played        = EXCLUDED.played,
              win           = EXCLUDED.win,
              draw          = EXCLUDED.draw,
              lose          = EXCLUDED.lose,
              goals_for     = EXCLUDED.goals_for,
              goals_against = EXCLUDED.goals_against,
              goals_diff    = EXCLUDED.goals_diff,
              points        = EXCLUDED.points,
              last_updated  = EXCLUDED.last_updated
          WHERE (team_standings.rank, team_standings.played, team_standings.win,
                 team_standings.draw, team_standings.lose, team_standings.goals_for,
                 team_standings.goals_against, team_standings.goals_diff, team_standings.points)
                IS DISTINCT FROM
                (EXCLUDED.rank, EXCLUDED.played, EXCLUDED.win, EXCLUDED.draw, EXCLUDED.lose,
                 EXCLUDED.goals_for, EXCLUDED.goals_against, EXCLUDED.goals_diff, EXCLUDED.points)
        RETURNING team_id
      `;
      if (rows.length > 0) updated++;
    }
    teamsCreated = teams.created;
  });
  return { updated, teamsCreated };
}
