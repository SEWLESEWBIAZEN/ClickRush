BEGIN;
CREATE TABLE IF NOT EXISTS auth_sessions (
  id uuid PRIMARY KEY,
  player_id uuid NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS auth_sessions_player_active_idx
  ON auth_sessions(player_id, expires_at)
  WHERE revoked_at IS NULL;
COMMIT;
