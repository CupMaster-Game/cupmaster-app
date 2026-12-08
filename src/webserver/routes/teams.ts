import { Hono } from 'hono';
import { getCachedTeams } from '../../db/teams.ts';

/**
 * GET /teams — public list of national teams, used by the sign-up and profile
 * flag pickers. The `logo` field is a file name the client renders as the
 * team's flag image. Teams of the current competition (clubs included) are
 * served by GET /competitions/current/teams.
 */
export const teamsRoutes = new Hono().get('/', async (c) => {
  const teams = (await getCachedTeams()) ?? [];
  return c.json({ teams });
});
