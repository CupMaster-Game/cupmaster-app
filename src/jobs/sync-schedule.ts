import { syncCompetitionMatches, type MatchSyncSummary } from '../db/competition-sync.ts';
import {
  getCurrentCompetition,
  isCompetitionActive,
  type Competition,
} from '../db/competitions.ts';
import { hasKickoffWithin } from '../db/fixtures.ts';
import { sourceFor } from '../sources/index.ts';

// Run cadence — index.ts schedules this with maintainAsyncJob. Each tick only
// decides whether a sync is due: every 30 minutes on match days, every 6 hours
// otherwise. It keeps running all season, because knockout matches appear only
// after each draw, when the database may hold no upcoming match at all.
export const SYNC_SCHEDULE_INTERVAL_MS = 5 * 60 * 1000;
const MATCH_DAY_EVERY_MS = 30 * 60 * 1000;
const OFF_DAY_EVERY_MS = 6 * 60 * 60 * 1000;

const lastSyncAt = new Map<string, number>();

/** Fetches the competition's full season and writes it (see syncCompetitionMatches). */
export async function syncSchedule(competition: Competition): Promise<MatchSyncSummary> {
  const matches = await sourceFor(competition).fetchMatches();
  const summary = await syncCompetitionMatches(competition, matches);
  const changes = [
    summary.scheduleInserted && `${String(summary.scheduleInserted)} schedule rows added`,
    summary.scheduleUpdated && `${String(summary.scheduleUpdated)} schedule rows updated`,
    summary.fixturesInserted && `${String(summary.fixturesInserted)} fixtures added`,
    summary.resultsInserted && `${String(summary.resultsInserted)} results recorded`,
    summary.teamsCreated.length && `${String(summary.teamsCreated.length)} teams added`,
  ].filter(Boolean);
  if (changes.length > 0) {
    console.log(`sync-schedule ${competition.code}: ${changes.join(', ')}`);
  }
  return summary;
}

/**
 * Upserts the current competition's schedule by source match id, inserts
 * fixtures once both teams are known, and records final results of finished
 * matches (so predictions are scored within 30 minutes even if live polling
 * slips). Stops one day after the competition's final.
 */
export async function runSyncScheduleJob(): Promise<void> {
  const competition = await getCurrentCompetition();
  if (!competition || !isCompetitionActive(competition)) return;

  const last = lastSyncAt.get(competition.competition_id) ?? 0;
  const matchDay = await hasKickoffWithin(competition.competition_id, '6 hours', '24 hours');
  const every = matchDay ? MATCH_DAY_EVERY_MS : OFF_DAY_EVERY_MS;
  if (Date.now() - last < every) return;

  // Mark the attempt first: a failing feed is retried on the normal cadence,
  // not every tick.
  lastSyncAt.set(competition.competition_id, Date.now());
  await syncSchedule(competition);
}
