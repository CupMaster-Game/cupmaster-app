-- ============================================================
-- 002 — UEFA Champions League 2026/27 as the second competition
--
-- Becomes the current competition at `current_from`. To stage it first, set
-- CURRENT_COMPETITION_CODE=wc-2026 on the app, run this file, then
--   node --experimental-strip-types scripts/sync-competition.ts ucl-2026-27
-- and check 36 clubs and 36 standings rows before removing the override.
--
-- Match numbers 10001.. are given out by the sync job (never renumbered).
-- Only match prediction (201) is offered.
--
-- Run:  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/migrations/002-ucl-2026-27.sql
-- ============================================================

INSERT INTO competitions (code, name, format, team_type, data_source, source_competition_id,
                          source_season, match_number_base, prediction_types,
                          starts_at, ends_at, current_from)
VALUES ('ucl-2026-27', 'UEFA Champions League 2026/27', 'league_knockout', 'club', 'uefa', '1',
        '2027', 10000, '{201}',
        '2026-09-08T16:45:00Z', '2027-06-05T19:00:00Z', '2026-12-07T00:00:00Z')
ON CONFLICT (code) DO NOTHING;
