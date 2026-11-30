# ClickRush MVP 0.5.2 — Active-match repository hardening

## Included
- Strict lifecycle transition graph: waiting → countdown → running → finished, with cancellation paths.
- Atomic Redis player-score updates with server sequence validation and bounded batch counts.
- Shared player presence updates for reconnect/disconnect metadata.
- Active-index removal on finalization.
- Ownership-safe cleanup: releasing a match removes only player-index entries still owned by that match.
- Match duration and input validation at the repository boundary.

## Integration status
This release hardens the Redis repository contract and prepares it for runtime adoption. The current `server.js` still uses process-local match maps and the single-coordinator lease. Do not run multiple game-server coordinators yet. Runtime event handlers, restart recovery, distributed Socket.IO routing, and real Redis 7 integration tests remain follow-up work.

## Verification
Run `npm test`. Redis Lua scripts should additionally be exercised against Redis 7 before production rollout.
