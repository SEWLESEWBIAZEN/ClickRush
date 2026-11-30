# ClickRush 0.5.7 — Cross-node command bus foundation

## Added
- Redis pub/sub node command bus with node-addressed request/response messages.
- Request correlation IDs, timeout handling, remote error propagation, and handler registration.
- Dedicated Redis pub/sub clients isolated from application commands and Socket.IO adapter connections.
- Guarded `socket:emit` handler that verifies the target socket is connected and belongs to the expected player.
- Internal `emitToPlayer` helper that resolves the player's Redis owner record and routes delivery locally or to the owning node.
- Health endpoint reports node-bus readiness.
- Graceful bus shutdown and pub/sub client cleanup.

## Operational constraints
- The single-coordinator lease remains mandatory.
- Existing gameplay commands, matchmaking batch assembly, active-match mutation, and lifecycle timers remain coordinator-local.
- The command bus is a transport primitive; it does not yet make the game loop horizontally scalable.
- No real Redis two-node integration test has been run. Do not run multiple game coordinators in production.
