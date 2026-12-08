import type { Competition } from './competitions.ts';
import { createGamePlay, getActiveTournament, insertGameAction } from './game-plays.ts';
import { sql, withTransaction } from './index.ts';

// Game type IDs for predictions
const GAME_TYPE_MATCH_PREDICTION = 201 as const;
const GAME_TYPE_GROUP_PREDICTION = 202 as const;
const GAME_TYPE_KNOCKOUT_PREDICTION = 203 as const;

// Points awarded on submit for each prediction type.
const POINTS_BY_GAME_TYPE: Record<201 | 202 | 203, number> = {
  [GAME_TYPE_MATCH_PREDICTION]: 10,
  [GAME_TYPE_GROUP_PREDICTION]: 350,
  [GAME_TYPE_KNOCKOUT_PREDICTION]: 350,
};

// Result-scoring rewards (awarded when predictions are resolved against actual
// results). Match predictions use an inline 30 in processFinishedMatchPredictions.
const POINTS_PER_CORRECT_STANDING = 30; // group: per correctly placed team
const POINTS_PER_CORRECT_KNOCKOUT_MATCH = 30; // knockout: per correct match winner
const POINTS_FOR_CORRECT_CHAMPION = 100; // knockout: bonus for the correct champion

export type MatchOutcome = 'team1' | 'team2' | 'draw';

export interface MatchPredictionData {
  match_number: number;
  result: MatchOutcome;
}

export interface GroupStanding {
  group_name: string;
  ordered_teams: string[];
}

export interface GroupPredictionData {
  standings: GroupStanding[];
}

export interface KnockoutMatchResult {
  match_number: number;
  winner_team_id: string;
}

export interface KnockoutPredictionData {
  match_results: KnockoutMatchResult[];
}

export type PredictionPayload =
  | { type: 'match_prediction'; data: MatchPredictionData }
  | { type: 'group_prediction'; data: GroupPredictionData }
  | { type: 'knockout_bracket_prediction'; data: KnockoutPredictionData };

export type SubmitPredictionError =
  | 'duplicate_prediction'
  | 'not_enough_energy'
  | 'no_existing_prediction'
  | 'match_started';

export type SubmitPredictionOutcome =
  | { ok: true; game_play_id: string }
  | { ok: false; error: SubmitPredictionError };

function gameTypeFor(payload: PredictionPayload): 201 | 202 | 203 {
  switch (payload.type) {
    case 'match_prediction':
      return GAME_TYPE_MATCH_PREDICTION;
    case 'group_prediction':
      return GAME_TYPE_GROUP_PREDICTION;
    case 'knockout_bracket_prediction':
      return GAME_TYPE_KNOCKOUT_PREDICTION;
  }
}

/**
 * Finds an existing prediction game_play for a user. For match_prediction,
 * matchNumber must be provided and we look up by intval on the action row.
 * For group/knockout, there is at most one game_play per user.
 */
async function findExistingPredictionGamePlay(
  userId: string,
  gameType: 201 | 202 | 203,
  matchNumber: number | null
): Promise<string | null> {
  if (gameType === GAME_TYPE_MATCH_PREDICTION) {
    if (matchNumber === null) return null;
    const rows = await sql<{ game_play_id: string }[]>`
      SELECT gp.game_play_id
      FROM   game_plays gp
      JOIN   game_actions ga ON ga.game_play_id = gp.game_play_id
      WHERE  gp.user_id    = ${userId}
        AND  gp.game_type  = ${gameType}
        AND  ga.action_type = 'submit_prediction'
        AND  ga.intval     = ${matchNumber}
      ORDER BY gp.game_play_id DESC
      LIMIT 1
    `;
    return rows[0]?.game_play_id ?? null;
  }
  const rows = await sql<{ game_play_id: string }[]>`
    SELECT game_play_id
    FROM   game_plays
    WHERE  user_id   = ${userId}
      AND  game_type = ${gameType}
    ORDER BY game_play_id DESC
    LIMIT 1
  `;
  return rows[0]?.game_play_id ?? null;
}

/**
 * Returns true once a match's scheduled kickoff time has passed. Predictions
 * (and prediction changes) are locked from this point on. Unknown match numbers
 * and matches of another competition are treated as started (fail closed) so
 * we never accept a prediction for a match we can't validate.
 */
async function hasMatchStarted(matchNumber: number, competitionId: string): Promise<boolean> {
  const rows = await sql<{ started: boolean }[]>`
    SELECT match_time <= now() OR competition_id <> ${competitionId} AS started
    FROM   match_schedules
    WHERE  match_number = ${matchNumber}
  `;
  return rows[0]?.started ?? true;
}

/**
 * Submits a prediction by creating a new game_play (decrements energy when
 * game_type has a non-zero energy cost) and inserting the submit_prediction
 * game_action atomically. Errors if a prediction already exists for the same
 * scope.
 */
export async function submitPrediction(
  userId: string,
  payload: PredictionPayload,
  ipAddress: string | null,
  competitionId: string
): Promise<SubmitPredictionOutcome> {
  const gameType = gameTypeFor(payload);
  const matchNumber = payload.type === 'match_prediction' ? payload.data.match_number : null;

  if (matchNumber !== null && (await hasMatchStarted(matchNumber, competitionId))) {
    return { ok: false, error: 'match_started' };
  }

  const existing = await findExistingPredictionGamePlay(userId, gameType, matchNumber);
  if (existing !== null) {
    return { ok: false, error: 'duplicate_prediction' };
  }

  const tournamentId = await getActiveTournament();

  const points = POINTS_BY_GAME_TYPE[gameType];

  const result = await withTransaction(async (tx) => {
    const created = await createGamePlay(tx, userId, gameType, tournamentId, ipAddress);
    if (!created) return null;

    await insertGameAction(
      tx,
      created.game_play_id,
      'submit_prediction',
      matchNumber,
      null,
      payload.data as unknown as Record<string, unknown>
    );

    await tx`
      UPDATE user_numbers
      SET    total_score = total_score + ${points}
      WHERE  user_id   = ${userId}
        AND  game_type = ${gameType}
    `;

    return created;
  });

  if (!result) {
    return { ok: false, error: 'not_enough_energy' };
  }

  return { ok: true, game_play_id: result.game_play_id };
}

/**
 * Updates an existing prediction by appending a new submit_prediction
 * game_action to the existing game_play. No energy is consumed and no new
 * game_play is created. Errors if no existing prediction is found.
 */
export async function submitPredictionChange(
  userId: string,
  payload: PredictionPayload,
  competitionId: string
): Promise<SubmitPredictionOutcome> {
  const gameType = gameTypeFor(payload);
  const matchNumber = payload.type === 'match_prediction' ? payload.data.match_number : null;

  if (matchNumber !== null && (await hasMatchStarted(matchNumber, competitionId))) {
    return { ok: false, error: 'match_started' };
  }

  const gamePlayId = await findExistingPredictionGamePlay(userId, gameType, matchNumber);
  if (gamePlayId === null) {
    return { ok: false, error: 'no_existing_prediction' };
  }

  await withTransaction(async (tx) => {
    await insertGameAction(
      tx,
      gamePlayId,
      'submit_prediction',
      matchNumber,
      null,
      payload.data as unknown as Record<string, unknown>
    );
  });

  return { ok: true, game_play_id: gamePlayId };
}

// ---------------------------------------------------------------------------
// Result processing (background job)
// ---------------------------------------------------------------------------

/**
 * Resolves match predictions whose match has finished. For every match_prediction
 * (game_type 201) game_play that has no result yet and whose predicted match now
 * has a fixture_results row, this:
 *   - derives the actual outcome (team1 / team2 / draw) from the final score,
 *     extra time included. A level score is settled by its penalty shootout only
 *     on single matches (match_schedules.leg IS NULL: every World Cup match and
 *     the UCL final); a two-legged tie's match level after extra time is a draw,
 *     the way UEFA records it,
 *   - inserts a game_play_results row scoring 30 for a correct prediction, 0 otherwise,
 *   - bumps the user's user_numbers.total_score by the awarded score.
 *
 * All of it runs in a single statement so the result insert and the score bump
 * stay atomic, and the ON CONFLICT guard keeps re-runs idempotent. Returns the
 * number of predictions newly resolved.
 */
export async function processFinishedMatchPredictions(): Promise<number> {
  const rows = await sql<{ processed: number }[]>`
    WITH finished AS (
      -- Finished matches and their actual outcome. A single match (leg IS NULL)
      -- level after extra time is decided by its penalty shootout; a leg of a
      -- two-legged tie is not (its shootout decides the tie, not the match).
      SELECT f.match_number,
             CASE
               WHEN fr.team1_score > fr.team2_score THEN 'team1'
               WHEN fr.team1_score < fr.team2_score THEN 'team2'
               WHEN ms.leg IS NULL
                    AND fr.team1_penalty IS NOT NULL AND fr.team2_penalty IS NOT NULL
                    AND fr.team1_penalty > fr.team2_penalty THEN 'team1'
               WHEN ms.leg IS NULL
                    AND fr.team1_penalty IS NOT NULL AND fr.team2_penalty IS NOT NULL
                    AND fr.team1_penalty < fr.team2_penalty THEN 'team2'
               ELSE 'draw'
             END AS actual
      FROM   fixture_results fr
      JOIN   fixtures f         ON f.fixture_id    = fr.fixture_id
      JOIN   match_schedules ms ON ms.match_number = f.match_number
    ),
    candidate AS (
      SELECT DISTINCT ON (gp.game_play_id)
             gp.game_play_id,
             gp.user_id,
             fin.actual,
             ga.extra_data->>'result' AS predicted
      FROM   finished fin
      JOIN   game_actions ga
             ON ga.intval = fin.match_number
            AND ga.action_type = 'submit_prediction'
      JOIN   game_plays gp
             ON gp.game_play_id = ga.game_play_id
            AND gp.game_type = ${GAME_TYPE_MATCH_PREDICTION}
      WHERE  NOT EXISTS (
               SELECT 1 FROM game_play_results r
               WHERE  r.game_play_id = gp.game_play_id
             )
      ORDER BY gp.game_play_id, ga.game_action_id DESC
    ),
    scored AS (
      SELECT game_play_id,
             user_id,
             CASE WHEN predicted = actual THEN 30 ELSE 0 END AS score
      FROM   candidate
    ),
    inserted AS (
      INSERT INTO game_play_results (game_play_id, score)
      SELECT game_play_id, score FROM scored
      ON CONFLICT (game_play_id) DO NOTHING
      RETURNING game_play_id, score
    ),
    agg AS (
      SELECT s.user_id, SUM(i.score)::bigint AS total
      FROM   inserted i
      JOIN   scored s ON s.game_play_id = i.game_play_id
      GROUP BY s.user_id
    ),
    updated AS (
      UPDATE user_numbers un
      SET    total_score = total_score + agg.total
      FROM   agg
      WHERE  un.user_id = agg.user_id
        AND  un.game_type = ${GAME_TYPE_MATCH_PREDICTION}
      RETURNING un.user_id
    )
    SELECT count(*)::int AS processed FROM inserted
  `;
  return rows[0]?.processed ?? 0;
}

/**
 * Resolves group-standings predictions (game_type 202) against the final group
 * standings. For every group prediction game_play with no result yet, this:
 *   - takes the latest submitted standings,
 *   - awards 30 points for every team whose predicted position within its group
 *     (its 1-based index in ordered_teams) matches its actual team_standings.rank,
 *   - inserts a game_play_results row and bumps the user's total_score.
 *
 * Meant to be run manually after the group stage is complete (team_standings are
 * final) — running earlier would lock in scores against partial standings. The
 * ON CONFLICT guard keeps re-runs idempotent. Returns the number of predictions
 * newly resolved.
 */
export async function processGroupPredictions(): Promise<number> {
  const rows = await sql<{ processed: number }[]>`
    WITH candidate AS (
      -- Latest submitted standings per unresolved group-prediction game_play.
      SELECT DISTINCT ON (gp.game_play_id)
             gp.game_play_id,
             gp.user_id,
             ga.extra_data
      FROM   game_plays gp
      JOIN   game_actions ga
             ON ga.game_play_id = gp.game_play_id
            AND ga.action_type = 'submit_prediction'
      WHERE  gp.game_type = ${GAME_TYPE_GROUP_PREDICTION}
        AND  NOT EXISTS (
               SELECT 1 FROM game_play_results r
               WHERE  r.game_play_id = gp.game_play_id
             )
      ORDER BY gp.game_play_id, ga.game_action_id DESC
    ),
    scored AS (
      SELECT c.game_play_id,
             c.user_id,
             (
               -- Count teams placed at their actual rank, 30 points each.
               SELECT count(*) * ${POINTS_PER_CORRECT_STANDING}
               FROM   jsonb_array_elements(c.extra_data->'standings') AS grp
               CROSS JOIN LATERAL
                    jsonb_array_elements_text(grp->'ordered_teams')
                    WITH ORDINALITY AS ot(team_id, predicted_rank)
               JOIN   team_standings ts
                      ON ts.team_id = ot.team_id::bigint
                     AND ts.rank    = ot.predicted_rank
               -- Only standings of competitions that offer group predictions
               -- (the World Cup), never another table the team sits in.
               JOIN   competitions c
                      ON c.competition_id = ts.competition_id
                     AND ${GAME_TYPE_GROUP_PREDICTION} = ANY (c.prediction_types)
             )::int AS score
      FROM   candidate c
    ),
    inserted AS (
      INSERT INTO game_play_results (game_play_id, score)
      SELECT game_play_id, score FROM scored
      ON CONFLICT (game_play_id) DO NOTHING
      RETURNING game_play_id, score
    ),
    agg AS (
      SELECT s.user_id, SUM(i.score)::bigint AS total
      FROM   inserted i
      JOIN   scored s ON s.game_play_id = i.game_play_id
      GROUP BY s.user_id
    ),
    updated AS (
      UPDATE user_numbers un
      SET    total_score = total_score + agg.total
      FROM   agg
      WHERE  un.user_id = agg.user_id
        AND  un.game_type = ${GAME_TYPE_GROUP_PREDICTION}
      RETURNING un.user_id
    )
    SELECT count(*)::int AS processed FROM inserted
  `;
  return rows[0]?.processed ?? 0;
}

/**
 * Resolves knockout-bracket predictions (game_type 203) against the finished
 * knockout fixtures. For every knockout prediction game_play with no result yet,
 * this:
 *   - takes the latest submitted match_results,
 *   - awards 30 points for every match whose predicted winner matches the actual
 *     winner (regulation, extra time, or penalty shootout),
 *   - awards a further 100 points when the predicted winner of the final (the
 *     last knockout match of the predicted match's competition) is the actual
 *     champion,
 *   - inserts a game_play_results row and bumps the user's total_score.
 *
 * Meant to be run manually once knockout results are in. Only matches that have
 * a fixture_results row are scored, so it can be run repeatedly as more rounds
 * finish — but each game_play is scored only once (ON CONFLICT guard), against
 * whatever results exist at that moment. Returns the number newly resolved.
 */
export async function processKnockoutPredictions(): Promise<number> {
  const rows = await sql<{ processed: number }[]>`
    WITH final_match AS (
      -- Each competition's final is its last knockout match by kickoff (the
      -- 3rd-place playoff, if any, is played before it). Its winner is the
      -- champion.
      SELECT DISTINCT ON (competition_id)
             competition_id, match_number
      FROM   match_schedules
      WHERE  round_type = 'knockout'
      ORDER BY competition_id, match_time DESC, match_number DESC
    ),
    winners AS (
      -- Actual winner team_id for each finished knockout match.
      SELECT f.match_number,
             CASE
               WHEN fr.team1_score > fr.team2_score THEN f.team1_id
               WHEN fr.team1_score < fr.team2_score THEN f.team2_id
               WHEN fr.team1_penalty > fr.team2_penalty THEN f.team1_id
               ELSE f.team2_id
             END AS winner_team_id
      FROM   fixture_results fr
      JOIN   fixtures f ON f.fixture_id = fr.fixture_id
      JOIN   match_schedules ms ON ms.match_number = f.match_number
      WHERE  ms.round_type = 'knockout'
    ),
    candidate AS (
      -- Latest submitted match_results per unresolved knockout-prediction game_play.
      SELECT DISTINCT ON (gp.game_play_id)
             gp.game_play_id,
             gp.user_id,
             ga.extra_data
      FROM   game_plays gp
      JOIN   game_actions ga
             ON ga.game_play_id = gp.game_play_id
            AND ga.action_type = 'submit_prediction'
      WHERE  gp.game_type = ${GAME_TYPE_KNOCKOUT_PREDICTION}
        AND  NOT EXISTS (
               SELECT 1 FROM game_play_results r
               WHERE  r.game_play_id = gp.game_play_id
             )
      ORDER BY gp.game_play_id, ga.game_action_id DESC
    ),
    scored AS (
      SELECT c.game_play_id,
             c.user_id,
             (
               SELECT COALESCE(SUM(
                        CASE WHEN w.winner_team_id = (pred->>'winner_team_id')::bigint
                             THEN ${POINTS_PER_CORRECT_KNOCKOUT_MATCH} ELSE 0 END
                      + CASE WHEN (pred->>'match_number')::int = fm.match_number
                              AND w.winner_team_id = (pred->>'winner_team_id')::bigint
                             THEN ${POINTS_FOR_CORRECT_CHAMPION} ELSE 0 END
                      ), 0)::int
               FROM   jsonb_array_elements(c.extra_data->'match_results') AS pred
               JOIN   winners w ON w.match_number = (pred->>'match_number')::int
               JOIN   match_schedules pms ON pms.match_number = w.match_number
               JOIN   final_match fm ON fm.competition_id = pms.competition_id
             ) AS score
      FROM   candidate c
    ),
    inserted AS (
      INSERT INTO game_play_results (game_play_id, score)
      SELECT game_play_id, score FROM scored
      ON CONFLICT (game_play_id) DO NOTHING
      RETURNING game_play_id, score
    ),
    agg AS (
      SELECT s.user_id, SUM(i.score)::bigint AS total
      FROM   inserted i
      JOIN   scored s ON s.game_play_id = i.game_play_id
      GROUP BY s.user_id
    ),
    updated AS (
      UPDATE user_numbers un
      SET    total_score = total_score + agg.total
      FROM   agg
      WHERE  un.user_id = agg.user_id
        AND  un.game_type = ${GAME_TYPE_KNOCKOUT_PREDICTION}
      RETURNING un.user_id
    )
    SELECT count(*)::int AS processed FROM inserted
  `;
  return rows[0]?.processed ?? 0;
}

// ---------------------------------------------------------------------------
// Read path
// ---------------------------------------------------------------------------

export interface UserPredictionsResponse {
  match_predictions: { match_number: number; result: MatchOutcome; predicted_at: string }[];
  group_prediction: { standings: GroupStanding[]; predicted_at: string } | null;
  knockout_prediction: {
    match_results: KnockoutMatchResult[];
    predicted_at: string;
  } | null;
}

/**
 * Fetches a user's latest predictions for the competition. For
 * match_prediction, returns the latest action per match_number, for the
 * competition's matches only. Group/knockout predictions (the single latest
 * action) are returned only when the competition offers that type.
 */
export async function getUserPredictions(
  userId: string,
  competition: Competition
): Promise<UserPredictionsResponse> {
  const matchRows = await sql<
    { match_number: number; extra_data: { result: MatchOutcome }; action_time: Date }[]
  >`
    SELECT DISTINCT ON (ga.intval)
           ga.intval     AS match_number,
           ga.extra_data,
           ga.action_time
    FROM   game_plays gp
    JOIN   game_actions ga ON ga.game_play_id = gp.game_play_id
    JOIN   match_schedules ms
           ON ms.match_number   = ga.intval
          AND ms.competition_id = ${competition.competition_id}
    WHERE  gp.user_id    = ${userId}
      AND  gp.game_type  = ${GAME_TYPE_MATCH_PREDICTION}
      AND  ga.action_type = 'submit_prediction'
      AND  ga.intval IS NOT NULL
    ORDER BY ga.intval, ga.game_action_id DESC
  `;

  const offersGroup = competition.prediction_types.includes(GAME_TYPE_GROUP_PREDICTION);
  const offersKnockout = competition.prediction_types.includes(GAME_TYPE_KNOCKOUT_PREDICTION);

  const groupRows = !offersGroup
    ? []
    : await sql<{ extra_data: { standings: GroupStanding[] }; action_time: Date }[]>`
    SELECT ga.extra_data, ga.action_time
    FROM   game_plays gp
    JOIN   game_actions ga ON ga.game_play_id = gp.game_play_id
    WHERE  gp.user_id    = ${userId}
      AND  gp.game_type  = ${GAME_TYPE_GROUP_PREDICTION}
      AND  ga.action_type = 'submit_prediction'
    ORDER BY ga.game_action_id DESC
    LIMIT 1
  `;

  const knockoutRows = !offersKnockout
    ? []
    : await sql<{ extra_data: { match_results: KnockoutMatchResult[] }; action_time: Date }[]>`
    SELECT ga.extra_data, ga.action_time
    FROM   game_plays gp
    JOIN   game_actions ga ON ga.game_play_id = gp.game_play_id
    WHERE  gp.user_id    = ${userId}
      AND  gp.game_type  = ${GAME_TYPE_KNOCKOUT_PREDICTION}
      AND  ga.action_type = 'submit_prediction'
    ORDER BY ga.game_action_id DESC
    LIMIT 1
  `;

  return {
    match_predictions: matchRows.map((r) => ({
      match_number: r.match_number,
      result: r.extra_data.result,
      predicted_at: r.action_time.toISOString(),
    })),
    group_prediction: groupRows[0]
      ? {
          standings: groupRows[0].extra_data.standings,
          predicted_at: groupRows[0].action_time.toISOString(),
        }
      : null,
    knockout_prediction: knockoutRows[0]
      ? {
          match_results: knockoutRows[0].extra_data.match_results,
          predicted_at: knockoutRows[0].action_time.toISOString(),
        }
      : null,
  };
}
