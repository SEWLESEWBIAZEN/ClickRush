# ClickRush MVP 0.4 — Identity and persistent profiles

## Implemented in this release
- PostgreSQL `players` table and startup schema initialization.
- Email/password registration and login endpoints.
- Password hashing using Node.js scrypt with a random per-user salt.
- Signed HMAC-SHA256 player session token (superseded by expiring, revocable account sessions in 0.4.1).
- Authenticated `GET /api/me` profile and aggregate match statistics.
- Authenticated `GET /api/matches` recent match history.
- `GET /api/leaderboard` aggregate leaderboard for registered, non-suspended accounts.
- Basic per-IP sign-in attempt throttling (in-memory; edge rate limiting is still required).
- Account panel in the web app with register, login, profile summary and sign-out.
- Authenticated player name is restored when connecting to multiplayer.

## API
- `POST /api/auth/register` — `{name,email,password,countryCode?}`
- `POST /api/auth/login` — `{email,password}`
- `GET /api/me` — requires `Authorization: Bearer <sessionToken>`
- `GET /api/matches` — requires bearer token
- `GET /api/leaderboard` — requires bearer token
- `GET /api/health` — dependency status

## Setup
Set `DATABASE_URL`, `REDIS_URL` and a strong random `SESSION_SECRET` in `.env`.
Run `docker compose up -d`, then `npm install && npm start`.
The startup path creates the `players` table. An explicit SQL migration is also included at `db/migrations/002-player-accounts.sql`.

## Important limitations
- Email verification, password reset, OAuth, MFA and refresh-token rotation are not implemented. See `RELEASE-0.4.1.md` for session expiration and revocation.
- Account sessions expire after seven days and can be revoked on logout; the signing secret must be stable and strong. Email verification, TLS, edge rate limits and security review are still required before public launch.
- API auth throttling is process-local and must be moved to a shared store or edge gateway before horizontal scaling.
- Matchmaking and match ownership remain process-local. Redis is used for live scoreboards, not distributed matchmaking. Multi-instance coordination is the next milestone and is not claimed complete.
- Match history only includes results whose playerId matches the account UUID. Guest-only records are not account history.
