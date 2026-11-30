# ClickRush 0.5.4 — Match recovery

## Added
- Startup recovery enumerates active Redis match IDs and reloads match documents.
- Restores player scores, input sequence counters, player-to-match ownership, connection state, and private-room host metadata.
- Resumes countdowns and running-match timers using persisted absolute timestamps.
- Finalizes running matches whose persisted end time elapsed while the server was offline.
- Keeps private waiting rooms recoverable; cancels public waiting matches because their live queue sockets cannot be restored.
- Health endpoint reports version 0.5.4.

## Correctness fix
- Removed an invalid `playerId` reference in the explicit `match:reconnect` presence update; the participant ID is used.

## Operational constraints
- The Redis coordinator lease remains mandatory. Only one game-server process may own active matches.
- Socket.IO rooms and socket connections are not persisted. Players must reconnect with their existing signed session token.
- A restart does not preserve the remaining reconnect-grace interval; recovered participants start disconnected and can reattach.
- Redis recovery is bounded to the first 500 active-index entries per startup.
- No real Redis 7 restart/failover test or multi-instance Socket.IO test is included in this release.
