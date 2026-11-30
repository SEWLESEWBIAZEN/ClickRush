# ClickRush MVP 0.5.0 — Redis-backed matchmaking queue

## Included

- Public matchmaking queue state moved from process memory to Redis when Redis is configured.
- Lua-backed atomic queue admission prevents duplicate membership across concurrent callers.
- Atomic cancellation removes the player from the duration queue and clears routing metadata.
- Atomic batch claim selects up to 16 players and releases claimed queue memberships.
- Queue metadata records player ID, duration, enqueue time, socket ID, server instance ID and display name.
- Local timeout and socket routing are retained by the active match coordinator.
- In-memory queue remains available for local development without Redis.

## Architecture boundary

This is Phase 1 only. The Redis queue primitives are shared and atomic, but the release still uses the 0.4.1 Redis coordinator lease and therefore permits only one game-server process. The Socket.IO Redis adapter, cross-instance socket management, Redis-backed active match state, crash recovery, and multi-instance failover are not implemented. Do not remove the coordinator lease or run multiple game servers yet.

## Verification

- `node --check server.js`
- `node --check src/matchmaking-store.js`
- `npm test` (includes Redis store contract tests using a deterministic command double)
- `go test ./...`

A live Redis server was not available during packaging. Execute the Lua scripts against a real Redis instance and run concurrent multi-client integration tests before production rollout.

## Upgrade

No PostgreSQL schema migration is required. Configure `REDIS_URL` and `SESSION_SECRET`. The Redis matchmaking keys use the `clickrush:matchmaking` prefix. Existing 0.4.1 queue state was process-local and is not migrated.
