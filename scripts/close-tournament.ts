/**
 * One-off: closes the current 'ranking' tournament with a G$ reward per player
 * and starts the endless 'earnings' tournament, in which points are G$ (see
 * src/db/earnings.ts).
 *
 *   node --experimental-strip-types scripts/close-tournament.ts                # dry run
 *   node --experimental-strip-types scripts/close-tournament.ts --csv out.csv  # dry run + full list
 *   node --experimental-strip-types scripts/close-tournament.ts --execute      # write it
 *
 * Who gets a reward: the top TOP_N players by summed points (what the
 * leaderboard showed; players tied at rank TOP_N are included) and everyone
 * who bought energy since BUYERS_SINCE, one reward per player. Banned users
 * get nothing.
 *
 * How much: the tier depends only on the USD spent since BUYERS_SINCE (energy
 * purchases; conversions and claims are not purchases). A player gets the G$
 * of the first tier whose maxUsd covers their spend, so a top player who spent
 * nothing gets the first tier. The total is the sum of these fixed amounts.
 *
 * Payouts are signed G$ 'tournament_reward' rows, claimable right away on the
 * Profile page (no minimum).
 *
 * --execute does, in one database transaction behind the advisory lock that
 * process-tournament takes for the same tournament:
 *   1. ends the active 'ranking' tournament now
 *   2. records tournament_total_scores (rank by summed points)
 *   3. inserts the payouts
 *   4. inserts tournament_results, so process-tournament never pays it again
 *   5. inserts the 'earnings' tournament, starting now and ending EARNINGS_END
 *
 * Needs the backend's env (DATABASE_URL, ENCRYPTED_PASS,
 * ENCRYPTED_SIGNER_PRIVATE_KEY) and the Celo RPC (contract SEED). Fund the
 * game contract with at least the total the dry run prints before players
 * claim.
 */

import fs from 'node:fs';
import type postgres from 'postgres';
import { formatUnits, parseUnits, toHex } from 'viem';
import { GD_PER_USD_BUY, GD_TOKEN_ID, PAYMENT_TOKENS } from '../src/constants.ts';
import { sql, withTransaction } from '../src/db/index.ts';
import { fetchPreviousTournamentResult, fetchTournamentRevenue } from '../src/db/tournaments.ts';
import { getCupmasterSeed } from '../src/utils/celo-rpc-reader.ts';
import { getSigner, randomActionId, signClaim } from '../src/utils/signer.ts';

// ---------------------------------------------------------------------------
// Distribution — edit these.
// ---------------------------------------------------------------------------

// Top players by summed points who get a reward even without a purchase.
const TOP_N = 100;

// Energy purchases from this moment on count as spend.
const BUYERS_SINCE = '2026-07-28T00:00:00Z';

// Reward per player by USD spent since BUYERS_SINCE: the first tier with
// spend <= maxUsd. The last tier (maxUsd null) takes everything above.
const TIERS: readonly { name: string; maxUsd: string | null; gd: string }[] = [
  { name: 'Tier 1', maxUsd: '0.05', gd: '50' },
  { name: 'Tier 2', maxUsd: '0.50', gd: '1000' },
  { name: 'Tier 3', maxUsd: '2', gd: '10000' },
  { name: 'Tier 4', maxUsd: '10', gd: '25000' },
  { name: 'Tier 5', maxUsd: null, gd: '50000' },
];

// The earnings tournament never really ends.
const EARNINGS_END = '2099-12-31T23:59:59Z';

// ---------------------------------------------------------------------------

type Sql = postgres.Sql | postgres.ReservedSql | postgres.TransactionSql;

const GD = PAYMENT_TOKENS[GD_TOKEN_ID];
const wei = (gd: string) => parseUnits(gd, GD.decimals);
const usd18 = (usd: string) => parseUnits(usd, 18);
const fmt = (w: bigint) =>
  Number(formatUnits(w, GD.decimals)).toLocaleString('en-US', { maximumFractionDigits: 2 });

interface RankingTournament {
  tournament_id: string;
  tournament_start_date: Date;
  tournament_end_date: Date;
}

interface RankedRow {
  user_id: string;
  name: string;
  address: string;
  total_score: number;
  rank: number;
}

interface BuyerRow {
  user_id: string;
  name: string;
  address: string;
  usd: string;
}

interface Reward {
  user_id: string;
  name: string;
  address: string;
  /** Rank by summed points, or null without points. */
  rank: number | null;
  points: number;
  inTop: boolean;
  /** USD spent since BUYERS_SINCE. */
  spentUsd: string;
  tier: string;
  totalWei: bigint;
}

interface TierSummary {
  name: string;
  label: string;
  players: number;
  eachWei: bigint;
}

interface Plan {
  tournament: RankingTournament;
  rankedCount: number;
  topCount: number;
  buyersCount: number;
  tiers: TierSummary[];
  rewards: Reward[];
  totalWei: bigint;
}

function checkConstants(): void {
  let prev = -1n;
  TIERS.forEach((t, i) => {
    const last = i === TIERS.length - 1;
    if ((t.maxUsd === null) !== last) throw new Error('Only the last tier has maxUsd null');
    if (t.maxUsd !== null) {
      if (usd18(t.maxUsd) <= prev) throw new Error('Tier maxUsd values must increase');
      prev = usd18(t.maxUsd);
    }
  });
}

function tierLabel(i: number): string {
  const t = TIERS[i];
  const below = TIERS[i - 1];
  if (!t) return '';
  if (t.maxUsd === null) return `spent > $${below?.maxUsd ?? '0'}`;
  return below?.maxUsd ? `$${below.maxUsd} < spent ≤ $${t.maxUsd}` : `spent ≤ $${t.maxUsd}`;
}

function tierFor(spentUsd: string): number {
  const spent = usd18(spentUsd);
  const i = TIERS.findIndex((t) => t.maxUsd === null || spent <= usd18(t.maxUsd));
  return i === -1 ? TIERS.length - 1 : i;
}

async function findRankingTournament(db: Sql): Promise<RankingTournament> {
  const earnings = await db`SELECT 1 FROM tournaments WHERE payout_mode = 'earnings'`;
  if (earnings.length > 0)
    throw new Error('An earnings tournament already exists; nothing to close');
  const rows = await db<RankingTournament[]>`
    SELECT tournament_id, tournament_start_date, tournament_end_date
    FROM   tournaments t
    WHERE  payout_mode = 'ranking'
      AND  tournament_start_date <= now() AND tournament_end_date >= now()
      AND  NOT EXISTS (SELECT 1 FROM tournament_results r WHERE r.tournament_id = t.tournament_id)
  `;
  if (rows.length !== 1) {
    throw new Error(`Expected exactly one active ranking tournament, found ${String(rows.length)}`);
  }
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  return rows[0]!;
}

// Summed points per player (user_numbers.total_score over all game types),
// the number the leaderboard showed. Banned users are left out before ranking.
function rankingQuery(db: Sql) {
  return db`
    SELECT u.user_id, u.name, u.address,
           SUM(un.total_score)::int AS total_score,
           RANK() OVER (ORDER BY SUM(un.total_score) DESC)::int AS rank
    FROM   user_numbers un
    JOIN   users_with_data u ON u.user_id = un.user_id
    WHERE  NOT u.is_banned
    GROUP BY u.user_id, u.name, u.address
    HAVING SUM(un.total_score) > 0
  `;
}

async function buildPlan(db: Sql): Promise<Plan> {
  const tournament = await findRankingTournament(db);
  const ranked = await db<RankedRow[]>`
    SELECT * FROM (${rankingQuery(db)}) r ORDER BY rank, user_id
  `;
  const buyers = await db<BuyerRow[]>`
    SELECT u.user_id, u.name, u.address, SUM(t.revenue)::text AS usd
    FROM   user_transactions t
    JOIN   users_with_data u ON u.user_id = t.user_id
    WHERE  t.revenue > 0
      AND  t.tx_time >= ${BUYERS_SINCE}::timestamptz
      AND  NOT u.is_banned
    GROUP BY u.user_id, u.name, u.address
  `;

  // Everyone in the top TOP_N or with a purchase, once.
  const rankOf = new Map(ranked.map((r) => [r.user_id, r]));
  const people = new Map<string, { user_id: string; name: string; address: string }>();
  for (const r of ranked) if (r.rank <= TOP_N) people.set(r.user_id, r);
  for (const b of buyers) people.set(b.user_id, b);
  const spentOf = new Map(buyers.map((b) => [b.user_id, b.usd]));

  const tiers: TierSummary[] = TIERS.map((t, i) => ({
    name: t.name,
    label: tierLabel(i),
    players: 0,
    eachWei: wei(t.gd),
  }));
  const rewards: Reward[] = [...people.values()].map((p) => {
    const r = rankOf.get(p.user_id);
    const spentUsd = spentOf.get(p.user_id) ?? '0';
    const i = tierFor(spentUsd);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const tier = tiers[i]!;
    tier.players++;
    return {
      user_id: p.user_id,
      name: p.name,
      address: p.address,
      rank: r?.rank ?? null,
      points: r?.total_score ?? 0,
      inTop: r !== undefined && r.rank <= TOP_N,
      spentUsd,
      tier: tier.name,
      totalWei: tier.eachWei,
    };
  });
  rewards.sort(
    (a, b) =>
      (b.totalWei > a.totalWei ? 1 : b.totalWei < a.totalWei ? -1 : 0) ||
      Number(usd18(b.spentUsd) - usd18(a.spentUsd)) ||
      (a.rank ?? Infinity) - (b.rank ?? Infinity)
  );

  return {
    tournament,
    rankedCount: ranked.length,
    topCount: ranked.filter((r) => r.rank <= TOP_N).length,
    buyersCount: buyers.length,
    tiers,
    rewards,
    totalWei: rewards.reduce((s, r) => s + r.totalWei, 0n),
  };
}

function printPlan(plan: Plan): void {
  const t = plan.tournament;
  console.log(
    `Tournament ${t.tournament_id}: ${t.tournament_start_date.toISOString()} → ${t.tournament_end_date.toISOString()} (ends now)`
  );
  console.log(
    `Ranked players (points > 0, not banned): ${String(plan.rankedCount)}, top ${String(TOP_N)}: ${String(plan.topCount)}, ` +
      `buyers since ${BUYERS_SINCE}: ${String(plan.buyersCount)}\n`
  );
  console.log('Rewards by spend since 28 July:');
  for (const tier of plan.tiers) {
    console.log(
      `  ${tier.name}  ${tier.label.padEnd(22)} ${String(tier.players).padStart(5)} ${tier.players === 1 ? 'player ' : 'players'} × ${fmt(tier.eachWei).padStart(6)} G$ = ${fmt(tier.eachWei * BigInt(tier.players))} G$`
    );
  }
  console.log(
    `\nPayouts: ${String(plan.rewards.length)} players, ${fmt(plan.totalWei)} G$ in total\n`
  );
  console.log('rank  points  top  spent $  tier     reward G$  name');
  for (const r of plan.rewards.slice(0, 20)) {
    console.log(
      `${String(r.rank ?? '-').padStart(4)}  ${String(r.points).padStart(6)}  ${r.inTop ? 'yes' : ' no'}  ${r.spentUsd.padStart(7)}  ${r.tier.padEnd(7)}  ${fmt(r.totalWei).padStart(9)}  ${r.name}`
    );
  }
  if (plan.rewards.length > 20)
    console.log(`… and ${String(plan.rewards.length - 20)} more (use --csv)`);
}

function writeCsv(plan: Plan, file: string): void {
  const lines = ['user_id,name,address,rank,points,in_top100,spent_usd,tier,reward_gd'];
  for (const r of plan.rewards) {
    lines.push(
      [
        r.user_id,
        JSON.stringify(r.name),
        r.address,
        r.rank ?? '',
        r.points,
        r.inTop,
        r.spentUsd,
        r.tier,
        formatUnits(r.totalWei, GD.decimals),
      ].join(',')
    );
  }
  fs.writeFileSync(file, lines.join('\n') + '\n');
  console.log(`\nWrote ${String(plan.rewards.length)} rows to ${file}`);
}

async function execute(): Promise<void> {
  const seed = await getCupmasterSeed();
  const signer = getSigner();
  const closeAt = new Date();
  const oldEnd = new Date(closeAt.getTime() - 1);

  const summary = await withTransaction(async (tx) => {
    // One snapshot for the whole close, so the standings and the payouts
    // agree even while players keep scoring.
    await tx`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`;
    // Pick the tournament, take process-tournament's lock for it, then
    // re-check and plan under the lock.
    const first = await findRankingTournament(tx);
    await tx`SELECT pg_advisory_xact_lock(${first.tournament_id}::bigint)`;
    const plan = await buildPlan(tx);
    const tid = plan.tournament.tournament_id;
    if (tid !== first.tournament_id) throw new Error('Active tournament changed; run again');

    // 1. End it now.
    await tx`UPDATE tournaments SET tournament_end_date = ${oldEnd} WHERE tournament_id = ${tid}`;

    // 2. Final standings. IDs are assigned explicitly: a bulk insert with the
    //    generate_id() default can collide (same millisecond, 21 random bits).
    await tx`
      INSERT INTO tournament_total_scores (tournament_score_id, user_id, tournament_id, total_score, rank)
      SELECT (b.base_ms << 21) | ((b.base_rand + ROW_NUMBER() OVER (ORDER BY r.rank, r.user_id) - 1) & 2097151),
             r.user_id, ${tid}, r.total_score, r.rank
      FROM (${rankingQuery(tx)}) r
      CROSS JOIN (
        SELECT (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint & x'3ffffffffff'::bigint AS base_ms,
               floor(random() * 2097152)::bigint AS base_rand
      ) b
    `;

    // 3. Signed G$ payouts.
    const payouts = await Promise.all(
      plan.rewards.map(async (r) => {
        const actionId = randomActionId();
        return {
          user_id: r.user_id,
          action_id: toHex(actionId),
          amount: r.totalWei.toString(),
          signature: await signClaim(signer, seed, actionId, r.address, GD.address, r.totalWei),
        };
      })
    );
    if (payouts.length > 0) {
      await tx`
        INSERT INTO user_payouts (payout_id, user_id, payout_type, action_id, amount, payment_token, signature, tournament_id)
        SELECT (b.base_ms << 21) | ((b.base_rand + p.ord - 1) & 2097151),
               p.user_id::bigint, 'tournament_reward', p.action_id, p.amount::numeric,
               ${GD_TOKEN_ID}::smallint, p.signature, ${tid}::bigint
        FROM UNNEST(
          ${payouts.map((p) => p.user_id)}::text[],
          ${payouts.map((p) => p.action_id)}::text[],
          ${payouts.map((p) => p.amount)}::text[],
          ${payouts.map((p) => p.signature)}::text[]
        ) WITH ORDINALITY AS p(user_id, action_id, amount, signature, ord)
        CROSS JOIN (
          SELECT (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint & x'3ffffffffff'::bigint AS base_ms,
                 floor(random() * 2097152)::bigint AS base_rand
        ) b
      `;
    }

    // 4. Mark it processed (USD figures, like process-tournament records).
    const revenue = await fetchTournamentRevenue(tx, tid);
    const prev = await fetchPreviousTournamentResult(tx, tid);
    const inherited =
      prev && parseUnits(prev.used_for_payout, 18) === 0n
        ? parseUnits(prev.revenue, 18) + parseUnits(prev.inherited_revenue, 18)
        : 0n;
    const usedUsd = plan.totalWei / GD_PER_USD_BUY; // G$ → USD at the reward rate
    await tx`
      INSERT INTO tournament_results (tournament_id, revenue, inherited_revenue, used_for_payout)
      VALUES (${tid}, ${revenue}::numeric, ${formatUnits(inherited, 18)}::numeric, ${formatUnits(usedUsd, 18)}::numeric)
    `;

    // 5. The endless earnings tournament.
    const [created] = await tx<{ tournament_id: string }[]>`
      INSERT INTO tournaments (tournament_start_date, tournament_end_date, payout_mode)
      VALUES (${closeAt}, ${EARNINGS_END}::timestamptz, 'earnings')
      RETURNING tournament_id
    `;
    return { plan, earningsTournamentId: created?.tournament_id };
  });

  printPlan(summary.plan);
  console.log(
    `\nDONE: closed ${summary.plan.tournament.tournament_id} at ${oldEnd.toISOString()}, ` +
      `created ${String(summary.plan.rewards.length)} payouts (${fmt(summary.plan.totalWei)} G$), ` +
      `earnings tournament ${summary.earningsTournamentId ?? '?'} from ${closeAt.toISOString()}`
  );
}

async function main(): Promise<void> {
  checkConstants();
  const args = process.argv.slice(2);
  try {
    if (args.includes('--execute')) {
      await execute();
      return;
    }
    const plan = await buildPlan(sql);
    printPlan(plan);
    const csvAt = args.indexOf('--csv');
    if (csvAt !== -1) {
      const file = args[csvAt + 1];
      if (!file) throw new Error('--csv needs a file name');
      writeCsv(plan, file);
    }
    console.log(
      '\nDry run: nothing was written. Run again with --execute to close the tournament.'
    );
  } finally {
    await sql.end();
  }
}

main().catch((err: unknown) => {
  console.error('close-tournament: failed', err);
  process.exit(1);
});
