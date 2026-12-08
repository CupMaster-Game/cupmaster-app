import { getCurrentCompetition, isCompetitionActive } from '../db/competitions.ts';
import {
  getLiveCandidateFixtures,
  insertFixtureResultIfAbsent,
  upsertLiveResultIfChanged,
} from '../db/fixtures.ts';
import { sourceFor } from '../sources/index.ts';

// Run cadence — index.ts schedules this with maintainAsyncJob. Runs every
// minute, but returns immediately (no API call) when no match is in the live
// window, so off-match-day minutes are nearly free.
export const FETCH_LIVE_RESULTS_INTERVAL_MS = 60 * 1000;

// A match this long past kickoff without a final result gets a warning, so a
// missing result is spotted the same evening (scripts/insert-match-result.ts
// fills it in by hand).
const OVERDUE_AFTER_MS = 3 * 60 * 60 * 1000;
const warnedOverdue = new Set<string>();

/**
 * Polls the current competition's source for the score/status of every
 * fixture in the live window (±4h of kickoff, not yet finalised). For each one
 * it refreshes the `fixture_live_results` row when the data changed, and writes
 * the final `fixture_results` row once the match is over. When no fixture is in
 * the window the job skips the source call entirely.
 */
export async function runFetchLiveResultsJob(): Promise<void> {
  const competition = await getCurrentCompetition();
  if (!competition || !isCompetitionActive(competition)) return;

  const candidates = await getLiveCandidateFixtures(competition.competition_id);
  if (candidates.length === 0) return; // no live (or about-to-start) match → skip

  const bySourceId = new Map(candidates.map((c) => [String(c.api_fixture_id), c]));
  const matches = await sourceFor(competition).fetchMatchesByIds([...bySourceId.keys()]);
  const finished = new Set<string>();

  for (const m of matches) {
    const candidate = bySourceId.get(m.sourceMatchId);
    if (!candidate) continue;

    if (m.live) {
      const changed = await upsertLiveResultIfChanged(
        candidate.fixture_id,
        m.live.status,
        m.live.team1,
        m.live.team2
      );
      if (changed) {
        console.log(
          `fetch-live-results: match ${String(candidate.match_number)} ${m.live.status} ` +
            `${String(m.live.team1)}-${String(m.live.team2)}`
        );
      }
    }

    if (m.final) {
      finished.add(m.sourceMatchId);
      const { status, team1, team2, team1Penalty, team2Penalty } = m.final;
      const inserted = await insertFixtureResultIfAbsent(
        candidate.fixture_id,
        status,
        team1,
        team2,
        team1Penalty,
        team2Penalty
      );
      if (inserted) {
        const pens =
          team1Penalty !== null && team2Penalty !== null
            ? ` (pens ${String(team1Penalty)}-${String(team2Penalty)})`
            : '';
        console.log(
          `fetch-live-results: match ${String(candidate.match_number)} FINAL ${status} ` +
            `${String(team1)}-${String(team2)}${pens}`
        );
      }
    }
  }

  const now = Date.now();
  for (const c of candidates) {
    if (finished.has(String(c.api_fixture_id)) || warnedOverdue.has(c.fixture_id)) continue;
    if (now - c.match_time.getTime() > OVERDUE_AFTER_MS) {
      warnedOverdue.add(c.fixture_id);
      console.warn(
        `fetch-live-results: WARNING match ${String(c.match_number)} (${competition.code}) is ` +
          `over 3h past kickoff without a final result; check the source or run ` +
          `scripts/insert-match-result.ts`
      );
    }
  }
}
