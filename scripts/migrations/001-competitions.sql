-- ============================================================
-- 001 — Multi-competition support (see docs/champions-league-design.md)
--
-- Adds `competitions` and `competition_teams`, scopes the football tables to a
-- competition, and records FIFA World Cup 2026 as the first competition. Only
-- adds things (tables, nullable columns, wider constraints) and backfills the
-- World Cup rows. No prediction, score, payout or user row is touched.
--
-- Check before running (must return no rows, or step 5 fails):
--   SELECT match_number FROM fixtures GROUP BY 1 HAVING count(*) > 1;
--
-- Check after running:
--   SELECT count(*) FROM competition_teams;                              -- 48
--   SELECT count(*) FROM match_schedules WHERE competition_id IS NULL;   -- 0
--   SELECT count(*) FROM team_standings;                                 -- same as before
--
-- Run:  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/migrations/001-competitions.sql
-- ============================================================

BEGIN;

-- 1. Competitions, with World Cup 2026 as the first row --------------------
CREATE TABLE competitions (
    competition_id        BIGINT      DEFAULT generate_id() PRIMARY KEY,
    code                  TEXT        NOT NULL UNIQUE,  -- 'wc-2026', 'ucl-2026-27'
    name                  TEXT        NOT NULL,         -- shown in page headers
    format                TEXT        NOT NULL CHECK (format IN ('groups_knockout', 'league_knockout')),
    team_type             TEXT        NOT NULL CHECK (team_type IN ('national', 'club')),
    data_source           TEXT        NOT NULL CHECK (data_source IN ('api-football', 'uefa')),
    source_competition_id TEXT        NOT NULL,         -- api-football league id / UEFA competitionId
    source_season         TEXT        NOT NULL,         -- api-football season / UEFA seasonYear
    match_number_base     INTEGER     NOT NULL UNIQUE CHECK (match_number_base >= 0 AND match_number_base % 10000 = 0),
    prediction_types      INT[]       NOT NULL,         -- game types this competition offers
    starts_at             TIMESTAMPTZ NOT NULL,         -- first kickoff we show
    ends_at               TIMESTAMPTZ NOT NULL,         -- final
    current_from          TIMESTAMPTZ NOT NULL UNIQUE   -- becomes the current competition at this time
);

INSERT INTO competitions (code, name, format, team_type, data_source, source_competition_id,
                          source_season, match_number_base, prediction_types,
                          starts_at, ends_at, current_from)
VALUES ('wc-2026', 'FIFA World Cup 2026', 'groups_knockout', 'national', 'api-football', '1',
        '2026', 0, '{201,202,203}',
        '2026-06-11T19:00:00Z', '2026-07-19T19:00:00Z', '2026-06-01T00:00:00Z');

-- 2. Teams: source namespace and team type; group moves to competition_teams
ALTER TABLE teams
  ADD COLUMN source    TEXT NOT NULL DEFAULT 'api-football' CHECK (source IN ('api-football', 'uefa')),
  ADD COLUMN team_type TEXT NOT NULL DEFAULT 'national'     CHECK (team_type IN ('national', 'club')),
  ALTER COLUMN group_name DROP NOT NULL;
ALTER TABLE teams DROP CONSTRAINT teams_api_team_id_key;
ALTER TABLE teams ADD CONSTRAINT teams_source_api_team_id_key UNIQUE (source, api_team_id);

-- 3. Competition membership, backfilled from teams.group_name -------------
CREATE TABLE competition_teams (
    competition_id BIGINT NOT NULL REFERENCES competitions(competition_id),
    team_id        BIGINT NOT NULL REFERENCES teams(team_id),
    group_name     TEXT,   -- 'Group A'..'Group L' for the World Cup; NULL for the UCL league phase
    PRIMARY KEY (competition_id, team_id)
);
INSERT INTO competition_teams (competition_id, team_id, group_name)
SELECT c.competition_id, t.team_id, t.group_name
FROM   teams t CROSS JOIN competitions c
WHERE  c.code = 'wc-2026';

-- 4. Schedule: competition key, source id, legs -----------------------------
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

-- 5. Fixtures: source namespace, one fixture per schedule row ---------------
ALTER TABLE fixtures
  ADD COLUMN source TEXT NOT NULL DEFAULT 'api-football' CHECK (source IN ('api-football', 'uefa'));
ALTER TABLE fixtures DROP CONSTRAINT fixtures_api_fixture_id_key;
ALTER TABLE fixtures ADD CONSTRAINT fixtures_source_api_fixture_id_key UNIQUE (source, api_fixture_id);
ALTER TABLE fixtures ADD CONSTRAINT fixtures_match_number_key UNIQUE (match_number);

-- 6. Standings: one table per competition ----------------------------------
ALTER TABLE team_standings ADD COLUMN competition_id BIGINT REFERENCES competitions(competition_id);
UPDATE team_standings
SET    competition_id = (SELECT competition_id FROM competitions WHERE code = 'wc-2026');
ALTER TABLE team_standings ALTER COLUMN competition_id SET NOT NULL;
ALTER TABLE team_standings DROP CONSTRAINT team_standings_pkey;
ALTER TABLE team_standings ADD PRIMARY KEY (competition_id, team_id);

COMMIT;
