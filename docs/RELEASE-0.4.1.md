# ClickRush 0.4.1 — Session security hardening

This security patch hardens account sessions before distributed multiplayer work.

## Changes
- Account tokens now carry an explicit account type, session ID, and seven-day expiration.
- Account sessions are persisted in PostgreSQL (`auth_sessions`) and checked on every authenticated HTTP request and Socket.IO player handshake.
- Revoked, expired, unknown, and suspended-account sessions are rejected.
- `POST /api/auth/logout` revokes the current account session server-side; the browser sign-out flow calls it before clearing local credentials.
- Guest identity tokens are distinct from account sessions and expire after 12 hours. They cannot authenticate account APIs.
- Production startup refuses to use a missing or short `SESSION_SECRET`; development may use an ephemeral secret, invalidating sessions after restart.
- Login and registration throttling now use Redis counters when Redis is available, with a process-local development fallback. `X-Forwarded-For` is ignored unless `TRUST_PROXY=true`, preventing arbitrary clients from spoofing the rate-limit IP when no trusted proxy is configured.
- The game server now acquires and renews a Redis-backed coordinator lease. A second instance refuses to start, and a process that loses its lease shuts down, preventing split-brain ownership while match state remains in memory. Production startup also fails closed unless both PostgreSQL and Redis are available.
- Added migration `003-auth-sessions.sql`.

## Compatibility and operational notes
- Existing 0.4 tokens do not contain the new claims and are intentionally rejected. Players must sign in again after upgrading.
- Apply migration 003 before deploying this patch. The current startup path also creates the table idempotently when PostgreSQL is available.
- Keep `SESSION_SECRET` stable across restarts and identical across any app instances that share sessions.
- Account sessions are currently single-token sessions per login, not refresh-token rotation. They expire after seven days; logging out revokes the current token.

## Architecture boundary and next work
- The Redis lease is a safety interlock, not distributed matchmaking. It deliberately enforces one active game-server instance so two instances cannot independently accept players and create conflicting matches.
- Matchmaking queues, active match state, player-to-match ownership, reconnect grace timers, and private-room state remain process-local. A process crash still loses in-progress matches. Do not horizontally scale the game server.
- The next architecture step must replace the single-instance lease with an atomic Redis-backed match coordinator, durable match state/recovery, and cross-instance Socket.IO transport before multiple game-server instances are enabled.
