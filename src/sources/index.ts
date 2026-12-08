import type { Competition } from '../db/competitions.ts';
import { createApiFootballSource } from './api-football.ts';
import type { CompetitionSource } from './types.ts';
import { createUefaSource } from './uefa.ts';

/** The data-source adapter for a competition (`competitions.data_source`). */
export function sourceFor(competition: Competition): CompetitionSource {
  switch (competition.data_source) {
    case 'uefa':
      return createUefaSource(competition.source_competition_id, competition.source_season);
    case 'api-football':
      return createApiFootballSource(competition.source_competition_id, competition.source_season);
  }
}
