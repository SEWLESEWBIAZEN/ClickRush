# ClickRush 0.5.5 — Socket.IO Redis adapter foundation

## Added
- Installs `@socket.io/redis-adapter` on startup when Redis is configured.
- Uses dedicated duplicated Redis pub/sub clients; the primary Redis client remains dedicated to application commands and Lua scripts.
- Enables cross-process Socket.IO room broadcasts and adapter-backed room operations.
- Health endpoint exposes `socketAdapter` readiness.
- Graceful shutdown closes the adapter pub/sub clients.

## Correctness fix
- Removed a stale undefined `playerId` presence update in the reconnect handler. The participant ID is the authoritative identifier.

## Operational constraints — important
- The single-coordinator Redis lease is intentionally retained.
- The adapter alone does not make matchmaking or game-input handling horizontally scalable. Match state, `playerMatch`, player socket ownership, countdowns, score validation, and event handlers are still coordinator-local.
- Do not run multiple game coordinators or advertise multi-instance gameplay as supported in this release.
- The adapter enables cross-process room broadcasts as a foundation for the next routing milestone; it is not a complete distributed game-server implementation.
- Install dependencies with `npm install` before startup. Redis must be reachable when `REDIS_URL` is configured.
