import { syncCompetitionStandings } from '../db/competition-sync.ts';
import {
  getCurrentCompetition,
  isCompetitionActive,
  type Competition,
} from '../db/competitions.ts';
import { hasRecentlyFinishedMatch } from '../db/standings.ts';
import { sourceFor } from '../sources/index.ts';

// Run cadence — index.ts schedules this with maintainAsyncJob. Runs every 5
// minutes, but returns immediately (no source call) unless a match of the
// current competition finished within the last hour, so off-match-day cycles
// are nearly free.
export const FETCH_STANDINGS_INTERVAL_MS = 5 * 60 * 1000;

// Slightly wider than the run interval so we never miss a result that landed
// between cycles.
const RECENTLY_FINISHED_INTERVAL = '1 hour';

/** Fetches the competition's standings from its source and upserts them. */
export async function syncStandings(competition: Competition): Promise<number> {
  const standings = await sourceFor(competition).fetchStandings();
  const { updated } = await syncCompetitionStandings(competition, standings);
  if (updated > 0) {
    console.log(`fetch-standings ${competition.code}: ${String(updated)} standings rows updated`);
  }
  return updated;
}

/**
 * Refreshes the current competition's standings. Skips the source call unless
 * one of its matches finished in the last hour (standings only change then).
 */
export async function runFetchStandingsJob(): Promise<void> {
  const competition = await getCurrentCompetition();
  if (!competition || !isCompetitionActive(competition)) return;
  if (!(await hasRecentlyFinishedMatch(RECENTLY_FINISHED_INTERVAL, competition.competition_id))) {
    return; // nothing finished recently → standings unchanged, skip
  }
  await syncStandings(competition);
}
