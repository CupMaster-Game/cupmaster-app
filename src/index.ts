import { flushIngameActions } from './db/game-plays.ts';
import {
  FETCH_LIVE_RESULTS_INTERVAL_MS,
  runFetchLiveResultsJob,
} from './jobs/fetch-live-results.ts';
import { FETCH_STANDINGS_INTERVAL_MS, runFetchStandingsJob } from './jobs/fetch-standings.ts';
import {
  PROCESS_PREDICTIONS_INTERVAL_MS,
  runProcessPredictionsJob,
} from './jobs/process-predictions.ts';
import {
  PROCESS_TOURNAMENT_INTERVAL_MS,
  runProcessTournamentJob,
} from './jobs/process-tournament.ts';
import { runSyncClaimsJob, SYNC_CLAIMS_INTERVAL_MS } from './jobs/sync-claims.ts';
import { runSyncDepositsJob, SYNC_DEPOSITS_INTERVAL_MS } from './jobs/sync-deposits.ts';
import { runSyncPurchasesJob, SYNC_PURCHASES_INTERVAL_MS } from './jobs/sync-purchases.ts';
import { runSyncScheduleJob, SYNC_SCHEDULE_INTERVAL_MS } from './jobs/sync-schedule.ts';
import { maintainAsyncJob } from './utils/index.ts';
import { startWebServer } from './webserver/index.ts';

maintainAsyncJob(flushIngameActions, 1_000).catch((err: unknown) => {
  console.error('flush ingame events error:', err);
  process.exit(1);
});

maintainAsyncJob(runProcessTournamentJob, PROCESS_TOURNAMENT_INTERVAL_MS).catch((err: unknown) => {
  console.error('Process tournament job error:', err);
  process.exit(1);
});

maintainAsyncJob(runSyncPurchasesJob, SYNC_PURCHASES_INTERVAL_MS).catch((err: unknown) => {
  console.error('Sync purchases job error:', err);
  process.exit(1);
});

maintainAsyncJob(runSyncClaimsJob, SYNC_CLAIMS_INTERVAL_MS).catch((err: unknown) => {
  console.error('Sync claims job error:', err);
  process.exit(1);
});

maintainAsyncJob(runSyncDepositsJob, SYNC_DEPOSITS_INTERVAL_MS).catch((err: unknown) => {
  console.error('Sync deposits job error:', err);
  process.exit(1);
});

// Football jobs. Each reads the current competition (src/db/competitions.ts)
// and uses its data-source adapter; all stop one day after its final.
maintainAsyncJob(runSyncScheduleJob, SYNC_SCHEDULE_INTERVAL_MS).catch((err: unknown) => {
  console.error('Sync schedule job error:', err);
  process.exit(1);
});

maintainAsyncJob(runFetchLiveResultsJob, FETCH_LIVE_RESULTS_INTERVAL_MS).catch((err: unknown) => {
  console.error('Fetch live results job error:', err);
  process.exit(1);
});

maintainAsyncJob(runFetchStandingsJob, FETCH_STANDINGS_INTERVAL_MS).catch((err: unknown) => {
  console.error('Fetch standings job error:', err);
  process.exit(1);
});

maintainAsyncJob(runProcessPredictionsJob, PROCESS_PREDICTIONS_INTERVAL_MS).catch(
  (err: unknown) => {
    console.error('Process predictions job error:', err);
    process.exit(1);
  }
);

startWebServer().catch((err: unknown) => {
  console.error('webserver error:', err);
  process.exit(1);
});
