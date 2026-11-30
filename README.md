# ClickRush Web MVP 0.5.7

A playable clicking game with a first server-authoritative real-time multiplayer mode. The current release supports guest practice and live quick matches of 2–16 players.

## Requirements

- Node.js 18+
- Docker (recommended for Redis and PostgreSQL)

## Run locally

```bash
npm install
cp .env.example .env
# Start optional persistence/cache services
docker compose up -d
npm start
```

Open http://localhost:4173 in two or more browser tabs/devices. In the Live Competition section, choose the same round duration and join matchmaking. The server batches players for up to 2.5 seconds (or starts immediately at 16), runs a synchronized countdown, accepts validated input batches, broadcasts live standings, and finalizes the match.

For local multiplayer without Redis/PostgreSQL, omit their environment variables. Matches still work on one server process, but live rankings and finalized records use process memory and are not durable. Production mode requires both services and a configured `SESSION_SECRET`. To enable them, configure:

```env
REDIS_URL=redis://localhost:6379
DATABASE_URL=postgresql://clickrush:clickrush@localhost:5432/clickrush
```

Redis stores each live match scoreboard in a sorted set (`clickrush:match:<matchId>:scores`) and maintains a 15-second coordinator lease. PostgreSQL stores finalized match results in `live_matches` and account sessions in `auth_sessions`. The server creates these tables on startup; SQL migrations are also supplied.

## Implemented

- Guest practice: 5/10/15/30/60 seconds, mouse/touch/space input, CPS, local personal bests.
- Live quick match: 2–16 players, duration-specific matchmaking, synchronized server countdown and match clock.
- Live standings with Redis sorted-set mirroring.
- Atomic Redis-backed public matchmaking queue admission, cancellation and batch claiming (Lua scripts).
- Server-side input sequence checks, batch-size limits and a conservative click-rate ceiling.
- Final match results and optional PostgreSQL persistence.
- Responsive live scoreboard and match result UI.

## Current limitations

- This is an early multiplayer MVP, not a production anti-cheat system. Browser-generated input cannot prove physical input origin; sophisticated automation still needs layered detection and review.
- Public matchmaking queue membership and batch claiming are Redis-backed and atomic. However, this release deliberately retains a single active match coordinator: a Redis lease rejects a second game-server process. Cross-node command transport and owner-aware socket delivery are now available as foundations, but gameplay command handlers, matchmaking assembly, and match lifecycle remain coordinator-local. Run one API instance.
- Email/password accounts and profile history are implemented. Account sessions expire after seven days and are revocable. Email verification, password reset, OAuth and MFA are not implemented.
- Match recovery reconstructs active match records and timers from Redis after a process restart. Socket connections themselves are not persisted; clients must reconnect with their signed session token.
- Do not expose this build as a cash-prize or wagering platform.

## Environment

See `.env.example`. `PORT` defaults to 4173. Redis and PostgreSQL are optional for local development. Redis is required for production and for the Redis-backed matchmaking path; without it, local development uses an in-memory queue.

## Language strategy: Node.js, Go and Rust

The current Socket.IO gateway remains Node.js. Real-time gameplay is primarily network I/O and coordination; switching languages before load testing is premature. A dependency-free Go scoring-core prototype is included under `services/match-engine-go`. It is tested but not yet connected to the live server.

Go is the preferred candidate for a future dedicated match engine if profiling shows Node event-loop or CPU bottlenecks. Rust remains an option for a demonstrated CPU/memory-critical hotspot, not a default rewrite. See `docs/architecture/ADR-002-game-engine-language.md`.


## MVP 0.3: reconnect and private rooms

- Player identity is now represented by a stable UUID carried in a signed session token.
- The browser stores the token locally and presents it after a socket reconnect or page reload.
- A reconnecting player is reattached to their in-process match and receives the current match state and standings within a 20-second grace period during active matches.
- A private room host can create a six-character invitation code, share it, admit up to 15 additional players, and start the match.
- Private room participants use the same server-authoritative countdown, input validation and live standings as quick matches.

Set `SESSION_SECRET` to a stable cryptographically random value of at least 32 characters. Development may use an ephemeral secret; production refuses to start without the configured secret, Redis and PostgreSQL. Account sessions expire after seven days and are revocable on logout. Reconnect and room state remain process-local; server restart loses active matches.


## MVP 0.4: player accounts and persistent profiles

This release adds email/password registration and login, scrypt password hashing, signed player session tokens, profile statistics, recent match history and a registered-player aggregate leaderboard. The browser includes an account panel. Configure PostgreSQL and `SESSION_SECRET` to use these features. See `docs/RELEASE-0.4.md` for API details and security limitations.

Distributed matchmaking is **not** implemented yet: matchmaking and match ownership are still process-local. Redis stores live scoreboards and enforces a single-active-coordinator lease; this is a safety interlock, not distributed matchmaking.


### Security patch 0.4.1

Account sessions expire after seven days and are stored/revoked in PostgreSQL. Apply `db/migrations/003-auth-sessions.sql`; configure a stable 32+ character `SESSION_SECRET`. The game server uses a Redis coordinator lease to reject a second active instance until distributed matchmaking and match-state ownership are implemented. See `docs/RELEASE-0.4.1.md`.


### MVP 0.5.0: atomic Redis matchmaking queue

Public quick-match queue membership is now stored in Redis sorted sets, with a membership hash and player-routing metadata. Lua scripts atomically reject duplicate queue admission, remove a player from the correct duration queue, and claim a batch of up to 16 players while releasing their queue membership. The server still maps claimed socket IDs to local Socket.IO sockets, so this release retains the 0.4.1 single-coordinator lease. It is not yet safe to run multiple game-server instances.

Queue unit tests cover duplicate admission, cancellation, minimum batch size, queue ordering and the 16-player cap using a deterministic Redis command double. Run `npm test`. Real Redis Lua execution and two-instance integration tests remain required before enabling horizontal scaling.


## 0.5.5 match recovery
Redis now retains the metadata required to reconstruct active match objects after a process restart. On startup, the single coordinator enumerates active match IDs, restores player scores/sequences and player-to-match ownership, restores private-room host metadata, and resumes countdown or running timers using persisted timestamps. Running matches whose end time passed while offline are finalized during recovery. Public waiting matches are cancelled because their live matchmaking sockets cannot be reconstructed; private waiting rooms remain available for players to reconnect.

This is process-restart recovery under the existing single-coordinator lease, not high availability or horizontal scaling. Socket.IO rooms and live socket connections are not persisted. A client must reconnect with its existing session token to rejoin the restored match. See `docs/RELEASE-0.5.5.md`.


## 0.5.6 distributed player ownership registry

Redis now maintains an expiring online-owner lease per player (`serverId`, `socketId`). Each socket claims ownership after identity initialization; the current process refreshes its ownership lease every 10 seconds, and disconnect cleanup releases the lease only if the stored owner token still matches. This compare-and-set cleanup prevents an older socket's delayed disconnect from deleting a newer reconnect's ownership record. The health endpoint reports registry initialization.

**Scaling status:** this is a shared ownership registry foundation, not permission to run multiple game coordinators. The coordinator lease remains mandatory because matchmaking launch, match lifecycle timers, game-input orchestration and local match maps are not yet fully routed through the owner registry. The Socket.IO Redis adapter distributes room broadcasts, but does not by itself route client-to-server game commands to the coordinator. Continue running one game-server process until the remaining routing and failover work is implemented and integration-tested.


## 0.5.7 cross-node command bus foundation

A Redis pub/sub request/response bus now provides node-addressed commands with request IDs, response correlation, handler registration, timeout handling, and graceful cleanup. The server registers a guarded `socket:emit` handler and includes an internal `emitToPlayer` helper that resolves the player's current owner from Redis and delivers to that node. The health endpoint reports node-bus readiness.

This is a routing foundation, not a multi-instance release. Existing game-event handlers, matchmaking batch assembly, match state mutation, and lifecycle timers still execute in the coordinator process. The coordinator lease remains enabled; run only one game-server instance. Cross-node player delivery is not yet used to distribute live matches between independent coordinators. Two-node integration tests against real Redis are still required.
