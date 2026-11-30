# ClickRush MVP 0.5.1 — Shared active-match state foundation

## Included
- New `RedisActiveMatchStore` with atomic Lua operations for match creation, player ownership indexing, compare-and-set lifecycle transitions, sequenced score updates, idempotent finalization claims, state reads, recovery enumeration, and cleanup.
- Redis player index prevents one player from being admitted to two active matches at the shared-store boundary.
- Active match documents include match timing, player scores/sequences, connectivity metadata, final status and result payload.
- PostgreSQL remains the durable store for completed match records.

## Important integration boundary
This release adds and tests the shared Redis repository contract, but does **not yet replace** the runtime's process-local `matches`, `playerMatch`, private-room maps, timers, or reconnect ownership in `server.js`. The current live server still uses its local maps as its runtime authority. Consequently, this release is not yet safe for multiple active game-server coordinators. Keep the 0.5.0 single-coordinator lease enabled.

The next integration step must route every public/private match lifecycle operation through this repository, recover timers from stored deadlines, and only then remove the single-coordinator restriction. The store's Lua behavior has been contract-tested with a deterministic Redis double; it still requires integration testing against a real Redis 7 instance before production use.

## Verification
- Node unit tests exercise atomic contract behavior using a deterministic Redis test double.
- These tests do not replace Redis-server integration or multi-process failure tests.
