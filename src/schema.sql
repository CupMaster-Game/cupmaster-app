-- ============================================================
-- CupMaster Backend – PostgreSQL Schema
-- ============================================================

-- Insert only design, no updates or deletes (except user_numbers and fixture_live_results )
-- All IDs are k-orderd 63 bit (42-bit ms timestamp | 21-bit random)

-- ============================================================
-- Functions
-- ============================================================

-- ID generation function (k-ordered, 63-bit, with 42-bit ms timestamp and 21-bit random)
CREATE OR REPLACE FUNCTION generate_id() RETURNS bigint AS $$
DECLARE
  ts bigint;
  rand bigint;
BEGIN
  ts := (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint & x'3ffffffffff'::bigint;
  rand := floor(random() * 2097152)::bigint; -- 2^21
  RETURN (ts << 21) | rand;
END;
$$ LANGUAGE plpgsql;

-- Function to extract timestamp from ID
CREATE OR REPLACE FUNCTION date_from_id(id bigint) RETURNS timestamptz AS $$
BEGIN
  RETURN to_timestamp((id >> 21) / 1000.0);
END;
$$ LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE;

-- Function to generate ID from a given timestamp (for backfilling old records with correct ID ordering)
CREATE OR REPLACE FUNCTION generate_id_at(ts timestamptz) RETURNS bigint AS $$
DECLARE
  ms bigint;
  rand bigint;
BEGIN
  ms := (EXTRACT(EPOCH FROM ts) * 1000)::bigint & x'3ffffffffff'::bigint;
  rand := floor(random() * 2097152)::bigint;
  RETURN (ms << 21) | rand;
END;
$$ LANGUAGE plpgsql STRICT;

-- Deterministic version of generate_id_at this is used for range queries.
-- WHERE id >= generate_id_at('2025-01-01'::timestamptz)          -- rand = 0
--   AND id <  generate_id_at('2025-02-01'::timestamptz, true);   -- rand = max (2097151)
CREATE OR REPLACE FUNCTION generate_id_at_det(ts timestamptz, max_val boolean DEFAULT false) RETURNS bigint AS $$
DECLARE
  ms bigint;
  rand bigint;
BEGIN
  ms := (EXTRACT(EPOCH FROM ts) * 1000)::bigint & x'3ffffffffff'::bigint;
  rand := CASE WHEN max_val THEN 2097151 ELSE 0 END;
  RETURN (ms << 21) | rand;
END;
$$ LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE;

-- ============================================================
-- Tables
-- ============================================================

-- Users (no-update)
CREATE TABLE users (
    user_id      BIGINT      DEFAULT generate_id() PRIMARY KEY,
    address      TEXT        NOT NULL UNIQUE  CHECK (address ~ '^0x[0-9a-f]{40}$'),
    user_source  TEXT        NOT NULL CHECK (user_source IN ('mobile-web', 'web', 'minipay')),
    wallet_info  TEXT        NOT NULL
);

-- A new record is inserted here on a user updated (no-update)
CREATE TABLE user_mutable_data (
    user_change_id  BIGINT    DEFAULT generate_id() PRIMARY KEY,
    user_id         BIGINT    NOT NULL REFERENCES users(user_id),
    name            TEXT      NOT NULL CHECK (char_length(name) >= 3 AND char_length(name) <= 50),
    flag            TEXT      NOT NULL, -- same as teams.logo
    is_banned       BOOLEAN   NOT NULL DEFAULT FALSE
);

-- Football competitions (World Cup 2026, UCL 2026/27, ...) (no-update, static data)
-- The current competition is the row with the latest current_from that has
-- already passed (env CURRENT_COMPETITION_CODE overrides). Each competition owns
-- the match-number block match_number_base+1 .. match_number_base+9999, so
-- match_number stays globally unique and predictions keep pointing at it.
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

-- Teams (countries and clubs) (no-update, static data). One row per team across
-- all competitions; membership and group live in competition_teams.
CREATE TABLE teams  (
    team_id      BIGINT      DEFAULT generate_id() PRIMARY KEY,
    api_team_id  INTEGER     NOT NULL, -- team id in `source`
    team_name    TEXT        NOT NULL CHECK (char_length(team_name) >= 3 AND char_length(team_name) <= 50),
    country_code TEXT        NOT NULL, -- 3-letter code ("BRA"; club code such as "LIV" for clubs)
    logo         TEXT        NOT NULL, -- file name under assets/team-logos/
    group_name   TEXT,                 -- DEPRECATED: use competition_teams.group_name
    source       TEXT        NOT NULL DEFAULT 'api-football' CHECK (source IN ('api-football', 'uefa')),
    team_type    TEXT        NOT NULL DEFAULT 'national'     CHECK (team_type IN ('national', 'club')),
    UNIQUE (source, api_team_id)
);

-- Team membership in a competition (no-update, static data)
CREATE TABLE competition_teams (
    competition_id BIGINT NOT NULL REFERENCES competitions(competition_id),
    team_id        BIGINT NOT NULL REFERENCES teams(team_id),
    group_name     TEXT,   -- 'Group A'..'Group L' for the World Cup; NULL for the UCL league phase
    PRIMARY KEY (competition_id, team_id)
);

-- Matches of every competition. match_number is the global id of a match
-- (World Cup 1..104, UCL 2026/27 10001..). Rows are upserted by the sync job by
-- (competition_id, source_match_id); match_time and venue_* are updated only
-- before kickoff (the prediction lock reads match_time).
CREATE TABLE match_schedules (
    match_number           INTEGER     PRIMARY KEY,
    match_time             TIMESTAMPTZ NOT NULL,
    round_type             TEXT        NOT NULL CHECK (round_type IN ('group', 'league', 'knockout')),
    round                  TEXT        NOT NULL,       -- "Group Stage - 1", "League Phase - Matchday 6", "Round of 16", ...
    venue_name             TEXT        NOT NULL,
    venue_city             TEXT        NOT NULL,
    competition_id         BIGINT      NOT NULL REFERENCES competitions(competition_id),
    source_match_id        TEXT,                       -- match id in the competition's data source
    matchday               SMALLINT,                   -- league-phase matchday (1..8)
    leg                    SMALLINT    CHECK (leg IN (1, 2)), -- NULL for single matches (league, final, World Cup)
    first_leg_match_number INTEGER     REFERENCES match_schedules(match_number) -- set on second legs
);

-- Fixtures (no-update)
CREATE TABLE fixtures (
    fixture_id      BIGINT      DEFAULT generate_id() PRIMARY KEY,
    api_fixture_id  INTEGER     NOT NULL,         -- match id in `source`
    match_number    INTEGER     NOT NULL UNIQUE REFERENCES match_schedules(match_number), -- one fixture per schedule row
    team1_id        BIGINT      NOT NULL REFERENCES teams(team_id), -- home team on the API
    team2_id        BIGINT      NOT NULL REFERENCES teams(team_id), -- away team on the API
    source          TEXT        NOT NULL DEFAULT 'api-football' CHECK (source IN ('api-football', 'uefa')),
    UNIQUE (source, api_fixture_id)
);

-- Fixtures (no-update) (inserted when the match is completed)
-- team{1,2}_score is the score at the end of regulation/extra time. For matches
-- decided by a penalty shootout (status_short = 'PEN') those scores are level and
-- team{1,2}_penalty hold the shootout result (NULL for non-shootout matches).
CREATE TABLE fixture_results (
    fixture_result_id BIGINT      DEFAULT generate_id() PRIMARY KEY,
    fixture_id        BIGINT      NOT NULL UNIQUE REFERENCES fixtures(fixture_id),
    status_short      TEXT        NOT NULL CHECK (status_short IN ('FT', 'AET', 'PEN')),
    team1_score       INTEGER     NOT NULL CHECK (team1_score >= 0),
    team2_score       INTEGER     NOT NULL CHECK (team2_score >= 0),
    team1_penalty     INTEGER     CHECK (team1_penalty >= 0),
    team2_penalty     INTEGER     CHECK (team2_penalty >= 0)
);

-- Live results for fixtures, updated frequently during matches (updateable)
CREATE TABLE fixture_live_results (
    fixture_id         BIGINT      PRIMARY KEY REFERENCES fixtures(fixture_id),
    status_short       TEXT        NOT NULL CHECK (status_short IN ('NS', '1H', 'HT', '2H', 'ET', 'P', 'FT')),
    team1_score        INTEGER     NOT NULL CHECK (team1_score >= 0),
    team2_score        INTEGER     NOT NULL CHECK (team2_score >= 0),
    last_updated       TIMESTAMPTZ NOT NULL
);

-- Standings, one row per team per competition, refreshed from the data source
-- after matches finish (updateable) (recreateable summary → HOT-update friendly).
-- group_name is not stored here; it is derived by joining competition_teams.
-- `rank` is the team's position within its group (World Cup) or in the single
-- league table (UCL, 1..36).
CREATE TABLE team_standings (
    team_id        BIGINT      NOT NULL REFERENCES teams(team_id),
    rank           INT         NOT NULL CHECK (rank > 0),
    played         INT         NOT NULL DEFAULT 0 CHECK (played >= 0),
    win            INT         NOT NULL DEFAULT 0 CHECK (win >= 0),
    draw           INT         NOT NULL DEFAULT 0 CHECK (draw >= 0),
    lose           INT         NOT NULL DEFAULT 0 CHECK (lose >= 0),
    goals_for      INT         NOT NULL DEFAULT 0 CHECK (goals_for >= 0),
    goals_against  INT         NOT NULL DEFAULT 0 CHECK (goals_against >= 0),
    goals_diff     INT         NOT NULL DEFAULT 0,
    points         INT         NOT NULL DEFAULT 0 CHECK (points >= 0),
    last_updated   TIMESTAMPTZ NOT NULL,
    competition_id BIGINT      NOT NULL REFERENCES competitions(competition_id),
    PRIMARY KEY (competition_id, team_id)
) WITH (fillfactor = 80);

-- tournaments (no-update; scripts/close-tournament.ts ends a 'ranking' one early)
-- payout_mode:
--   'ranking'  — when it ends, process-tournament pays the top players from
--                the period's revenue (the model up to the G$ release)
--   'earnings' — players earn G$ per point as they play and claim it
--                (db/earnings.ts); it has a far-future end date
CREATE TABLE tournaments (
    tournament_id           BIGINT DEFAULT generate_id() PRIMARY KEY,
    tournament_start_date   TIMESTAMPTZ   NOT NULL,
    tournament_end_date     TIMESTAMPTZ   NOT NULL,
    payout_mode             TEXT          NOT NULL DEFAULT 'ranking' CHECK (payout_mode IN ('ranking', 'earnings'))
);

-- Tournament Results, added when processed (no-update) (one-to-one, enforced by unique FK)
CREATE TABLE tournament_results (
    tournament_result_id BIGINT DEFAULT generate_id() PRIMARY KEY,
    tournament_id        BIGINT NOT NULL UNIQUE REFERENCES tournaments(tournament_id),
    revenue              NUMERIC NOT NULL CHECK (revenue >= 0), -- USD
    inherited_revenue    NUMERIC NOT NULL CHECK (inherited_revenue >= 0), -- USD inherited from previous tournament
    used_for_payout      NUMERIC NOT NULL CHECK (used_for_payout >= 0), -- USD pool paid out (in TOURNAMENT_PAYOUT_TOKEN_ID)
    processed_at         TIMESTAMPTZ GENERATED ALWAYS AS (date_from_id(tournament_result_id)) STORED
);

-- Individual game sessions, added when game starts (no-update)
CREATE TABLE game_plays (
    game_play_id        BIGINT      DEFAULT generate_id() PRIMARY KEY, -- has start_date in it
    user_id             BIGINT      NOT NULL REFERENCES users(user_id),
    game_type           INT         NOT NULL CHECK (game_type IN (101, 102, 103, 201, 202, 203)),
    tournament_id       BIGINT      NOT NULL REFERENCES tournaments(tournament_id),
    ip_address          INET
);

-- Game plays results (no-update) (one-to-one with game_plays, enforced by unique FK)
CREATE TABLE game_play_results (
    game_play_result_id BIGINT      DEFAULT generate_id() PRIMARY KEY,
    game_play_id        BIGINT      NOT NULL UNIQUE REFERENCES game_plays(game_play_id),
    score               INT         NOT NULL CHECK (score >= 0),
    ended_at            TIMESTAMPTZ GENERATED ALWAYS AS (date_from_id(game_play_result_id)) STORED
);

-- In-game actions (no-update)
-- Predictions will be stored here too. Prediction details will be stored as json in extra_data
CREATE TABLE game_actions (
    game_action_id     BIGINT      DEFAULT generate_id() PRIMARY KEY,
    game_play_id       BIGINT      NOT NULL REFERENCES game_plays(game_play_id),
    action_time        TIMESTAMPTZ NOT NULL,
    action_type        TEXT        NOT NULL,  -- submit_prediction ...
    intval             INT,
    textval            TEXT,
    extra_data         JSONB
);

-- On-chain transactions (no-update) (revenue is present for buy transactions, otherwise 0).
-- revenue is in USD whatever token was paid: stablecoins at face value, G$ ÷ GD_PER_USD_ITEM.
-- Conversion packs and deposits are never revenue.
CREATE TABLE user_transactions (
    transaction_id BIGINT      DEFAULT generate_id() PRIMARY KEY,
    user_id        BIGINT      NOT NULL REFERENCES users(user_id),
    tx_hash        TEXT        NOT NULL UNIQUE, -- uint256 as hex string
    tx_time        TIMESTAMPTZ NOT NULL, -- from block timestamp
    revenue        NUMERIC     NOT NULL DEFAULT 0 CHECK (revenue >= 0),
    event_params   JSONB       NOT NULL
);

-- Energy issuance events,  (no-update)
CREATE TABLE energy_issuance (
    energy_issuance_id BIGINT      DEFAULT generate_id() PRIMARY KEY,
    user_id            BIGINT      NOT NULL REFERENCES users(user_id),
    issuance_type      TEXT        NOT NULL CHECK (issuance_type IN ('signup', 'buy_energy')),
    game_type          INT         NOT NULL CHECK (game_type IN (101, 102, 103, 201, 202, 203)),
    amount             INT         NOT NULL CHECK (amount > 0),
    transaction_id     BIGINT      REFERENCES user_transactions(transaction_id)
);

-- Inventory items (badges....) (no-update)
CREATE TABLE user_items (
    item_id               BIGINT      DEFAULT generate_id() PRIMARY KEY,
    user_id               BIGINT      NOT NULL REFERENCES users(user_id),
    item_type             INT         NOT NULL,
    acquisition_type      TEXT        NOT NULL CHECK (acquisition_type IN ('buy_package', 'achievement_reward')),
    buy_transaction_id    BIGINT      REFERENCES user_transactions(transaction_id)
);

-- Item usage records (no-update) (one per item, only for used items)
CREATE TABLE user_item_usages (
    item_usage_id  BIGINT       DEFAULT generate_id() PRIMARY KEY,
    item_id        BIGINT       NOT NULL UNIQUE REFERENCES user_items(item_id),
    usage_date     TIMESTAMPTZ GENERATED ALWAYS AS (date_from_id(item_usage_id)) STORED
);

-- Reward payouts (no-update)
CREATE TABLE user_payouts (
    payout_id            BIGINT      DEFAULT generate_id() PRIMARY KEY,
    user_id              BIGINT      NOT NULL REFERENCES users(user_id),
    payout_type          TEXT        NOT NULL CHECK (payout_type IN ('tournament_reward', 'conversion', 'earnings')),
    action_id            TEXT        NOT NULL UNIQUE,  -- unique uint256 as hex string
    amount               NUMERIC     NOT NULL,         -- payment token, smallest unit
    payment_token        SMALLINT    NOT NULL, -- 1=USDT, 2=USDC, 3=USDm, 4=G$
    signature            TEXT        NOT NULL,
    tournament_id        BIGINT      REFERENCES tournaments(tournament_id) -- for rewards and earnings
);

-- User claims (no-update) (one-to-one with payouts, enforced by unique FK)
CREATE TABLE user_claims (
    claim_id             BIGINT   DEFAULT generate_id() PRIMARY KEY,
    payout_id            BIGINT   NOT NULL UNIQUE REFERENCES user_payouts(payout_id),
    claim_transaction_id BIGINT   NOT NULL REFERENCES user_transactions(transaction_id)
);

-- Signed deposit requests (no-update). Created when a user asks to convert;
-- holds the backend-signed params for the on-chain deposit() call. The app pays
-- the request by buying the conversion pack priced at `amount` instead (MiniPay
-- blocks deposit()). The deposit_type decides what the deposit is for and
-- whether it produces a payout (see DEPOSIT_TYPES in constants.ts).
-- Conversions (e.g. usdt_to_gd) are paid out as a 'conversion' user_payouts
-- row once confirmed.
CREATE TABLE user_deposits (
    deposit_id            BIGINT      DEFAULT generate_id() PRIMARY KEY, -- has created_at in it
    user_id               BIGINT      NOT NULL REFERENCES users(user_id),
    deposit_type          TEXT        NOT NULL CHECK (deposit_type IN ('usdt_to_gd', 'usdc_to_gd', 'usdm_to_gd', 'gd_to_usdt', 'gd_to_usdc', 'gd_to_usdm')),
    action_id             TEXT        NOT NULL UNIQUE,  -- unique uint256 as hex string
    payment_token         SMALLINT    NOT NULL,         -- token deposited: 1=USDT, 2=USDC, 3=USDm, 4=G$
    amount                NUMERIC     NOT NULL CHECK (amount > 0),  -- deposited token, smallest unit
    quoted_payout_amount  NUMERIC     CHECK (quoted_payout_amount > 0), -- payout token smallest unit; NULL for types without a payout
    signature             TEXT        NOT NULL,
    expires_at            TIMESTAMPTZ NOT NULL          -- frontend must not submit the deposit after this
);

-- Confirmed on-chain deposits (no-update) (one-to-one with user_deposits).
-- The payout (if the deposit type has one) is inserted in the same transaction.
CREATE TABLE user_deposit_confirmations (
    confirmation_id        BIGINT DEFAULT generate_id() PRIMARY KEY,
    deposit_id             BIGINT NOT NULL UNIQUE REFERENCES user_deposits(deposit_id),
    deposit_transaction_id BIGINT NOT NULL REFERENCES user_transactions(transaction_id),
    payout_id              BIGINT UNIQUE REFERENCES user_payouts(payout_id) -- NULL for deposit types without a payout
);

-- Tournament total scores (no-update)
CREATE TABLE tournament_total_scores (
  tournament_score_id BIGINT   DEFAULT generate_id() PRIMARY KEY,
  user_id             BIGINT   NOT NULL REFERENCES users(user_id),
  tournament_id       BIGINT   NOT NULL REFERENCES tournaments(tournament_id),
  total_score         INT      NOT NULL CHECK (total_score >= 0),
  rank                INT      NOT NULL CHECK (rank > 0),
  UNIQUE (user_id, tournament_id)
);

-- Football trivia questions (no-update, static data)
CREATE TABLE football_trivia_questions (
    question_id    INTEGER     PRIMARY KEY,
    category       TEXT        NOT NULL,
    difficulty     TEXT        NOT NULL CHECK (difficulty IN ('Easy', 'Medium', 'Hard')),
    question       TEXT        NOT NULL,
    option_a       TEXT        NOT NULL,
    option_b       TEXT        NOT NULL,
    option_c       TEXT        NOT NULL,
    option_d       TEXT        NOT NULL,
    correct_answer CHAR(1)     NOT NULL CHECK (correct_answer IN ('A', 'B', 'C', 'D'))
);

-- Guess The Player game data (no-update, static data)
CREATE TABLE guess_the_player_data (
    player_id      INTEGER     PRIMARY KEY,
    player         TEXT        NOT NULL,
    hint_1         TEXT        NOT NULL,
    hint_2         TEXT        NOT NULL,
    hint_3         TEXT        NOT NULL,
    hint_4         TEXT        NOT NULL,
    hint_5         TEXT        NOT NULL
);

-- User stats per gametype (updateable) (recreateable summary) (high-churn row → HOT-update friendly)
CREATE TABLE user_numbers (
    user_id           BIGINT  REFERENCES users(user_id),
    game_type         INT     NOT NULL CHECK (game_type IN (101, 102, 103, 201, 202, 203)),
    energy            INT     NOT NULL DEFAULT 0 CHECK (energy >= 0),
    games_played      INT     NOT NULL DEFAULT 0 CHECK (games_played >= 0),
    total_score       BIGINT  NOT NULL DEFAULT 0 CHECK (total_score  >= 0),
    PRIMARY KEY (user_id, game_type)
) WITH (fillfactor = 80);

-- ============================================================
-- Indexes
-- ============================================================

CREATE INDEX ON game_plays (user_id, tournament_id);
CREATE INDEX ON game_plays (tournament_id, game_type);
CREATE UNIQUE INDEX match_schedules_source_match_uq
  ON match_schedules (competition_id, source_match_id) WHERE source_match_id IS NOT NULL;
CREATE INDEX match_schedules_competition_time_idx ON match_schedules (competition_id, match_time);
CREATE INDEX ON energy_issuance (user_id);
CREATE INDEX ON user_items (user_id);
CREATE INDEX ON user_payouts (user_id);
CREATE INDEX ON user_deposits (user_id);
-- For user_mutable_data, we will often query the latest record for a user, so we index by user_id and user_change_id desc to optimize that query
CREATE INDEX idx_user_mutable_data_latest ON user_mutable_data (user_id, user_change_id DESC);

-- ============================================================
-- Views
-- ============================================================

-- Users joined with their latest mutable data + derived created_at.
-- Use this anywhere a read needs name / is_banned / created_at instead of
-- repeating the JOIN LATERAL against user_mutable_data.
CREATE VIEW users_with_data AS
SELECT u.user_id,
       u.address,
       u.user_source,
       u.wallet_info,
       umd.name,
       umd.flag,
       umd.is_banned,
       date_from_id(u.user_id) AS created_at
FROM   users u
JOIN LATERAL (
    SELECT name, flag, is_banned
    FROM   user_mutable_data
    WHERE  user_id = u.user_id
    ORDER BY user_change_id DESC
    LIMIT 1
) umd ON true;
