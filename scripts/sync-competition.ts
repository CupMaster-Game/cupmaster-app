/**
 * Loads (or refreshes) a competition from its data source: teams and their
 * memberships, the schedule, fixtures, final results and standings — the same
 * work the sync-schedule and fetch-standings jobs do, for any competition code
 * (not only the current one). Also downloads club crests that are missing from
 * src/frontend/public/assets/team-logos/ (rebuild the frontend afterwards).
 *
 * Safe to re-run: schedule rows are matched by source match id and never
 * renumbered, and every insert is idempotent.
 *
 * Run:
 *   node --experimental-strip-types scripts/sync-competition.ts ucl-2026-27
 *   node --experimental-strip-types scripts/sync-competition.ts ucl-2026-27 --no-crests
 *
 * Requires env: DATABASE_URL (see src/config.ts).
 */

import { access, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  logoFileFor,
  syncCompetitionMatches,
  syncCompetitionStandings,
} from '../src/db/competition-sync.ts';
import { getCompetitionByCode } from '../src/db/competitions.ts';
import { sql } from '../src/db/index.ts';
import { sourceFor } from '../src/sources/index.ts';
import type { SourceTeam } from '../src/sources/types.ts';

const LOGO_DIR = resolve(import.meta.dirname, '../src/frontend/public/assets/team-logos');
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function downloadCrests(source: 'uefa' | 'api-football', teams: SourceTeam[]): Promise<void> {
  await mkdir(LOGO_DIR, { recursive: true });
  let saved = 0;
  const failed: string[] = [];
  for (const team of teams) {
    const file = join(LOGO_DIR, logoFileFor(source, team.sourceTeamId));
    if (await fileExists(file)) continue;
    if (!team.logoUrl) {
      failed.push(`${team.name} (no crest URL)`);
      continue;
    }
    try {
      const res = await fetch(team.logoUrl, {
        headers: { 'user-agent': USER_AGENT, accept: 'image/png,image/*' },
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`HTTP ${String(res.status)}`);
      await writeFile(file, Buffer.from(await res.arrayBuffer()));
      saved++;
    } catch (err) {
      failed.push(`${team.name} (${err instanceof Error ? err.message : String(err)})`);
    }
  }
  console.log(`crests: ${String(saved)} downloaded to ${LOGO_DIR}`);
  if (failed.length > 0) {
    console.warn(
      `crests: ${String(failed.length)} not downloaded (the app shows a placeholder): ${failed.join(', ')}`
    );
  }
}

async function main(): Promise<void> {
  const code = process.argv[2];
  const withCrests = !process.argv.includes('--no-crests');
  if (!code) {
    console.error('usage: sync-competition.ts <competition code> [--no-crests]');
    process.exit(1);
  }
  try {
    const competition = await getCompetitionByCode(code);
    if (!competition) throw new Error(`no competitions row with code ${code}`);
    const source = sourceFor(competition);

    console.log(`[1/3] Fetching matches of ${competition.name} from ${source.name}...`);
    const matches = await source.fetchMatches();
    const summary = await syncCompetitionMatches(competition, matches);
    console.log(
      `        -> ${String(matches.length)} matches: ${String(summary.scheduleInserted)} schedule rows added, ` +
        `${String(summary.scheduleUpdated)} updated, ${String(summary.fixturesInserted)} fixtures, ` +
        `${String(summary.resultsInserted)} results, ${String(summary.teamsCreated.length)} new teams`
    );

    console.log('[2/3] Fetching standings...');
    const standings = await source.fetchStandings();
    const { updated } = await syncCompetitionStandings(competition, standings);
    console.log(`        -> ${String(standings.length)} rows, ${String(updated)} written`);

    if (withCrests) {
      console.log('[3/3] Downloading missing crests...');
      const teams = new Map<number, SourceTeam>();
      for (const m of matches) {
        for (const t of [m.team1, m.team2]) if (t) teams.set(t.sourceTeamId, t);
      }
      for (const s of standings) teams.set(s.team.sourceTeamId, s.team);
      await downloadCrests(competition.data_source, [...teams.values()]);
    } else {
      console.log('[3/3] Crests skipped (--no-crests)');
    }

    const counts = await sql<{ teams: number; standings: number; matches: number }[]>`
      SELECT (SELECT count(*) FROM competition_teams WHERE competition_id = ${competition.competition_id})::int AS teams,
             (SELECT count(*) FROM team_standings    WHERE competition_id = ${competition.competition_id})::int AS standings,
             (SELECT count(*) FROM match_schedules   WHERE competition_id = ${competition.competition_id})::int AS matches
    `;
    const c = counts[0];
    if (c) {
      console.log(
        `\n${competition.code}: ${String(c.teams)} teams, ${String(c.standings)} standings rows, ` +
          `${String(c.matches)} matches`
      );
    }
  } finally {
    await sql.end();
  }
}

main().catch((err: unknown) => {
  console.error('sync-competition: failed', err);
  process.exit(1);
});
