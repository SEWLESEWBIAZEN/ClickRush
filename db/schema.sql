-- ClickRush multiplayer persistence. server.js creates live_matches automatically;
-- this schema is provided for deployments that prefer explicit migrations.
CREATE TABLE IF NOT EXISTS live_matches (
  id text PRIMARY KEY,
  duration_seconds integer NOT NULL CHECK (duration_seconds IN (10, 15, 30)),
  started_at timestamptz NOT NULL,
  finished_at timestamptz NOT NULL,
  results jsonb NOT NULL DEFAULT '[]'::jsonb
);
CREATE INDEX IF NOT EXISTS live_matches_finished_at_idx ON live_matches (finished_at DESC);
