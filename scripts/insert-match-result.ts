/**
 * Manual match result, for when the data feed misses one (the live job warns
 * when a match is 3h past kickoff without a result).
 *
 *   node --experimental-strip-types scripts/insert-match-result.ts <match_number> <team1>-<team2> [options]
 *
 * Options:
 *   --status FT|AET|PEN   default FT (PEN when --pens is given)
 *   --pens <a>-<b>        penalty shootout score (team1-team2)
 *   --correct             replace an existing result (see below)
 *
 * Scores are at the final whistle, extra time included; team1 is the first
 * team of the fixture (home team on the source).
 *
 * Correcting a wrong result is the one exception to insert-only, and only
 * before the reward period is paid out. In one transaction it subtracts each
 * already-scored match prediction's score from user_numbers.total_score,
 * deletes those game_play_results rows and replaces the fixture_results row;
 * the process-predictions job re-scores the match on its next run. After a
 * payout, the result is final and --correct refuses.
 *
 * Requires env: DATABASE_URL (see src/config.ts).
 */

import { sql, withTransaction } from '../src/db/index.ts';

function parsePair(value: string | undefined, what: string): [number, number] {
  const m = /^(\d+)-(\d+)$/.exec(value ?? '');
  if (!m) throw new Error(`${what} must look like 2-1`);
  return [Number(m[1]), Number(m[2])];
}

function option(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

async function main(): Promise<void> {
  const matchNumber = Number(process.argv[2]);
  if (!Number.isInteger(matchNumber) || matchNumber <= 0) {
    throw new Error(
      'usage: insert-match-result.ts <match_number> <team1>-<team2> [--pens a-b] [--status FT|AET|PEN] [--correct]'
    );
  }
  const [team1, team2] = parsePair(process.argv[3], 'score');
  const pensArg = option('--pens');
  const pens = pensArg === undefined ? null : parsePair(pensArg, '--pens');
  const status = option('--status') ?? (pens ? 'PEN' : 'FT');
  if (!['FT', 'AET', 'PEN'].includes(status)) throw new Error('--status must be FT, AET or PEN');
  if (status === 'PEN' && (!pens || team1 !== team2)) {
    throw new Error('PEN needs --pens and a level score');
  }
  const correct = process.argv.includes('--correct');

  try {
    await withTransaction(async (tx) => {
      const fixtures = await tx<{ fixture_id: string; team1: string; team2: string }[]>`
        SELECT f.fixture_id, t1.team_name AS team1, t2.team_name AS team2
        FROM   fixtures f
        JOIN   teams t1 ON t1.team_id = f.team1_id
        JOIN   teams t2 ON t2.team_id = f.team2_id
        WHERE  f.match_number = ${matchNumber}
      `;
      const fixture = fixtures[0];
      if (!fixture) throw new Error(`match ${String(matchNumber)} has no fixture (teams unknown)`);

      const existing =
        await tx`SELECT 1 FROM fixture_results WHERE fixture_id = ${fixture.fixture_id}`;
      if (existing.length > 0 && !correct) {
        throw new Error(
          `match ${String(matchNumber)} already has a result; pass --correct to replace it`
        );
      }

      if (existing.length > 0) {
        const paid = await tx`
          SELECT 1
          FROM   game_plays gp
          JOIN   game_actions ga
                 ON ga.game_play_id = gp.game_play_id
                AND ga.action_type  = 'submit_prediction'
                AND ga.intval       = ${matchNumber}
          JOIN   tournament_results tr ON tr.tournament_id = gp.tournament_id
          WHERE  gp.game_type = 201
          LIMIT 1
        `;
        if (paid.length > 0) {
          throw new Error(
            'the reward period of this match is already paid out; the result is final'
          );
        }
        // Undo the scores already awarded for this match, then drop the results
        // so the scorer re-scores them against the corrected result.
        const undone = await tx<{ count: number }[]>`
          WITH scored AS (
            SELECT DISTINCT gp.game_play_id, gp.user_id, r.score
            FROM   game_plays gp
            JOIN   game_actions ga
                   ON ga.game_play_id = gp.game_play_id
                  AND ga.action_type  = 'submit_prediction'
                  AND ga.intval       = ${matchNumber}
            JOIN   game_play_results r ON r.game_play_id = gp.game_play_id
            WHERE  gp.game_type = 201
          ),
          per_user AS (
            SELECT user_id, SUM(score)::bigint AS total FROM scored GROUP BY user_id
          ),
          upd AS (
            UPDATE user_numbers un
            SET    total_score = un.total_score - per_user.total
            FROM   per_user
            WHERE  un.user_id = per_user.user_id AND un.game_type = 201
            RETURNING un.user_id
          ),
          del AS (
            DELETE FROM game_play_results r
            USING  scored s
            WHERE  r.game_play_id = s.game_play_id
            RETURNING r.game_play_id
          )
          SELECT count(*)::int AS count FROM del
        `;
        await tx`DELETE FROM fixture_results WHERE fixture_id = ${fixture.fixture_id}`;
        console.log(`undid ${String(undone[0]?.count ?? 0)} scored prediction(s)`);
      }

      await tx`
        INSERT INTO fixture_results
          (fixture_id, status_short, team1_score, team2_score, team1_penalty, team2_penalty)
        VALUES
          (${fixture.fixture_id}, ${status}, ${team1}, ${team2}, ${pens?.[0] ?? null}, ${pens?.[1] ?? null})
      `;
      console.log(
        `match ${String(matchNumber)}: ${fixture.team1} ${String(team1)}-${String(team2)} ${fixture.team2} ` +
          `${status}${pens ? ` (pens ${String(pens[0])}-${String(pens[1])})` : ''} recorded`
      );
    });
  } finally {
    await sql.end();
  }
}

main().catch((err: unknown) => {
  console.error('insert-match-result:', err instanceof Error ? err.message : err);
  process.exit(1);
});
