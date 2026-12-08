import type { ApiFixture, MatchOutcome } from '@/types';

/**
 * A single knockout match (the UCL final, any World Cup knockout match) always
 * has a winner: a level score is settled by its penalty shootout. A leg of a
 * two-legged tie has no such rule — its shootout decides the tie, not the
 * match — so a level second leg is a draw.
 */
export function isSingleKnockoutMatch(f: ApiFixture): boolean {
  return f.round_type === 'knockout' && f.leg === null;
}

/**
 * Outcome of a finished match, the way UEFA records it: the score at the final
 * whistle, extra time included. Penalties decide a level match only when it is
 * a single match (leg === null). Mirrors processFinishedMatchPredictions on the
 * backend. null while the match isn't finished.
 */
export function actualOutcome(f: ApiFixture): MatchOutcome | null {
  if (f.status !== 'finished' || f.team1_score === null || f.team2_score === null) return null;
  if (f.team1_score > f.team2_score) return 'team1';
  if (f.team1_score < f.team2_score) return 'team2';
  if (
    f.leg === null &&
    f.team1_penalty !== null &&
    f.team2_penalty !== null &&
    f.team1_penalty !== f.team2_penalty
  ) {
    return f.team1_penalty > f.team2_penalty ? 'team1' : 'team2';
  }
  return 'draw';
}

function ordinalLeg(leg: number): string {
  return leg === 1 ? '1st leg' : '2nd leg';
}

// Compact round names for the match card ("Knockout Round Play-Offs" →
// "Play-offs", "Quarter-finals" → "Quarter-final").
function shortRound(round: string): string {
  if (/play-?off/i.test(round)) return 'Play-offs';
  if (/^quarter-?finals?$/i.test(round)) return 'Quarter-final';
  if (/^semi-?finals?$/i.test(round)) return 'Semi-final';
  return round;
}

/**
 * Short round label for a match card: "Matchday 6", "Round of 16 · 1st leg",
 * "Final". null for World Cup group matches, which show their group instead.
 */
export function roundLabel(f: ApiFixture): string | null {
  if (f.round_type === 'group') return null;
  if (f.round_type === 'league') {
    return f.matchday !== null ? `Matchday ${String(f.matchday)}` : f.round;
  }
  return f.leg !== null ? `${shortRound(f.round)} · ${ordinalLeg(f.leg)}` : shortRound(f.round);
}

/** "agg 3–2" on a second leg once both legs have a score; null otherwise. */
export function aggregateLabel(f: ApiFixture): string | null {
  if (f.leg !== 2 || f.team1_aggregate === null || f.team2_aggregate === null) return null;
  return `agg ${String(f.team1_aggregate)}–${String(f.team2_aggregate)}`;
}
