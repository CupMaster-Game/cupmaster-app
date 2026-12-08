import { Hono } from 'hono';
import {
  getCachedCompetitionTeams,
  getCurrentCompetition,
  toCompetitionView,
} from '../../db/competitions.ts';

/**
 * GET /competitions/current — the competition the Fixtures and Standings pages
 * show (code, name, format, team type, offered prediction types, dates).
 * GET /competitions/current/teams — its teams, with their group (null in a
 * single league table), for the Standings page.
 */
export const competitionsRoutes = new Hono()
  .get('/current', async (c) => {
    const competition = await getCurrentCompetition();
    if (!competition) return c.json({ error: 'No competition is running' }, 404);
    return c.json({ competition: toCompetitionView(competition) });
  })
  .get('/current/teams', async (c) => {
    const competition = await getCurrentCompetition();
    const teams = competition
      ? ((await getCachedCompetitionTeams(competition.competition_id)) ?? [])
      : [];
    return c.json({ teams });
  });
