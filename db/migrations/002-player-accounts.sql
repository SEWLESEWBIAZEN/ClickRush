BEGIN;
CREATE TABLE IF NOT EXISTS players (
  id uuid PRIMARY KEY,
  email text UNIQUE NOT NULL,
  password_hash text NOT NULL,
  display_name varchar(18) NOT NULL,
  country_code char(2),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz,
  suspended_at timestamptz
);
CREATE INDEX IF NOT EXISTS players_country_code_idx ON players(country_code);
CREATE INDEX IF NOT EXISTS live_matches_finished_at_idx ON live_matches(finished_at DESC);
COMMIT;
