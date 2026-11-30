# ClickRush 0.5.6 — Redis player ownership registry

## Added
- Redis-backed online player ownership records with `serverId`, `socketId`, and an expiring lease.
- Ownership claim during player socket initialization.
- Periodic ownership lease refresh from the owning process.
- Compare-and-set release so a stale socket cannot delete a newer socket's ownership record.
- Health endpoint reports whether the player registry is initialized.

## Correctness fix
- Removed a stale undefined `playerId` reference in the reconnect presence handler; reconnect presence is updated using the resolved participant ID.

## Operational constraints
- The single match-coordinator lease remains enabled.
- This release does not yet route matchmaking launch, game inputs, private-room commands, or match lifecycle operations across multiple coordinators.
- The Socket.IO Redis adapter supports cross-process room broadcasts, but does not automatically forward client events to the process owning the match.
- Do not run multiple game coordinators in production. Horizontal gameplay scaling remains disabled pending end-to-end command routing and two-instance integration tests.
