import type { Context } from 'hono';
import { Hono } from 'hono';
import { validator } from 'hono/validator';
import { z } from 'zod';
import { getCurrentCompetition, type Competition } from '../../db/competitions.ts';
import {
  getUserPredictions,
  submitPrediction,
  submitPredictionChange,
  type PredictionPayload,
  type SubmitPredictionOutcome,
} from '../../db/predictions.ts';
import { authMiddleware, type AuthEnv } from '../middleware/auth.ts';

function getClientIp(c: Context): string | null {
  const cf = c.req.header('cf-connecting-ip');
  if (cf) return cf.trim();
  const xff = c.req.header('x-forwarded-for');
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first;
  }
  return null;
}

const teamIdSchema = z.string().regex(/^\d+$/, 'team_id must be a numeric string');

const matchPredictionSchema = z.object({
  type: z.literal('match_prediction'),
  data: z.object({
    // Global match number (World Cup 1..104, UCL 10001..); validated against the
    // current competition's schedule on submit.
    match_number: z.number().int().min(1).max(2_147_483_647),
    result: z.enum(['team1', 'team2', 'draw']),
  }),
});

const groupPredictionSchema = z.object({
  type: z.literal('group_prediction'),
  data: z.object({
    standings: z
      .array(
        z.object({
          group_name: z.string().min(1).max(32),
          ordered_teams: z.array(teamIdSchema).min(2).max(8),
        })
      )
      .min(1)
      .max(16),
  }),
});

const knockoutPredictionSchema = z.object({
  type: z.literal('knockout_bracket_prediction'),
  data: z.object({
    match_results: z
      .array(
        z.object({
          match_number: z.number().int().min(1).max(2_147_483_647),
          winner_team_id: teamIdSchema,
        })
      )
      .min(1)
      .max(64),
  }),
});

const predictionSchema = z.discriminatedUnion('type', [
  matchPredictionSchema,
  groupPredictionSchema,
  knockoutPredictionSchema,
]);

const GAME_TYPE_BY_PAYLOAD: Record<PredictionPayload['type'], number> = {
  match_prediction: 201,
  group_prediction: 202,
  knockout_bracket_prediction: 203,
};

// Group standings predictions are closed: reject create/update attempts even
// if a client bypasses the (hidden) frontend control. This stays in place on
// top of the competition check below: a membership check alone would reopen
// World Cup group and bracket picks whenever wc-2026 is current (for example
// after a rollback), and each new one awards 350 points at once.
function groupPredictionsClosed(payload: PredictionPayload, c: Context) {
  if (payload.type === 'group_prediction') {
    return c.json({ error: 'Group standings predictions are closed' }, 403);
  }
  if (payload.type === 'knockout_bracket_prediction') {
    return c.json({ error: 'Knockout bracket predictions are closed' }, 403);
  }
  return null;
}

// A prediction type must be offered by the current competition.
function notOfferedByCompetition(payload: PredictionPayload, competition: Competition, c: Context) {
  if (!competition.prediction_types.includes(GAME_TYPE_BY_PAYLOAD[payload.type])) {
    return c.json({ error: `${competition.name} does not offer this prediction type` }, 403);
  }
  return null;
}

function mapSubmitError(outcome: SubmitPredictionOutcome, c: Context) {
  if (outcome.ok) return null;
  switch (outcome.error) {
    case 'duplicate_prediction':
      return c.json({ error: 'Prediction already submitted' }, 409);
    case 'not_enough_energy':
      return c.json({ error: 'Not enough energy' }, 400);
    case 'no_existing_prediction':
      return c.json({ error: 'No existing prediction to update' }, 404);
    case 'match_started':
      return c.json({ error: 'Match has already started' }, 409);
  }
}

export const predictionsRoutes = new Hono<AuthEnv>()
  .use(authMiddleware)

  // POST /predictions/submit — create a new prediction (decrements energy).
  .post(
    '/submit',
    validator('json', (value, c) => {
      const result = predictionSchema.safeParse(value);
      if (!result.success) {
        return c.json({ error: 'Invalid request body', details: result.error.issues }, 400);
      }
      return result.data;
    }),
    async (c) => {
      const { user_id } = c.var.user;
      const payload: PredictionPayload = c.req.valid('json');

      const closed = groupPredictionsClosed(payload, c);
      if (closed) return closed;

      const competition = await getCurrentCompetition();
      if (!competition) return c.json({ error: 'No competition is running' }, 503);
      const notOffered = notOfferedByCompetition(payload, competition, c);
      if (notOffered) return notOffered;

      const outcome = await submitPrediction(
        user_id,
        payload,
        getClientIp(c),
        competition.competition_id
      );
      const err = mapSubmitError(outcome, c);
      if (err) return err;
      if (!outcome.ok) return c.json({ error: 'Unknown error' }, 500);

      return c.json({ game_play_id: outcome.game_play_id });
    }
  )

  // POST /predictions/submitChange — update an existing prediction.
  // No new game_play; no energy deducted.
  .post(
    '/submitChange',
    validator('json', (value, c) => {
      const result = predictionSchema.safeParse(value);
      if (!result.success) {
        return c.json({ error: 'Invalid request body', details: result.error.issues }, 400);
      }
      return result.data;
    }),
    async (c) => {
      const { user_id } = c.var.user;
      const payload: PredictionPayload = c.req.valid('json');

      const closed = groupPredictionsClosed(payload, c);
      if (closed) return closed;

      const competition = await getCurrentCompetition();
      if (!competition) return c.json({ error: 'No competition is running' }, 503);
      const notOffered = notOfferedByCompetition(payload, competition, c);
      if (notOffered) return notOffered;

      const outcome = await submitPredictionChange(user_id, payload, competition.competition_id);
      const err = mapSubmitError(outcome, c);
      if (err) return err;
      if (!outcome.ok) return c.json({ error: 'Unknown error' }, 500);

      return c.json({ game_play_id: outcome.game_play_id });
    }
  )

  // GET /predictions — the user's latest predictions for the current
  // competition (match predictions for its matches; group/bracket entries only
  // when the competition offers them).
  .get('/', async (c) => {
    const { user_id } = c.var.user;
    const competition = await getCurrentCompetition();
    if (!competition) {
      return c.json({ match_predictions: [], group_prediction: null, knockout_prediction: null });
    }
    const predictions = await getUserPredictions(user_id, competition);
    return c.json(predictions);
  });
