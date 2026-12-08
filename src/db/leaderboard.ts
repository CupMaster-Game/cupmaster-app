import { makeSmartCached } from '../utils/smart-cache.ts';
import { fetchEarnedLeaderboard, type EarnedLeaderboardEntry } from './earnings.ts';

// The leaderboard ranks players by earned G$ in the active earnings
// tournament (see earnings.ts). There are no separate points any more.
export type LeaderboardEntry = EarnedLeaderboardEntry;

// Shared, auto-refreshing cache. Used by /leaderboard for the top-N + my-rank
// view and by /user to attach the signed-in user's global_rank without a
// second query. `active` and `overall` are the same list: the earnings
// tournament never ends. The backup name changed with the G$ release so a
// backup in the old points format is never served.
export const getCachedLeaderboards = makeSmartCached(
  async () => {
    const leaderboard = await fetchEarnedLeaderboard();
    return { active: leaderboard, overall: leaderboard };
  },
  { cacheSeconds: 10, autoRefresh: true, fileBackupName: 'leaderboard-earned' }
);
