// A competition's football data source. Each competition names its source in
// `competitions.data_source`; jobs call the matching adapter (see ./index.ts) and
// never talk to a provider directly. All provider-specific mapping lives in the
// adapter, so switching provider means writing one module.

export type SourceName = 'api-football' | 'uefa';

export type LiveStatus = 'NS' | '1H' | 'HT' | '2H' | 'ET' | 'P' | 'FT';
export type FinalStatus = 'FT' | 'AET' | 'PEN';

export interface SourceTeam {
  sourceTeamId: number;
  name: string;
  code: string; // 3-letter country / club code
  logoUrl: string | null; // remote crest, downloaded once at seed time
}

export interface SourceMatch {
  sourceMatchId: string;
  kickoff: string; // ISO UTC
  roundType: 'group' | 'league' | 'knockout';
  round: string; // 'League Phase - Matchday 6', 'Round of 16', ...
  matchday: number | null;
  leg: 1 | 2 | null;
  firstLegSourceMatchId: string | null;
  venueName: string;
  venueCity: string;
  // team1 = home team on the source; null while the slot is a placeholder.
  team1: SourceTeam | null;
  team2: SourceTeam | null;
  // Present from kickoff (and on finished matches as 'FT').
  live: { status: LiveStatus; team1: number; team2: number } | null;
  // Present once the match is over. Scores include extra time.
  final: {
    status: FinalStatus;
    team1: number;
    team2: number;
    team1Penalty: number | null;
    team2Penalty: number | null;
  } | null;
}

export interface SourceStanding {
  team: SourceTeam;
  groupName: string | null; // null for a single league table
  rank: number;
  played: number;
  win: number;
  draw: number;
  lose: number;
  goalsFor: number;
  goalsAgainst: number;
  goalsDiff: number;
  points: number;
}

export interface CompetitionSource {
  readonly name: SourceName;
  /** Whole season, placeholders included. */
  fetchMatches(): Promise<SourceMatch[]>;
  /** Live polling. */
  fetchMatchesByIds(ids: string[]): Promise<SourceMatch[]>;
  fetchStandings(): Promise<SourceStanding[]>;
}

/** Thrown when a source response doesn't match the expected shape. */
export class SourceValidationError extends Error {
  constructor(source: SourceName, endpoint: string, detail: string) {
    super(`${source} ${endpoint}: unexpected response shape: ${detail}`);
    this.name = 'SourceValidationError';
  }
}
