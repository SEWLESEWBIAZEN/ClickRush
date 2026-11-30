# ClickRush MVP 0.5.3 — Runtime Redis integration

## Included
- Server initializes `RedisActiveMatchStore` alongside the matchmaking store whenever Redis is connected.
- Public matchmaking creates a shared active-match record before announcing the match.
- Private-room creation and player admission persist to the shared active-match repository.
- Match countdown/running transitions are compare-and-set operations in Redis.
- Score batches are validated and committed atomically to Redis before local standings are updated.
- Reconnect/disconnect presence is written to shared match state.
- Match finalization is recorded in Redis and active records are released after the result-retention window.
- Health endpoint reports version 0.5.3.

## Safety boundary
- The coordinator lease remains enabled. This is a single-coordinator runtime with Redis-backed match state, not yet a multi-server deployment.
- Socket ownership, matchmaking claim routing, timer recovery after process restart, and distributed Socket.IO fan-out are not yet solved.
- If Redis is unavailable, non-production mode retains the existing in-memory development fallback. Production still refuses startup without Redis and PostgreSQL.

## Verification
- Node unit tests cover the active-match repository contract, including private-room admission.
- JavaScript syntax checks are required before deployment.
- Real Redis 7 integration and end-to-end Socket.IO tests remain required before production.
