# Cupmaster: Multi-Tournament Support (Champions League) — Design

Dec 2, 2026 · @Muhammed

## Summary

Add a `competitions` table, make the football tables belong to a competition, and record World Cup 2026 as the first competition. Every existing row and query keeps working. Champions League 2026/27 becomes the second competition. Its data comes from UEFA's public feeds and only match prediction (201) is turned on.

**Goals**

- Run any number of football competitions over time, one current at a time, on the same schema.
- Keep World Cup data: its matches, predictions, scores and payouts stay in the database, unchanged. The Fixtures and Standings pages show only the current competition.
- Migrations only add things (new table, nullable columns, wider constraints), plus one small backfill of World Cup rows.
- Fixtures and Standings render whichever competition is current. The Games page and its three mini-games stay as they are.
- Each competition says which prediction types it allows. Champions League allows match prediction only.

**Non-goals**

- Running two competitions side by side, or letting users switch between them in the UI.
- Group or knockout bracket predictions for the Champions League. Match prediction (201) is the only prediction offered.
- Showing World Cup fixtures or standings after the switch.
- Any smart-contract change (none is needed; see Smart contract and rewards).
- Changing how the reward `tournaments` (prize periods) work.

**Naming.** The schema already uses the word *tournament* for the reward period (`tournaments`, `tournament_results`, `tournament_total_scores`). To avoid a clash, this doc calls a football event a **competition**. World Cup 2026 and UCL 2026/27 are each one competition.

## Current architecture

The World Cup is assumed in the data, not in the schema's shape. There is one global list of teams, one global schedule numbered 1–104, and jobs hard-coded to api-football league 1, season 2026. Nothing in the database says which competition a row belongs to.

| Area | Where | World Cup assumption |
| --- | --- | --- |
| Teams | `teams` | One global list of 48 national teams. `group_name` is NOT NULL. `api_team_id` is globally unique and is an api-football id. |
| Schedule | `match_schedules` | PK `match_number` 1–104 (FIFA numbering). `round_type IN ('group','knockout')`. Seeded once from `scripts/world-cup-2026-seed.sql` and marked no-update. |
| Fixtures | `fixtures`, `src/jobs/fetch-fixtures.ts` | `LEAGUE_ID = 1`, `SEASON = 2026`. An API fixture is matched to its schedule row by kickoff time alone. |
| Results | `fixture_results`, `fixture_live_results`, `src/jobs/fetch-live-results.ts` | api-football status codes (FT/AET/PEN, NS/1H/HT/2H/ET/P). |
| Standings | `team_standings` (PK `team_id`), `src/jobs/fetch-standings.ts` | One row per team for all time, with rank inside its group. Skips any group not named "Group X". |
| Predictions | `game_actions.intval`, `src/db/predictions.ts`, `src/webserver/routes/predictions.ts` | A match prediction stores the global `match_number` in `intval`. zod caps it at 104. Group and bracket predictions allow one per user, ever. |
| Scoring | `processKnockoutPredictions` | The final is `max(match_number)` over all knockout rows. |
| Frontend | `FixturePage.tsx`, `StandingsPage.tsx`, `types/index.ts`, `HelpPage.tsx` | `TOURNAMENT_START = 2026-06-11`. The bracket maps match numbers 73–104. `GroupId` is 'A'–'L'. The subtitle and help copy say "FIFA World Cup 2026". |
| Games and profile | `buildMatchTheFlagStart`, `SignUpModal`, `EditProfileModal` | Match the Flag picks random rows from `teams`. The profile flag picker lists `GET /teams`. Adding clubs to `teams` would leak into both. |
| Jobs | `src/index.ts` | The four football jobs were unscheduled in commit `03d7dd0` ("World cup finished"). |

Two parts are already competition-neutral. **Reward periods** (`tournaments`, `tournament_results`, `tournament_total_scores`, `user_payouts`) are date windows over `game_plays.tournament_id`, so they work for any football event. **Scoring of match predictions** (`processFinishedMatchPredictions`) joins finished fixtures to predictions by `match_number` and needs no change as long as match numbers stay unique.

## Champions League 2026/27 format

UCL 2026/27 has 189 matches. A 36-club league phase is followed by two-legged knockout ties and a single-match final on 5 June 2027. As of 2 December 2026, 90 of the 144 league matches are played. Matchday 6 starts 8 December, so 99 matches can still be predicted from then on.

| Round | Dates (UEFA) | Matches | Format |
| --- | --- | --- | --- |
| League phase, MD1–MD8 | 8 Sep 2026 – 27 Jan 2027 | 144 | One table of 36 clubs, 8 matches each |
| Knockout round play-offs | 16–24 Feb 2027 | 16 | 8 ties, two legs |
| Round of 16 | 9–17 Mar 2027 | 16 | 8 ties, two legs |
| Quarter-finals | 6–15 Apr 2027 | 8 | 4 ties, two legs |
| Semi-finals | 27 Apr – 6 May 2027 | 4 | 2 ties, two legs |
| Final | 5 Jun 2027 | 1 | Single match |

Remaining league matchdays: MD6 on 8–9 Dec, MD7 on 19–20 Jan, MD8 on 27 Jan.

How it differs from the World Cup, and what each difference forces:

- **No groups.** There is one 36-row table. Places 1–8 go to the Round of 16, places 9–24 to the play-offs, and places 25–36 are out. Standings need a competition key, and the UI needs a single-table layout.
- **Two-legged ties.** The aggregate score decides a tie, with no away-goals rule. Only a second leg or the final can go to extra time and penalties. The schedule must link the two legs, and the API should return the aggregate.
- **Many kickoffs at once.** All 18 MD8 matches start at 20:00 UTC on 27 Jan. Matching an API fixture to a schedule row by kickoff time, as `fetch-fixtures.ts` does now, cannot work. We match on the source's match id instead.
- **Schedule grows over time.** Knockout ties exist only after each draw, and kickoff times can move. The schedule must be upserted by the sync job, not seeded once.
- **Clubs, not countries.** Clubs show crests rather than flags and use UEFA ids. They must not show up in Match the Flag or the profile flag picker.
- **Qualifying rounds share the feed.** UEFA's match feed also returns July–August qualifiers. We filter on `phase=TOURNAMENT`.

Sources: [UEFA rounds feed](https://comp.uefa.com/v2/rounds?competitionId=1&seasonYear=2027), [UEFA matches feed](https://match.uefa.com/v5/matches?competitionId=1&seasonYear=2027&phase=TOURNAMENT&offset=0&limit=200&order=ASC), [UEFA standings](https://www.uefa.com/uefachampionsleague/standings/), all read on 2 Dec 2026.

## Proposed schema changes

The plan adds two tables. `competitions` describes each event and `competition_teams` maps teams to events. Four existing tables also get a competition key or a source namespace. `match_number` stays the global id of a match, so `game_actions.intval` and every existing prediction stay valid as they are.

```mermaid
erDiagram
    competitions ||--o{ match_schedules : competition_id
    competitions ||--o{ competition_teams : competition_id
    competitions ||--o{ team_standings : competition_id
    teams ||--o{ competition_teams : team_id
    teams ||--o{ team_standings : team_id
    teams ||--o{ fixtures : "team1_id, team2_id"
    match_schedules ||--o| fixtures : match_number
    fixtures ||--o| fixture_results : fixture_id
    match_schedules ||..o{ game_actions : "intval = match_number"

    competitions {
        bigint competition_id PK "NEW TABLE"
        text code "wc-2026, ucl-2026-27"
        text format "groups_knockout or league_knockout"
        int match_number_base "WC 0, UCL 10000"
        int_array prediction_types
        timestamptz current_from "picks the current competition"
    }
    competition_teams {
        bigint competition_id PK, FK "NEW TABLE"
        bigint team_id PK, FK
        text group_name "moved from teams"
    }
    match_schedules {
        int match_number PK "still global: WC 1-104, UCL 10001-10189"
        bigint competition_id FK "added"
        text source_match_id "added"
        smallint matchday "added"
        smallint leg "added"
        int first_leg_match_number FK "added"
    }
    teams {
        bigint team_id PK
        text source "added"
        text team_type "added: national or club"
    }
    fixtures {
        bigint fixture_id PK
        text source "added, UNIQUE (source, api_fixture_id)"
    }
    team_standings {
        bigint competition_id PK, FK "added"
        bigint team_id PK, FK
    }
    fixture_results {
        bigint fixture_id FK "unchanged, as is fixture_live_results"
    }
    game_actions {
        int intval "unchanged: match_number of a prediction"
    }
```

*Schema after the migration.* New tables: `competitions`, `competition_teams`. Changed (columns or keys added): `match_schedules`, `teams`, `fixtures`, `team_standings`. Unchanged: `fixture_results`, `fixture_live_results`, `game_actions`.

Each line joins a table to the table it references; the dotted line is the `intval` link, which is not a foreign key. Predictions still point at `match_number`, so no prediction row is rewritten.

**Design rules**

- **Match-number blocks.** Each competition owns a block of match numbers. World Cup 2026 keeps 1–104 and UCL 2026/27 uses 10001–10189. Predictions keep storing `match_number`, and scoring keeps joining on it.
- **Current competition by time.** The current competition is the row with the latest `current_from` that has already passed. Switching means inserting a row, which keeps the insert-only style. Before UCL's switch time, the app keeps showing the finished World Cup. An env variable `CURRENT_COMPETITION_CODE` can override the choice for local and staging use.
- **Source namespaces.** External ids are namespaced by `source`. A UEFA id such as Liverpool's 7889 could clash with an api-football id.
- **Per-competition vs global data.** Data that belongs to a competition (group, standings row, schedule row) carries `competition_id`. Data that is the same everywhere (a team's name and crest) stays global, so a club or country is one `teams` row across all competitions.

### New: `competitions` (static, insert-only)

```sql
CREATE TABLE competitions (
    competition_id        BIGINT      DEFAULT generate_id() PRIMARY KEY,
    code                  TEXT        NOT NULL UNIQUE,  -- 'wc-2026', 'ucl-2026-27'
    name                  TEXT        NOT NULL,         -- shown in page headers
    format                TEXT        NOT NULL CHECK (format IN ('groups_knockout', 'league_knockout')),
    team_type             TEXT        NOT NULL CHECK (team_type IN ('national', 'club')),
    data_source           TEXT        NOT NULL CHECK (data_source IN ('api-football', 'uefa')),
    source_competition_id TEXT        NOT NULL,         -- api-football league id / UEFA competitionId
    source_season         TEXT        NOT NULL,         -- api-football season / UEFA seasonYear
    match_number_base     INTEGER     NOT NULL UNIQUE CHECK (match_number_base % 10000 = 0),
    prediction_types      INT[]       NOT NULL,         -- game types this competition offers
    starts_at             TIMESTAMPTZ NOT NULL,         -- first kickoff we show
    ends_at               TIMESTAMPTZ NOT NULL,         -- final
    current_from          TIMESTAMPTZ NOT NULL UNIQUE   -- becomes the current competition at this time
);
```

| code | name | format | source | match numbers | prediction\_types | current\_from |
| --- | --- | --- | --- | --- | --- | --- |
| `wc-2026` | FIFA World Cup 2026 | groups\_knockout | api-football, league 1, season 2026 | 1–104 | {201, 202, 203} | 2026-06-01 |
| `ucl-2026-27` | UEFA Champions League 2026/27 | league\_knockout | uefa, competitionId 1, seasonYear 2027 | 10001–10189 | {201} | launch time |

### New: `competition_teams` (static, insert-only)

```sql
CREATE TABLE competition_teams (
    competition_id BIGINT NOT NULL REFERENCES competitions(competition_id),
    team_id        BIGINT NOT NULL REFERENCES teams(team_id),
    group_name     TEXT,   -- 'Group A'..'Group L' for the World Cup; NULL for the UCL league phase
    PRIMARY KEY (competition_id, team_id)
);
```

### Changes to existing tables

| Table | Change | Why |
| --- | --- | --- |
| `teams` | Add `source TEXT NOT NULL DEFAULT 'api-football'`. Add `team_type TEXT NOT NULL DEFAULT 'national'`. Replace `UNIQUE (api_team_id)` with `UNIQUE (source, api_team_id)`. Make `group_name` nullable and deprecate it. | UEFA team ids get their own namespace. Clubs stay out of the flag picker and Match the Flag. Group moves to `competition_teams`. |
| `match_schedules` | Add `competition_id` (NOT NULL after backfill), `source_match_id TEXT`, `matchday SMALLINT`, `leg SMALLINT CHECK (leg IN (1,2))` and `first_leg_match_number INTEGER REFERENCES match_schedules`. Allow `'league'` in `round_type`. Add a unique index on `(competition_id, source_match_id)`. | Scopes the schedule, matches API data by id instead of kickoff time, and links the two legs of a tie. |
| `fixtures` | Add `source TEXT NOT NULL DEFAULT 'api-football'`. Replace `UNIQUE (api_fixture_id)` with `UNIQUE (source, api_fixture_id)`. Add `UNIQUE (match_number)`. | UEFA match ids (about 2,049,640) fit in INTEGER but could clash with api-football ids. One fixture per schedule row keeps a match from showing twice or being scored twice. |
| `team_standings` | Add `competition_id`. Change the PK from `team_id` to `(competition_id, team_id)`. | A team can sit in more than one competition's table, for example a country at two World Cups. |

`match_schedules` changes from no-update to updatable for `match_time` and `venue_*` before kickoff. UEFA moves kickoffs, and the prediction lock already reads `match_time`.

**Unchanged:** `fixture_results`, `fixture_live_results`, `game_plays`, `game_actions`, `game_play_results`, the reward-period tables, the user tables and energy. The UEFA result fields map onto the existing FT/AET/PEN and live status values. If group or bracket predictions return for a later competition, add `game_plays.competition_id` then, so their one-per-user rule becomes one per competition. UCL does not need it.

## Migration plan

The migration is one transactional SQL file that only adds things. The largest table it touches has 104 rows, so it finishes in under a second. The only rows it updates are the 104 schedule rows and the World Cup standings rows, which get `competition_id`. No prediction, score, payout or user row is touched.

The repo has no migration runner, only `src/schema.sql`. Add `scripts/migrations/001-competitions.sql` and update `src/schema.sql` to the end state. Fresh installs then need the seed in a new order: `scripts/world-cup-2026-seed.sql` and its generator, `scripts/generate-world-cup-data.ts`, insert the `wc-2026` competitions row first, then teams, `competition_teams`, and schedule rows that carry `competition_id`. Both paths must end with the same 104 schedule rows and 48 memberships.

```sql
-- scripts/migrations/001-competitions.sql
BEGIN;

-- 1. Competitions, with World Cup 2026 as the first row
CREATE TABLE competitions ( /* as in Proposed schema changes */ );
INSERT INTO competitions (code, name, format, team_type, data_source, source_competition_id,
                          source_season, match_number_base, prediction_types,
                          starts_at, ends_at, current_from)
VALUES ('wc-2026', 'FIFA World Cup 2026', 'groups_knockout', 'national', 'api-football', '1',
       '2026', 0, '{201,202,203}', '2026-06-11T19:00:00Z', '2026-07-19T19:00:00Z', '2026-06-01T00:00:00Z');  -- fixed dates: works on an empty schedule

-- 2. Teams: source namespace and team type; group moves to competition_teams
ALTER TABLE teams
  ADD COLUMN source    TEXT NOT NULL DEFAULT 'api-football' CHECK (source IN ('api-football', 'uefa')),
  ADD COLUMN team_type TEXT NOT NULL DEFAULT 'national'     CHECK (team_type IN ('national', 'club')),
  ALTER COLUMN group_name DROP NOT NULL;
ALTER TABLE teams DROP CONSTRAINT teams_api_team_id_key;
ALTER TABLE teams ADD CONSTRAINT teams_source_api_team_id_key UNIQUE (source, api_team_id);

-- 3. Competition membership, backfilled from teams.group_name
CREATE TABLE competition_teams ( /* as in Proposed schema changes */ );
INSERT INTO competition_teams (competition_id, team_id, group_name)
SELECT c.competition_id, t.team_id, t.group_name
FROM   teams t CROSS JOIN competitions c
WHERE  c.code = 'wc-2026';

-- 4. Schedule: competition key, source id, legs
ALTER TABLE match_schedules
  ADD COLUMN competition_id         BIGINT   REFERENCES competitions(competition_id),
  ADD COLUMN source_match_id        TEXT,
  ADD COLUMN matchday               SMALLINT,
  ADD COLUMN leg                    SMALLINT CHECK (leg IN (1, 2)),
  ADD COLUMN first_leg_match_number INTEGER  REFERENCES match_schedules(match_number);
UPDATE match_schedules
SET    competition_id = (SELECT competition_id FROM competitions WHERE code = 'wc-2026');
ALTER TABLE match_schedules ALTER COLUMN competition_id SET NOT NULL;
ALTER TABLE match_schedules DROP CONSTRAINT match_schedules_round_type_check;
ALTER TABLE match_schedules ADD CONSTRAINT match_schedules_round_type_check
  CHECK (round_type IN ('group', 'league', 'knockout'));
CREATE UNIQUE INDEX match_schedules_source_match_uq
  ON match_schedules (competition_id, source_match_id) WHERE source_match_id IS NOT NULL;
CREATE INDEX match_schedules_competition_time_idx ON match_schedules (competition_id, match_time);

-- 5. Fixtures: source namespace
ALTER TABLE fixtures
  ADD COLUMN source TEXT NOT NULL DEFAULT 'api-football' CHECK (source IN ('api-football', 'uefa'));
ALTER TABLE fixtures DROP CONSTRAINT fixtures_api_fixture_id_key;
ALTER TABLE fixtures ADD CONSTRAINT fixtures_source_api_fixture_id_key UNIQUE (source, api_fixture_id);
ALTER TABLE fixtures ADD CONSTRAINT fixtures_match_number_key UNIQUE (match_number);  -- one fixture per schedule row

-- 6. Standings: one table per competition
ALTER TABLE team_standings ADD COLUMN competition_id BIGINT REFERENCES competitions(competition_id);
UPDATE team_standings
SET    competition_id = (SELECT competition_id FROM competitions WHERE code = 'wc-2026');
ALTER TABLE team_standings ALTER COLUMN competition_id SET NOT NULL;
ALTER TABLE team_standings DROP CONSTRAINT team_standings_pkey;
ALTER TABLE team_standings ADD PRIMARY KEY (competition_id, team_id);

COMMIT;
```

Check before running: `SELECT match_number FROM fixtures GROUP BY 1 HAVING count(*) > 1` returns no rows, or the new unique key on `fixtures` fails. Check after running: `competition_teams` has 48 rows, `match_schedules` has 0 rows with NULL `competition_id`, and `team_standings` has the same row count as before. The constraint names above are Postgres defaults. Confirm them with `\d teams` before the first run.

**Order of work**

1. Run the migration. The current code still works afterwards, because its queries never name the new columns and it never inserts into the schedule. The only writer that breaks is `fetch-standings`, whose upsert uses `ON CONFLICT (team_id)`. That job is already unscheduled.
2. Deploy the competition-aware code. With only `wc-2026` in the table, the app looks exactly as it does today.
3. Stage the UCL before it goes live. Set `CURRENT_COMPETITION_CODE=wc-2026`, insert the `ucl-2026-27` row with `current_from` at the planned launch time, and run the new `scripts/sync-competition.ts ucl-2026-27` to load the 36 clubs, their crests, the schedule and the standings. Check that there are 36 clubs and 36 standings rows. On staging, also check that an upcoming fixture accepts a match pick, and that a World Cup player still sees their old picks while group and bracket writes are rejected. Then remove the override.
4. Keep the current reward `tournaments` row active until the end of the UCL, and create no new period. Check its exact end timestamp: it must fall after the final's result is in, so no earlier than 6 Jun 2027 12:00 UTC. The final kicks off on the evening of 5 Jun, so a period ending at midnight on 5 Jun would pay out before it. `getActiveTournament()` throws when none is active, which breaks both games and predictions.
5. Schedule the four football jobs again in `src/index.ts`.

**Rollback**

- **Before step 3:** redeploy the old code and leave the schema in place.
- **After step 3:** set `CURRENT_COMPETITION_CODE=wc-2026` on the competition-aware release to go back to the World Cup view without losing UCL data. Once any UCL pick exists, keep the UCL schedule rows and their `source_match_id` values: deleting them frees match numbers that a later import could give to different matches, and old picks would then point at the wrong games. Going back to the old code is safe only before the first UCL pick. In that case, first delete the UCL rows in FK order: `fixture_results` and `fixture_live_results` → `fixtures` → `match_schedules` → `team_standings` → `competition_teams` → club `teams` → the competition row. Otherwise old `/teams` would list clubs.
- **Full schema rollback:** run steps 6 to 1 in reverse (drop the columns and tables, restore the old constraints). This is possible only while no `source = 'uefa'` rows exist.

## Data ingestion

The four football jobs stay, but they stop calling api-football directly. Each job reads the current competition and calls that competition's source adapter. UCL uses a new UEFA adapter that reads the same public JSON feeds uefa.com uses. The World Cup code moves, unchanged, behind an api-football adapter that serves only the finished World Cup. UEFA is the only live source, because the api-football key is no longer active.

```ts
// src/sources/types.ts
interface CompetitionSource {
  fetchMatches(): Promise<SourceMatch[]>;                    // whole season, placeholders included
  fetchMatchesByIds(ids: string[]): Promise<SourceMatch[]>;  // live polling
  fetchStandings(): Promise<SourceStanding[]>;
}

interface SourceMatch {
  sourceMatchId: string;
  kickoff: string;                                 // ISO UTC
  roundType: 'group' | 'league' | 'knockout';
  round: string;                                   // 'League Phase - Matchday 6', 'Round of 16', ...
  matchday: number | null;
  leg: 1 | 2 | null;
  firstLegSourceMatchId: string | null;
  venueName: string; venueCity: string;
  home: SourceTeam | null; away: SourceTeam | null; // null while the slot is a placeholder
  live: { status: 'NS' | '1H' | 'HT' | '2H' | 'ET' | 'P' | 'FT'; home: number; away: number } | null;
  final: { status: 'FT' | 'AET' | 'PEN'; home: number; away: number;
           penHome: number | null; penAway: number | null } | null;
}
```

### UEFA endpoints

| Need | Endpoint | Cadence |
| --- | --- | --- |
| Round calendar | `comp.uefa.com/v2/rounds?competitionId=1&seasonYear=2027` | At seed time, then daily |
| Schedule, teams, results | `match.uefa.com/v5/matches?competitionId=1&seasonYear=2027&phase=TOURNAMENT&offset=0&limit=200&order=ASC` | Every 30 min. About 3.4 MB for 144 matches, so page with offset and limit. |
| Live scores | `match.uefa.com/v5/matches?matchId=<id>,<id>,…` | Every 60 s, only within ±4 h of a kickoff (same gate as today) |
| Standings | `standings.uefa.com/v1/standings?competitionId=1&seasonYear=2027` | Within 1 h after any match finishes (same gate as today) |

We tested all four on 2 Dec 2026. The match feed has 144 league-phase matches (90 FINISHED, 54 UPCOMING) and the standings feed has one 36-team group named "League". Date-range filters (`fromDate`/`toDate`) return 404, so live polling goes by `matchId`.

### Field mapping

| UEFA field | Cupmaster column | Note |
| --- | --- | --- |
| `id` | `match_schedules.source_match_id`, `fixtures.api_fixture_id` with `source = 'uefa'` |  |
| `kickOffTime.dateTime` | `match_schedules.match_time` | Updated while the match is UPCOMING |
| `round.mode` GROUP / KNOCK\_OUT / FINAL | `round_type` league / knockout / knockout |  |
| `round.metaData.name`, `matchday.sequenceNumber` | `round`, `matchday` | e.g. "League Phase - Matchday 6". `matchday` is stored for the league phase only: knockout matchdays run MD9–MD17 and the final's `sequenceNumber` is 1 |
| `type` FIRST\_LEG / SECOND\_LEG / GROUP\_STAGE / SINGLE | `leg` 1 / 2 / NULL / NULL | League matches are GROUP\_STAGE; only the final is SINGLE |
| `relatedMatches[0].id` on a second leg | `first_leg_match_number` | Looked up through `source_match_id` |
| `stadium.translations.name.EN`, `stadium.city.translations.name.EN` | `venue_name`, `venue_city` |  |
| `homeTeam.id`, `awayTeam.id` | `fixtures.team1_id`, `team2_id` | The fixture row is created only when neither side `isPlaceHolder` |
| `internationalName`, `teamCode`, `logoUrl` | `teams.team_name`, `country_code`, `logo` | `logo = 'uefa-<id>.png'`, so it cannot collide with api-football file names |
| `score.total` | `team1_score`, `team2_score` | Includes extra time |
| `score.penalty` | `team1_penalty`, `team2_penalty` | Only on a second leg or the final. UEFA repeats tie data on both legs. |
| League match or first leg: always FT. Second leg or final: PEN if `score.penalty` is set; AET if `score.regular` differs from `score.total`, or the deciding reason (`winner.aggregate.reason` on a second leg, `winner.match.reason` on the final) is `WIN_ON_EXTRA_TIME`; else FT. | `fixture_results.status_short` | UEFA repeats the aggregate reason on both legs: Galatasaray's 5–2 first-leg win over Juventus carries `WIN_ON_EXTRA_TIME`. `winner.match.reason` does not flag extra time: Juventus 3–2 Galatasaray (3–0 after 90 minutes) says `WIN_REGULAR`. Checked against all 2025/26 knockout matches on 8 Dec 2026. |
| `status` UPCOMING / LIVE / FINISHED, live `phase` | `fixture_live_results`, `fixture_results` | `phase` is mapped by keyword (PENALT→P, EXTRA→ET, HALF\_TIME→HT, SECOND→2H, else 1H). The live phase values still need to be checked on a live matchday; any LIVE value shows the match as live |
| standings `items[]`: `rank`, `played`, `won`, `drawn`, `lost`, `goalsFor`, `goalsAgainst`, `goalDifference`, `points` | `team_standings` | `rank` is 1–36 |

### Match numbers

The sync job gives each new UEFA match the next free number in the competition's block (`match_number_base + 1` upwards) and never renumbers. League-phase matches are numbered by kickoff and then by UEFA id at seed time. Knockout matches get the next numbers as UEFA publishes them. The UI sorts by `match_time`, so the order of numbers does not matter. The sync takes `pg_advisory_xact_lock` on the competition id before it gives out numbers, so an initial import and a scheduled run can overlap or retry safely.

### Failure handling

- **Unofficial feeds.** These are uefa.com's own feeds, not a published API, and could change without notice. Every response is validated with zod. If validation fails, the job writes nothing for that run and logs one error line. Stored data stays as it was. UEFA's terms also forbid this kind of collection; see the risks table.
- **No second source.** There is no fallback API. When a match is 3 h past kickoff without a FINISHED result, the live job logs a warning. That way a missing result is spotted the same evening, and the manual script below can fill it in.
- **Manual results and corrections.** A small admin script inserts a `fixture_results` row by match number when the feed misses a result. Correcting a wrong result is the one exception to insert-only. Before the reward period is paid out, the script, in one transaction, subtracts each affected play's score from `user_numbers.total_score`, deletes that match's `game_play_results` rows and replaces its `fixture_results` row. The scorer re-scores the match on its next run. After payout, a result is final.
- **Load on UEFA.** Send a normal User-Agent and keep the cadences above. Live and standings polling skip days without matches, as the current jobs already do. Schedule sync keeps running all season, every 30 minutes on match days and every 6 hours otherwise: knockout matches appear only after each draw, when the database may hold no upcoming match at all.
- **Crests.** Download them once at seed time into `src/frontend/public/assets/team-logos/` rather than linking to `img.uefa.com` from every page view. Self-hosting was confirmed on 8 Dec 2026.

## Application changes

The backend gains one idea, the current competition, and every football read and write is scoped to it. The frontend loads the competition once and picks its Standings layout from `format`. Fixtures keeps its page and adds round and leg labels. Games does not change.

### API contract

| Endpoint | Today | After |
| --- | --- | --- |
| `GET /competitions/current` | — | New. Returns `code`, `name`, `format`, `team_type`, `prediction_types`, `starts_at`, `ends_at`. |
| `GET /fixtures` | All 104 World Cup matches | Matches of the current competition only. Adds `matchday`, `leg`, `first_leg_match_number`, `team1_aggregate`, `team2_aggregate`. `round_type` can be `'league'` and `team.group_name` can be null. |
| `GET /standings` | 48 rows, group then rank | Rows of the current competition. `group_name` is null for the UCL league table. |
| `GET /teams` | All teams | National teams only (`team_type = 'national'`), so sign-up and profile flag pickers keep the same 48 entries. |
| `GET /competitions/current/teams` | — | New. Teams in the current competition, for Standings. |
| `GET /predictions` | All of a user's predictions | Match predictions for the current competition's matches. Group and bracket entries are null unless the competition offers them. |
| `POST /predictions/submit`, `/submitChange` | `match_number` 1–104; group and bracket hard-coded as closed | 403 if the game type is not in `prediction_types`, and always for group and bracket picks, which stay closed. 409 `match_started` if the match has started or belongs to another competition. |

### Backend

| File | Change |
| --- | --- |
| `src/db/competitions.ts` (new) | `getCurrentCompetition()`, cached for 60 s, honouring `CURRENT_COMPETITION_CODE`. |
| `src/db/fixtures.ts` | `fetchAllFixtures(competitionId)`: filter on `ms.competition_id` and take the group from `competition_teams`. `buildTeam` must stop returning null when the group is null: a club without a group is still a known team, and a null team shows as TBD and blocks picks. A second leg self-joins its first leg to compute the aggregate. Goals are summed by team id, not by team1/team2 slot, because home and away swap between legs. |
| `src/db/standings.ts` | Scope to the competition. Upsert `ON CONFLICT (competition_id, team_id)`. Resolve api ids by `(source, api_team_id)`. |
| `src/db/teams.ts`, `src/db/game-plays.ts` | `/teams` and `buildMatchTheFlagStart` add `WHERE team_type = 'national'`, so the Games page stays as it is. |
| `src/db/predictions.ts` | `hasMatchStarted` also checks `competition_id` and fails closed. `getUserPredictions` joins `match_schedules` to filter by competition. `processKnockoutPredictions` scopes "the final" to its own competition, not `max(match_number)` over everything. |
| `src/webserver/routes/predictions.ts` | zod accepts any positive `match_number`. Keep `groupPredictionsClosed` as it is on both `submit` and `submitChange`, and add a `prediction_types` check on top: a type must be offered by the current competition and still open. A membership check alone would reopen World Cup group and bracket picks whenever `wc-2026` is current, for example after a rollback, and each new one awards 350 points at once. |
| `src/jobs/*` | `fetch-fixtures` becomes `sync-schedule`: it upserts schedule rows by `source_match_id` and inserts fixtures once both teams are known. All four jobs read the current competition, use its adapter, and stop doing work one day after `ends_at`. |

**Match outcome rule.** A UCL match is scored the way UEFA records it (`winner.match` in the match feed):

- The result is the score at the final whistle, extra time included (`score.total`). The aggregate, and who goes through, do not count. Example from last season: Juventus 3–2 Galatasaray after extra time counts as a Juventus win, although Galatasaray went through 7–5 on aggregate.
- A draw is possible in every match except the final. A second leg that is level after extra time is a draw, even though a shootout then decides the tie.
- Only the final, a single match, is decided by its shootout. UEFA records the 2026 final (Paris 1–1 Arsenal, 4–3 on penalties) as a Paris win.

`processFinishedMatchPredictions` and the match card's `actualOutcome` let penalties decide a level match only when `match_schedules.leg IS NULL`. Every World Cup match has no leg, so World Cup scoring does not change. UCL match numbers never collide with World Cup numbers.

### Fixtures page

- `TOURNAMENT_START` (2026-06-11) becomes `competition.starts_at`. If the selected day has no match, the page opens on the next day that has one.
- The date scroller now spans nine months (8 Sep 2026 to 5 Jun 2027) instead of five weeks. Show only days that have matches, plus a "next matchday" jump.
- The match card shows a crest in place of the flag. It also shows a round label, e.g. "MD6", "Round of 16 · 1st leg", or "Round of 16 · 2nd leg · agg 3–2". The group badge appears only when `round_type = 'group'`.
- On knockout matches, the confirm modal states the match outcome rule in one line, e.g. "Extra time counts. Penalties decide only the final." The Draw button is hidden for the final, which always has a winner.

### Standings page

- `format = 'groups_knockout'` (World Cup): today's page, unchanged.
- `format = 'league_knockout'` (UCL), two tabs:
  - **League phase:** one 36-row table, built from the competition's members in UEFA rank order rather than grouped by name. Today's `groupKeyFromName` calls `.replace()` on the group name, which is null for clubs. Three bands: 1–8 Round of 16, 9–24 play-offs, 25–36 out. It can reuse `GroupTable` with a `zones` prop.
  - **Knockout:** a tie-based bracket of play-offs (8 ties), Round of 16 (8), quarter-finals (4), semi-finals (2) and the final. Each tie shows both legs and the aggregate. `KnockoutBracket` currently takes single matches and fixed rounds from r32 to the final, so it needs a tie mode.
  - The default tab is League phase until 27 Jan 2027 and Knockout after that.
  - No prediction call-to-action appears, because 202 and 203 are not in `prediction_types`.
- The subtitle ("FIFA World Cup 2026™" today) becomes `competition.name`.

### Other frontend

- `AppStore` loads `/competitions/current` once and exposes it.
- `types/index.ts`: `GroupId` becomes `string`, and `ApiFixture` gets the new optional fields.
- `HelpPage` and `LandingPage` copy take the competition name instead of a hard-coded World Cup.
- `GamesPage`, the trivia, guess-the-player and Match the Flag games, and the claim flow do not change.

## Smart contract and rewards

No contract change and no redeploy are needed. `CupMasterGame.sol` knows nothing about matches, competitions or tournaments. It sells items by `itemTypeId` (`buy`), pays signed claims (`claim`, with `SEED` + `keccak256("claim")` + action id + recipient + token + amount), and emits logs. The UCL flow uses these exactly as the World Cup did.

- **Energy.** Match prediction (201) costs 0 and sign-up grants 1,000 energy. Each prediction spends 1. A World Cup player could have spent at most 104, so at least 896 remain, which is more than UCL's 189 matches. Prices and on-chain items do not change.
- **Rewards.** Payouts come from reward periods (`tournaments`), not from competitions. `process-tournament` keeps ranking players inside a period, signing claims and rolling unspent revenue over. No new period is created. The current reward period runs until the end of the UCL, so it pays out once, after the final (step 4 of the migration plan). The job ranks only plays that have a result, so it must also wait while any match prediction in the period is for a match that has kicked off but has no result yet.
- **Leaderboard.** The overall leaderboard sums `user_numbers.total_score` over all time, so World Cup points carry into the UCL season. The "Active Tournament" tab currently shows the same overall list. `fetchActiveLeaderboard()` already exists and would give a per-period list. Decided on 8 Dec 2026: keep both tabs as they are, with no reset for the UCL.

## Rollout and risks

Release 1 goes live on Mon 7 Dec 2026, a day before the first Matchday 6 kickoff (Tue 8 Dec, 17:45 UTC), so 99 matches can be predicted. Anything that predicting and scoring a match doesn't need moves to Release 1.1 (before MD7 on 19 Jan) or Release 2 (before the play-offs on 16 Feb).

1. **Release 1, live by Mon 7 Dec 2026.** Only what predicting and scoring a match needs:
   - The migration and the `ucl-2026-27` row, with `current_from` set to 7 Dec 2026.
   - Competition-scoped `/fixtures`, `/predictions` and `/standings`, plus the `team_type` filter for `/teams` and Match the Flag.
   - UEFA sync for the schedule, results, standings and live scores, with crests downloaded at seed time. The 30-minute schedule sync also writes final results for FINISHED matches. If live polling slips, predictions are still scored within 30 minutes.
   - Fixtures page: crests and round labels. Standings page: the 36-club table as a single `GroupTable`, without zone bands.
   - No new reward period. Check that the current one ends no earlier than 6 Jun 2027 12:00 UTC.
2. **Matchday 6 (8–9 Dec):** check the UEFA live status and minute fields against the mapping. Confirm each finished match is scored within 30 minutes.
3. **Release 1.1, before MD7 (19 Jan 2027):** anything from Release 1 that slipped, zone bands on the league table, a date scroller limited to match days with a "next matchday" jump, and competition-neutral Help and Landing copy.
4. **Release 2, by 15 Feb 2027:** tie-based knockout bracket, aggregate on second-leg cards, and the match outcome rule for knockout matches (scoring, match card, confirm-modal text, no Draw button in the final).

| Risk | Effect | Mitigation |
| --- | --- | --- |
| UEFA changes or blocks its feeds | No new results, so predictions stay unscored | zod validation that writes nothing on failure, a warning when a result is 3 h overdue, manual result script |
| UEFA's terms (section 6.2) allow personal, non-commercial viewing only, and forbid automated collection into a database | UEFA can demand that we stop using its data and crests | Decided on 8 Dec 2026: go ahead with the UEFA feeds while the owner asks UEFA for written permission. If UEFA refuses, license a data provider; the source adapter keeps that switch to one module. |
| Live fields differ from what we expect | Wrong or missing live scores on the first matchday | All mapping sits in one function, and final scoring reads only FINISHED data |
| Old code reads all teams and fixtures | Clubs in the flag picker, UCL matches in World Cup views | Scoped queries and the `team_type` filter ship before any UCL row is inserted |
| Club crests are trademarks | Takedown request | Self-hosted by decision (8 Dec 2026), but covered by the same terms as the data (row above). If a club objects, delete its file and show a neutral placeholder. |
| Kickoff moves after users predicted | Lock time out of date | The schedule stays updatable before kickoff, and the lock reads `match_time` |

## Sources

- [UEFA Champions League standings](https://www.uefa.com/uefachampionsleague/standings/)
- [UEFA rounds feed, 2026/27](https://comp.uefa.com/v2/rounds?competitionId=1&seasonYear=2027)
- [UEFA matches feed, 2026/27 tournament phase](https://match.uefa.com/v5/matches?competitionId=1&seasonYear=2027&phase=TOURNAMENT&offset=0&limit=200&order=ASC)
- [UEFA standings feed, 2026/27](https://standings.uefa.com/v1/standings?competitionId=1&seasonYear=2027)
- [UEFA terms and conditions, section 6.2](https://www.uefa.com/termsconditions/)
- Code read: `src/schema.sql`, `src/db/*.ts`, `src/jobs/*.ts`, `src/webserver/routes/*.ts`, `src/frontend/src/pages/{FixturePage,StandingsPage}.tsx`, `cupmaster-contracts/contracts/CupMasterGame.sol`
