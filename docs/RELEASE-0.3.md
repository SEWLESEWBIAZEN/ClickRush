# ClickRush MVP 0.3 release notes

## Added
- Signed stable guest-session tokens using HMAC-SHA256.
- Stable player UUIDs independent of transient Socket.IO connection IDs.
- Reconnect and in-match state recovery within a 20-second grace period.
- Private rooms with six-character invitation codes, a host, and a 2–16 participant cap.
- Host-controlled private match start.
- Reuse of the same server-authoritative match lifecycle and score validation for private rooms.

## Verification
- `node --check server.js`
- `node --check src/multiplayer.js`
- `node --check src/app.js`
- `cd services/match-engine-go && go test ./...`

## Known limitations
- Player sessions and active matches remain in process memory. Restarting the server loses them.
- Signed guest tokens are not full user authentication and have no refresh/revocation endpoint.
- Private-room state is not shared across multiple API instances.
- The Go scoring core remains a tested prototype and is not wired into the Node.js Socket.IO server.
- Full browser E2E and multi-process load tests remain outstanding.
