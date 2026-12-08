import { Hono } from 'hono';
import { getCurrentCompetition } from '../../db/competitions.ts';
import { getCachedFixtures } from '../../db/fixtures.ts';

/**
 * GET /fixtures — combined view over match_schedules + fixtures +
 * fixture_results + fixture_live_results for the current competition. Returns
 * every scheduled match (teams may be null until the fixture row is created)
 * with a derived status of 'scheduled' | 'live' | 'finished'.
 */
export const fixturesRoutes = new Hono().get('/', async (c) => {
  const competition = await getCurrentCompetition();
  const fixtures = competition ? ((await getCachedFixtures(competition.competition_id)) ?? []) : [];
  return c.json({ fixtures });
});
