import { Hono } from 'hono';
import { getCurrentCompetition } from '../../db/competitions.ts';
import { getCachedStandings } from '../../db/standings.ts';

/**
 * GET /standings — current standings of the current competition, one entry per
 * team, ordered by group then rank (`group_name` is null for a single league
 * table). Refreshed by the fetch-standings job after matches finish. Teams with
 * no played matches yet simply won't appear here.
 */
export const standingsRoutes = new Hono().get('/', async (c) => {
  const competition = await getCurrentCompetition();
  const standings = competition
    ? ((await getCachedStandings(competition.competition_id)) ?? [])
    : [];
  return c.json({ standings });
});
