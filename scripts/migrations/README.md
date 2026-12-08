# Migrations

There is no migration runner: each file is plain SQL, run once with `psql`, in
order. `src/schema.sql` is always the end state, so a fresh install runs that
plus the seeds instead (see below).

| File | What it does |
| --- | --- |
| `001-competitions.sql` | Adds `competitions` and `competition_teams`, scopes `match_schedules`, `teams`, `fixtures` and `team_standings` to a competition, and records World Cup 2026 (`wc-2026`) as the first competition. Additive; backfills only the World Cup rows. |
| `002-ucl-2026-27.sql` | Inserts UEFA Champions League 2026/27 (`ucl-2026-27`, match numbers 10001.., match prediction only). It becomes current at its `current_from` (2026-12-07). |
| `003-gooddollar.sql` | G$ release: adds `user_deposits` and `user_deposit_confirmations` (stablecoin ⇄ G$ conversions), `tournaments.payout_mode` (`ranking` / `earnings`), the `conversion` and `earnings` payout types and an index for earned G$. Additive. |

## Existing database (production)

```bash
# 0. Must return no rows, or 001 fails on the new UNIQUE (match_number) key
psql "$DATABASE_URL" -c "SELECT match_number FROM fixtures GROUP BY 1 HAVING count(*) > 1"

# 1. Schema. The old code keeps working afterwards (its only broken writer is
#    fetch-standings, which is unscheduled).
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/migrations/001-competitions.sql

# 2. Deploy the competition-aware code. Optionally set CURRENT_COMPETITION_CODE=wc-2026
#    first to stage the UCL before it shows.

# 3. Champions League
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/migrations/002-ucl-2026-27.sql
node --experimental-strip-types scripts/sync-competition.ts ucl-2026-27
#    → expect 36 teams, 36 standings rows, 144+ matches. Downloads missing crests
#      into src/frontend/public/assets/team-logos/; rebuild the frontend after.

# 4. Check the reward period runs past the final's result (no earlier than
#    2027-06-06 12:00 UTC): getActiveTournament() throws when none is active.
psql "$DATABASE_URL" -c "SELECT tournament_id, tournament_start_date, tournament_end_date FROM tournaments ORDER BY tournament_start_date DESC LIMIT 3"
```

After step 1: `competition_teams` has 48 rows, no `match_schedules` row has a
NULL `competition_id`, and `team_standings` has as many rows as before.

### G$ release (003)

```bash
# 1. Schema (additive; the old code keeps working)
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/migrations/003-gooddollar.sql

# 2. On-chain, from the contracts repo: set the G$ energy prices and the
#    conversion pack prices (scripts/setup-game.ts), and fund the game contract
#    with G$ and stablecoins (it pays conversions, rewards and earned G$ from
#    its balance).

# 3. Close the points tournament (a G$ reward for the top 100 and recent
#    buyers, tiered by spend; the dry run prints the total to fund) and start
#    the endless earnings tournament. Dry run first, then execute.
#    Run it from the new checkout before deploying: the old backend keeps
#    working with the new tournament row.
node --experimental-strip-types scripts/close-tournament.ts --csv close-preview.csv
node --experimental-strip-types scripts/close-tournament.ts --execute

# 4. Deploy the backend, then the frontend.
```

## Fresh install

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f src/schema.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/world-cup-2026-seed.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/migrations/002-ucl-2026-27.sql
node --experimental-strip-types scripts/sync-competition.ts ucl-2026-27
```

Both paths end with the same schema, the same 104 World Cup schedule rows and
48 memberships.

## Rollback

- Before 002: redeploy the old code; the schema can stay.
- After 002: set `CURRENT_COMPETITION_CODE=wc-2026` to show the World Cup again
  without losing UCL data. Once any UCL pick exists, keep the UCL schedule rows
  (their `source_match_id` pins each match number to one match).
- Manual or corrected results: `scripts/insert-match-result.ts`.
