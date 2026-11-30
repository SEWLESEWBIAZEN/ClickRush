'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHmac, timingSafeEqual, randomBytes, scrypt: scryptCallback } = require('node:crypto');
const { promisify } = require('node:util');
const scrypt = promisify(scryptCallback);
const { Server } = require('socket.io');
const { createClient } = require('redis');
const { Pool } = require('pg');
const { signSessionToken, readSessionToken } = require('./src/session-token');
const { RedisMatchmakingStore } = require('./src/matchmaking-store');
const { RedisActiveMatchStore } = require('./src/active-match-store');
const { installSocketRedisAdapter } = require('./src/socket-redis-adapter');
const { RedisPlayerRegistry } = require('./src/player-registry');
const { RedisNodeBus } = require('./src/redis-node-bus');

const PORT = Number(process.env.PORT || 4173);
const root = path.join(__dirname, 'src');
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
const json = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
const readBody = req => new Promise((resolve, reject) => {
  let raw = ''; req.on('data', chunk => { raw += chunk; if (raw.length > 16384) { reject(new Error('Request body too large')); req.destroy(); } });
  req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { reject(new Error('Invalid JSON')); } });
});
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/')) {
    try {
      if (req.method === 'GET' && url.pathname === '/api/health') return json(res, 200, { ok: true, database: Boolean(pg), redis: Boolean(redis), socketAdapter: Boolean(socketRedisAdapter), playerRegistry: Boolean(playerRegistry), nodeBus: Boolean(nodeBus), version: '0.5.7' });
      if (req.method === 'POST' && url.pathname === '/api/auth/register') {
        if (!pg) return json(res, 503, { error: 'Account registration requires PostgreSQL. Configure DATABASE_URL.' });
        if (!(await consumeAuthRateLimit(req, 'register', 5, 600))) return json(res,429,{error:'Too many account creation attempts. Try again later.'});
        const body = await readBody(req);
        const email = String(body.email || '').trim().toLowerCase();
        const name = safeName(body.name);
        const password = String(body.password || '');
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(res, 400, { error: 'Enter a valid email address.' });
        if (password.length < 10 || password.length > 128) return json(res, 400, { error: 'Password must be 10–128 characters.' });
        if (String(body.name || '').trim().length < 2) return json(res, 400, { error: 'Display name must contain at least 2 characters.' });
        const salt = randomBytes(16).toString('hex');
        const derived = await scrypt(password, salt, 64);
        const hash = `${salt}:${Buffer.from(derived).toString('hex')}`;
        const id = randomUUID();
        try {
          await pg.query('INSERT INTO players(id,email,password_hash,display_name,country_code) VALUES($1,$2,$3,$4,$5)', [id,email,hash,name,String(body.countryCode || '').toUpperCase().slice(0,2) || null]);
        } catch (e) {
          if (e.code === '23505') return json(res, 409, { error: 'An account with this email already exists.' });
          throw e;
        }
        const sessionToken = await createAccountSession(id);
        return json(res, 201, { player: { id, email, name }, sessionToken });
      }
      if (req.method === 'POST' && url.pathname === '/api/auth/login') {
        if (!pg) return json(res, 503, { error: 'Account login requires PostgreSQL. Configure DATABASE_URL.' });
        if (!(await consumeAuthRateLimit(req, 'login', 12, 60))) return json(res,429,{error:'Too many sign-in attempts. Try again in one minute.'});
        const body = await readBody(req);
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');
        const result = await pg.query('SELECT id,email,password_hash,display_name,country_code FROM players WHERE email=$1 AND suspended_at IS NULL', [email]);
        if (!result.rowCount) return json(res, 401, { error: 'Invalid email or password.' });
        const row = result.rows[0]; const [salt, expectedHex] = row.password_hash.split(':');
        const actual = Buffer.from(await scrypt(password, salt, 64)); const expected = Buffer.from(expectedHex, 'hex');
        if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return json(res, 401, { error: 'Invalid email or password.' });
        await pg.query('UPDATE players SET last_login_at=now() WHERE id=$1', [row.id]);
        const sessionToken = await createAccountSession(row.id);
        return json(res, 200, { player: { id: row.id, email: row.email, name: row.display_name, countryCode: row.country_code }, sessionToken });
      }
      const auth = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const session = await verifyToken(auth);
      const playerId = session?.playerId;
      if (!playerId || session.type !== 'account') return json(res, 401, { error: 'Authentication required.' });
      if (req.method === 'POST' && url.pathname === '/api/auth/logout') {
        if (pg && session.sessionId) await pg.query('UPDATE auth_sessions SET revoked_at=now() WHERE id=$1 AND player_id=$2 AND revoked_at IS NULL', [session.sessionId, playerId]);
        return json(res, 200, { ok: true });
      }
      if (req.method === 'GET' && url.pathname === '/api/me') {
        if (!pg) return json(res, 503, { error: 'Profile storage requires PostgreSQL.' });
        const result = await pg.query(`SELECT p.id,p.email,p.display_name,p.country_code,p.created_at,
          COUNT(DISTINCT m.id)::int AS matches_played,
          COALESCE(SUM((r->>'score')::int),0)::int AS total_clicks
          FROM players p LEFT JOIN live_matches m ON m.results @> jsonb_build_array(jsonb_build_object('playerId',p.id::text))
          LEFT JOIN LATERAL jsonb_array_elements(CASE WHEN m.results IS NULL THEN '[]'::jsonb ELSE m.results END) r ON r->>'playerId'=p.id::text
          WHERE p.id=$1 GROUP BY p.id`, [playerId]);
        if (!result.rowCount) return json(res, 404, { error: 'Player profile not found.' });
        const row=result.rows[0]; return json(res,200,{ player:{id:row.id,email:row.email,name:row.display_name,countryCode:row.country_code,createdAt:row.created_at},stats:{matchesPlayed:row.matches_played,totalClicks:row.total_clicks} });
      }
      if (req.method === 'GET' && url.pathname === '/api/matches') {
        if (!pg) return json(res,503,{error:'Match history requires PostgreSQL.'});
        const result = await pg.query(`SELECT id,duration_seconds,started_at,finished_at,results FROM live_matches WHERE results @> jsonb_build_array(jsonb_build_object('playerId',$1::text)) ORDER BY finished_at DESC LIMIT 50`,[playerId]);
        return json(res,200,{matches:result.rows.map(row=>({matchId:row.id,duration:row.duration_seconds,startedAt:row.started_at,finishedAt:row.finished_at,result:row.results.find(x=>x.playerId===playerId)}))});
      }
      if (req.method === 'GET' && url.pathname === '/api/leaderboard') {
        if (!pg) return json(res,503,{error:'Leaderboard requires PostgreSQL.'});
        const result = await pg.query(`SELECT r->>'playerId' AS player_id, MAX(r->>'name') AS name, SUM((r->>'score')::int)::int AS total_clicks, COUNT(*)::int AS matches
          FROM live_matches m CROSS JOIN LATERAL jsonb_array_elements(m.results) r
          INNER JOIN players p ON p.id::text=r->>'playerId'
          WHERE r->>'valid'='true' AND p.suspended_at IS NULL
          GROUP BY r->>'playerId' ORDER BY total_clicks DESC LIMIT 100`);
        return json(res,200,{leaderboard:result.rows});
      }
      return json(res,404,{error:'API route not found.'});
    } catch (error) {
      console.error('API error:',error.message);
      return json(res,400,{error:error.message || 'Request failed.'});
    }
  }
  const pathname = decodeURIComponent(url.pathname);
  const file = path.resolve(root, pathname === '/' ? 'index.html' : `.${pathname}`);
  if (!file.startsWith(root + path.sep) && file !== path.join(root, 'index.html')) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); res.end(data);
  });
});
const io = new Server(server, { cors: { origin: process.env.CORS_ORIGIN?.split(',') || true }, pingInterval: 10000, pingTimeout: 20000 });

let redis = null; let pg = null;
const serverInstanceId = randomUUID();
let matchmakingStore = null;
let activeMatchStore = null;
let socketRedisAdapter = null;
let playerRegistry = null;
let playerRegistryTimer = null;
let nodeBus = null;
let nodeBusClients = null;
const coordinatorLeaseId = randomUUID();
let coordinatorLeaseTimer = null;
(async () => {
  if (process.env.REDIS_URL) {
    try { redis = createClient({ url: process.env.REDIS_URL }); redis.on('error', e => console.error('Redis:', e.message)); await redis.connect();
      matchmakingStore = new RedisMatchmakingStore(redis);
      activeMatchStore = new RedisActiveMatchStore(redis);
      playerRegistry = new RedisPlayerRegistry(redis);
      const { createAdapter } = require('@socket.io/redis-adapter');
      socketRedisAdapter = await installSocketRedisAdapter(io, redis, createAdapter);
      nodeBusClients = { pubClient: redis.duplicate(), subClient: redis.duplicate() };
      await Promise.all([nodeBusClients.pubClient.connect(), nodeBusClients.subClient.connect()]);
      nodeBus = new RedisNodeBus({ ...nodeBusClients, nodeId: serverInstanceId });
      await nodeBus.start();
      nodeBus.register('socket:emit', async payload => {
        if (!payload || typeof payload.socketId !== 'string' || typeof payload.playerId !== 'string' ||
            typeof payload.event !== 'string' || !/^[a-z][a-z0-9:._-]{1,63}$/i.test(payload.event)) {
          throw new Error('INVALID_SOCKET_DELIVERY');
        }
        const target = io.sockets.sockets.get(payload.socketId);
        if (!target?.connected || target.data.playerId !== payload.playerId) return { delivered: false };
        target.emit(payload.event, payload.data);
        return { delivered: true };
      });
      console.log('Redis connected: matchmaking, active-match state, Socket.IO adapter, and node command bus are ready.'); }
    catch (e) { console.error('Redis unavailable; using process memory:', e.message); redis = null; }
  }
  if (process.env.DATABASE_URL) {
    try { pg = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : undefined }); await pg.query(`CREATE TABLE IF NOT EXISTS live_matches (id text PRIMARY KEY, duration_seconds int NOT NULL, started_at timestamptz NOT NULL, finished_at timestamptz NOT NULL, results jsonb NOT NULL)`);
      await pg.query(`CREATE TABLE IF NOT EXISTS players (
        id uuid PRIMARY KEY, email text UNIQUE NOT NULL, password_hash text NOT NULL,
        display_name varchar(18) NOT NULL, country_code char(2),
        created_at timestamptz NOT NULL DEFAULT now(), last_login_at timestamptz,
        suspended_at timestamptz
      )`);
      await pg.query(`CREATE TABLE IF NOT EXISTS auth_sessions (id uuid PRIMARY KEY, player_id uuid NOT NULL REFERENCES players(id) ON DELETE CASCADE, expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz)`);
      await pg.query('CREATE INDEX IF NOT EXISTS auth_sessions_player_active_idx ON auth_sessions(player_id, expires_at) WHERE revoked_at IS NULL');
      await pg.query('CREATE INDEX IF NOT EXISTS live_matches_finished_at_idx ON live_matches(finished_at DESC)'); console.log('PostgreSQL connected: finalized matches are persistent.'); }
    catch (e) { console.error('PostgreSQL unavailable; results remain in process memory:', e.message); pg = null; }
  }
  if (process.env.NODE_ENV === 'production' && (!redis || !pg)) {
    throw new Error('Production requires both Redis and PostgreSQL; refusing unsafe in-memory multiplayer startup.');
  }
  if (redis) {
    const acquired = await redis.set('clickrush:match-coordinator:lease', coordinatorLeaseId, { NX: true, EX: 15 });
    if (acquired !== 'OK') throw new Error('Another ClickRush match coordinator is active. This release is single-instance; refusing to start a second game server.');
    coordinatorLeaseTimer = setInterval(async () => {
      try {
        const renewed = await redis.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('expire', KEYS[1], 15) else return 0 end", { keys: ['clickrush:match-coordinator:lease'], arguments: [coordinatorLeaseId] });
        if (Number(renewed) !== 1) {
          console.error('Lost ClickRush match-coordinator lease; shutting down to prevent split-brain match ownership.');
          server.close(() => process.exit(1));
        }
      } catch (e) {
        console.error('Could not renew match-coordinator lease; shutting down:', e.message);
        server.close(() => process.exit(1));
      }
    }, 5000);
    coordinatorLeaseTimer.unref();
    playerRegistryTimer = setInterval(async () => {
      if (!playerRegistry) return;
      for (const [playerId, socketId] of playerSockets) {
        const socket = io.sockets.sockets.get(socketId);
        if (!socket?.data?.registryToken) continue;
        const refreshed = await playerRegistry.refresh(playerId, socket.data.registryToken).catch(error => {
          console.error('Player ownership lease refresh failed:', error.message); return false;
        });
        if (!refreshed) {
          console.error(`Lost player ownership lease for ${playerId}; disconnecting stale socket.`);
          socket.disconnect(true);
        }
      }
    }, 10000);
    playerRegistryTimer.unref();
  } else if (process.env.NODE_ENV !== 'production') {
    console.warn('Redis is unavailable: local single-process development mode only; do not run multiple instances.');
  }
  if (activeMatchStore) await recoverActiveMatches();
  server.listen(PORT, () => console.log(`ClickRush multiplayer server running at http://localhost:${PORT}`));
})().catch(error => { console.error('ClickRush startup failed:', error.message); process.exit(1); });

const matches = new Map(); const queue = []; const queueSockets = new Map(); const queueBatchTimers = new Map(); const playerMatch = new Map(); const finished = new Map();
const MAX_PLAYERS = 16; const MAX_CPS = 25;
const SESSION_SECRET = process.env.SESSION_SECRET || (process.env.NODE_ENV === 'production' ? '' : randomBytes(32).toString('hex'));
if (SESSION_SECRET.length < 32) throw new Error('SESSION_SECRET must be set to at least 32 characters.');
if (!process.env.SESSION_SECRET) console.warn('SESSION_SECRET not set: using an ephemeral development secret; sessions will reset on restart.');
const ACCOUNT_SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;
const GUEST_SESSION_TTL_SECONDS = 60 * 60 * 12;
const RECONNECT_GRACE_MS = 20000;
const playerSockets = new Map();
const authAttempts = new Map();
async function consumeAuthRateLimit(req, action, limit, windowSeconds) {
  const forwardedIp = process.env.TRUST_PROXY === 'true' ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '';
  const ip = forwardedIp || req.socket.remoteAddress || 'unknown';
  const digest = createHmac('sha256', SESSION_SECRET).update(ip).digest('hex');
  if (redis?.isReady) {
    const key = `clickrush:ratelimit:${action}:${digest}`;
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, windowSeconds);
    return count <= limit;
  }
  const key = `${action}:${digest}`;
  const now = Date.now(); const bucket = authAttempts.get(key) || { count: 0, resetAt: now + windowSeconds * 1000 };
  if (now >= bucket.resetAt) { bucket.count = 0; bucket.resetAt = now + windowSeconds * 1000; }
  bucket.count++; authAttempts.set(key, bucket);
  return bucket.count <= limit;
}
const privateRooms = new Map();
const signToken = payloadData => signSessionToken(payloadData, SESSION_SECRET);
const createAccountSession = async playerId => {
  if (!pg) throw new Error('Account sessions require PostgreSQL.');
  const sessionId = randomUUID();
  const expiresAt = new Date(Date.now() + ACCOUNT_SESSION_TTL_SECONDS * 1000);
  await pg.query('INSERT INTO auth_sessions(id,player_id,expires_at) VALUES($1,$2,$3)', [sessionId, playerId, expiresAt]);
  return signToken({ type: 'account', playerId, sessionId, exp: Math.floor(expiresAt.getTime() / 1000) });
};
const createGuestSession = playerId => signToken({ type: 'guest', playerId, exp: Math.floor(Date.now()/1000) + GUEST_SESSION_TTL_SECONDS });
const verifyToken = async token => {
  const claims = readSessionToken(token, SESSION_SECRET);
  if (!claims) return null;
  if (claims.type === 'guest') return claims;
  if (!pg) return null;
  try {
    const result = await pg.query('SELECT 1 FROM auth_sessions s JOIN players p ON p.id=s.player_id WHERE s.id=$1 AND s.player_id=$2 AND s.revoked_at IS NULL AND s.expires_at > now() AND p.suspended_at IS NULL', [claims.sessionId, claims.playerId]);
    return result.rowCount ? claims : null;
  } catch { return null; }
};
const makeCode = () => randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase();
const safeName = value => String(value || 'Player').replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, 18) || 'Player';
const publicPlayers = match => [...match.players.values()].map(p => ({ id: p.id, name: p.name, score: p.score, connected: p.connected }));
function emitStandings(match) {
  const standings = [...match.players.values()].map(p => ({ id: p.id, name: p.name, score: p.score, connected: p.connected }))
    .sort((a,b) => b.score - a.score || a.name.localeCompare(b.name)).map((p,i) => ({ ...p, rank: i + 1 }));
  io.to(match.id).emit('match:standings', { matchId: match.id, standings, serverTime: Date.now() });
  if (redis) {
    const key = `clickrush:match:${match.id}:scores`;
    redis.multi().del(key).zAdd(key, standings.map(p => ({ score: p.score, value: p.id }))).expire(key, 86400).exec().catch(e => console.error('Redis ranking update:', e.message));
  }
}
async function recoverActiveMatches() {
  const ids = await activeMatchStore.activeIds(500);
  let recovered = 0; let expired = 0; let discarded = 0;
  for (const id of ids) {
    const doc = await activeMatchStore.get(id);
    if (!doc || !['waiting', 'countdown', 'running'].includes(doc.state)) {
      await activeMatchStore.release(id); discarded++; continue;
    }
    const players = new Map((doc.players || []).map(p => [p.id, {
      id: p.id, name: safeName(p.name), score: Number(p.score || 0), seq: Number(p.seq || 0),
      connected: false, inputMethod: p.inputMethod || 'unknown', flagged: Boolean(p.flagged),
      lastInputAt: Number(p.lastInputAt || 0), socketId: null
    }]));
    const match = {
      id: doc.id, duration: Number(doc.duration), state: doc.state, players,
      createdAt: Number(doc.createdAt || Date.now()), startedAt: doc.startedAt == null ? null : Number(doc.startedAt),
      endsAt: doc.endsAt == null ? null : Number(doc.endsAt), isPrivate: Boolean(doc.isPrivate),
      hostId: doc.hostId || null, recovered: true
    };
    if (!match.id || ![10, 15, 30].includes(match.duration) || players.size === 0) {
      await activeMatchStore.release(id); discarded++; continue;
    }
    matches.set(match.id, match);
    if (match.isPrivate) privateRooms.set(match.id, match);
    for (const player of players.values()) playerMatch.set(player.id, match.id);
    if (doc.state === 'waiting') {
      if (!match.isPrivate) { await finishMatch(match, 'cancelled'); expired++; }
      else recovered++;
      continue;
    }
    if (doc.state === 'countdown') {
      const startsAt = Number(doc.startedAt || 0);
      if (!startsAt || startsAt <= Date.now()) {
        match.state = 'running'; match.startedAt = Date.now(); match.endsAt = match.startedAt + match.duration * 1000;
        await activeMatchStore.transition(match.id, 'countdown', 'running', { startedAt: match.startedAt, endsAt: match.endsAt });
        io.to(match.id).emit('match:started', { matchId: match.id, startedAt: match.startedAt, endsAt: match.endsAt, duration: match.duration, recovered: true });
        match.finishTimer = setTimeout(() => finishMatch(match, 'completed'), match.duration * 1000 + 20);
      } else {
        io.to(match.id).emit('match:countdown', { matchId: match.id, startsAt, duration: match.duration, players: publicPlayers(match), recovered: true });
        match.countdown = setTimeout(async () => {
          if (match.state !== 'countdown') return;
          match.state = 'running'; match.startedAt = Date.now(); match.endsAt = match.startedAt + match.duration * 1000;
          try { await activeMatchStore.transition(match.id, 'countdown', 'running', { startedAt: match.startedAt, endsAt: match.endsAt }); }
          catch (error) { console.error('Recovered countdown transition failed:', error.message); return finishMatch(match, 'cancelled'); }
          io.to(match.id).emit('match:started', { matchId: match.id, startedAt: match.startedAt, endsAt: match.endsAt, duration: match.duration, recovered: true });
          match.finishTimer = setTimeout(() => finishMatch(match, 'completed'), match.duration * 1000 + 20);
        }, Math.max(0, startsAt - Date.now()));
      }
      recovered++; continue;
    }
    if (doc.state === 'running') {
      if (!match.endsAt || match.endsAt <= Date.now()) { await finishMatch(match, 'completed'); expired++; }
      else {
        io.to(match.id).emit('match:started', { matchId: match.id, startedAt: match.startedAt, endsAt: match.endsAt, duration: match.duration, recovered: true });
        match.finishTimer = setTimeout(() => finishMatch(match, 'completed'), Math.max(0, match.endsAt - Date.now()) + 20);
        recovered++;
      }
    }
  }
  console.log(`Redis match recovery complete: ${recovered} restored, ${expired} finalized, ${discarded} discarded.`);
}

async function startMatch(match) {
  if (match.state !== 'waiting' || match.players.size < 2) return;
  match.state = 'countdown'; match.startedAt = Date.now() + 3000;
  if (activeMatchStore) await activeMatchStore.transition(match.id, 'waiting', 'countdown', { startedAt: match.startedAt });
  io.to(match.id).emit('match:countdown', { matchId: match.id, startsAt: match.startedAt, duration: match.duration, players: publicPlayers(match) });
  match.countdown = setTimeout(async () => {
    if (match.state !== 'countdown') return;
    match.state = 'running'; match.startedAt = Date.now(); match.endsAt = match.startedAt + match.duration * 1000;
    if (activeMatchStore) {
      try { await activeMatchStore.transition(match.id, 'countdown', 'running', { startedAt: match.startedAt, endsAt: match.endsAt }); }
      catch (error) { console.error('Redis match start transition failed:', error.message); await finishMatch(match, 'cancelled'); return; }
    }
    io.to(match.id).emit('match:started', { matchId: match.id, startedAt: match.startedAt, endsAt: match.endsAt, duration: match.duration });
    match.finishTimer = setTimeout(() => finishMatch(match, 'completed'), match.duration * 1000 + 20);
  }, 3000);
}
async function finishMatch(match, reason = 'completed') {
  if (['finished','cancelled'].includes(match.state)) return;
  clearTimeout(match.countdown); clearTimeout(match.finishTimer); match.state = reason === 'completed' ? 'finished' : 'cancelled';
  const results = [...match.players.values()].map(p => ({ playerId: p.id, name: p.name, score: p.score, cps: Number((p.score / match.duration).toFixed(2)), inputMethod: p.inputMethod, valid: !p.flagged }))
    .sort((a,b) => Number(b.valid) - Number(a.valid) || b.score - a.score || a.name.localeCompare(b.name)).map((p,i) => ({ ...p, rank: i + 1 }));
  const payload = { matchId: match.id, duration: match.duration, status: match.state, results, finishedAt: new Date().toISOString(), persistence: pg ? 'pending' : 'memory-only' };
  finished.set(match.id, payload);
  if (activeMatchStore) {
    try { await activeMatchStore.finalize(match.id, match.state, payload.finishedAt, results); }
    catch (error) { console.error('Redis match finalization failed:', error.message); payload.persistence = 'failed'; }
  }
  if (pg && reason === 'completed') {
    try { await pg.query('INSERT INTO live_matches(id,duration_seconds,started_at,finished_at,results) VALUES($1,$2,$3,$4,$5) ON CONFLICT(id) DO NOTHING', [match.id, match.duration, new Date(match.startedAt), new Date(), JSON.stringify(results)]); payload.persistence = 'postgresql'; }
    catch (e) { console.error('Match persistence failed:', e.message); payload.persistence = 'failed'; }
  }
  io.to(match.id).emit('match:finished', payload);
  for (const p of match.players.values()) playerMatch.delete(p.id);
  setTimeout(async () => {
    matches.delete(match.id); if (match.isPrivate) privateRooms.delete(match.id);
    if (activeMatchStore) await activeMatchStore.release(match.id).catch(error => console.error('Redis match release failed:', error.message));
  }, 60000);
}
async function makeMatch(players, duration) {
  const id = randomUUID().slice(0, 8).toUpperCase();
  const match = { id, duration, state: 'waiting', players: new Map(), createdAt: Date.now() };
  for (const socket of players) {
    const p = socket.data.player; if (!p) continue;
    const playerId = socket.data.playerId;
    match.players.set(playerId, { id: playerId, name: p.name, score: 0, seq: 0, connected: true, inputMethod: 'unknown', flagged: false, lastInputAt: 0, socketId: socket.id });
    playerMatch.set(playerId, id); socket.join(id);
  }
  matches.set(id, match);
  if (activeMatchStore) {
    try { await activeMatchStore.create(match); }
    catch (error) {
      matches.delete(id); for (const p of match.players.values()) playerMatch.delete(p.id);
      io.to(id).emit('match:error', { message: 'Unable to create a shared match. Please try again.' });
      console.error('Redis match creation failed:', error.message); return null;
    }
  }
  io.to(id).emit('match:found', { matchId: id, players: publicPlayers(match), duration });
  emitStandings(match); await startMatch(match); return match;
}
async function leaveQueue(socket) {
  const playerId = socket?.data?.playerId;
  if (!playerId) return;
  const local = queueSockets.get(playerId);
  if (local && local.socketId !== socket.id) return;
  if (local) { clearTimeout(local.timeout); queueSockets.delete(playerId); }
  const index = queue.findIndex(item => item.playerId === playerId);
  if (index >= 0) queue.splice(index, 1);
  if (matchmakingStore) await matchmakingStore.leave(playerId).catch(error => console.error('Redis queue leave failed:', error.message));
}
async function launchQueue(duration) {
  let sockets = [];
  if (matchmakingStore) {
    const claimed = await matchmakingStore.claim(duration, MAX_PLAYERS);
    for (const item of claimed) {
      const socket = item.serverId === serverInstanceId ? io.sockets.sockets.get(item.socketId) : null;
      const local = queueSockets.get(item.playerId);
      if (local) { clearTimeout(local.timeout); queueSockets.delete(item.playerId); }
      if (socket && socket.connected && socket.data.playerId === item.playerId) sockets.push(socket);
      else if (item.serverId === serverInstanceId) await matchmakingStore.removeStale(item.playerId, duration).catch(() => {});
    }
  } else {
    const batch = queue.filter(item => item.duration === duration).slice(0, MAX_PLAYERS);
    for (const item of batch) { const local = queueSockets.get(item.playerId); if (local) clearTimeout(local.timeout); queueSockets.delete(item.playerId); queue.splice(queue.indexOf(item), 1); if (item.socket.connected) sockets.push(item.socket); }
  }
  if (sockets.length >= 2) await makeMatch(sockets, duration);
}
async function removePlayer(socket, disconnected = false) {
  const playerId = socket.data.playerId;
  if (!playerId || playerSockets.get(playerId) !== socket.id) return;
  await leaveQueue(socket).catch(error => console.error('Queue cleanup failed:', error.message));
  if (playerSockets.get(playerId) !== socket.id) return;
  playerSockets.delete(playerId);
  if (playerRegistry && socket.data.registryToken) {
    await playerRegistry.release(playerId, socket.data.registryToken).catch(error => console.error('Player ownership release failed:', error.message));
  }
  const id = playerMatch.get(playerId); if (!id) return;
  const match = matches.get(id); if (!match) return;
  const player = match.players.get(playerId);
  if (player) {
    player.connected = false; player.disconnectedAt = Date.now();
    if (activeMatchStore) await activeMatchStore.setPresence(id, playerId, false, player.disconnectedAt).catch(error => console.error('Redis disconnect presence failed:', error.message));
    if (match.state === 'running' || match.state === 'countdown') {
      setTimeout(() => {
        const current = match.players.get(playerId);
        if (current && !current.connected && playerMatch.get(playerId) === id) {
          current.reconnectExpired = true;
          playerMatch.delete(playerId);
          emitStandings(match);
        }
      }, RECONNECT_GRACE_MS);
    }
  }
  if (match.state === 'waiting' && !match.isPrivate) {
    match.players.delete(playerId); playerMatch.delete(playerId); emitStandings(match);
    if (match.players.size < 2) {
      clearTimeout(match.countdown); match.state = 'cancelled';
      if (activeMatchStore) {
        await activeMatchStore.finalize(id, 'cancelled', new Date().toISOString(), []).catch(error => console.error('Redis cancellation failed:', error.message));
        setTimeout(() => activeMatchStore.release(id).catch(error => console.error('Redis cancelled match cleanup failed:', error.message)), 60000);
      }
      io.to(id).emit('match:cancelled', { reason: 'Not enough players remained.' });
    }
  } else if (match.state === 'running' || match.state === 'countdown') emitStandings(match);
  if (!disconnected) socket.leave(id);
}
async function attachPlayerToSocket(socket, playerId, name) {
  if (playerRegistry) {
    socket.data.registryToken = await playerRegistry.claim(playerId, { serverId: serverInstanceId, socketId: socket.id });
    if (!socket.connected) {
      await playerRegistry.release(playerId, socket.data.registryToken).catch(() => {});
      return;
    }
  }
  const previousSocketId = playerSockets.get(playerId);
  if (previousSocketId && previousSocketId !== socket.id) {
    const previous = io.sockets.sockets.get(previousSocketId);
    if (previous) previous.disconnect(true);
  }
  socket.data.playerId = playerId;
  socket.data.player = { name: safeName(name || 'Player') };
  playerSockets.set(playerId, socket.id);
  const matchId = playerMatch.get(playerId);
  const match = matchId && matches.get(matchId);
  if (match) {
    const participant = match.players.get(playerId);
    if (participant) {
      participant.connected = true; participant.socketId = socket.id; participant.disconnectedAt = null;
      if (activeMatchStore) await activeMatchStore.setPresence(match.id, playerId, true).catch(error => console.error('Redis player presence failed:', error.message));
      socket.join(match.id);
      socket.emit('match:state', { matchId: match.id, state: match.state, duration: match.duration, startedAt: match.startedAt, endsAt: match.endsAt, players: publicPlayers(match) });
      emitStandings(match);
    }
  }
}

async function emitToPlayer(playerId, event, data) {
  if (!playerId || typeof event !== 'string') return false;
  const owner = playerRegistry ? await playerRegistry.get(playerId) : null;
  if (!owner) return false;
  if (owner.serverId === serverInstanceId) {
    const local = io.sockets.sockets.get(owner.socketId);
    if (!local?.connected || local.data.playerId !== playerId) return false;
    local.emit(event, data);
    return true;
  }
  if (!nodeBus) return false;
  const result = await nodeBus.request(owner.serverId, 'socket:emit', {
    socketId: owner.socketId, playerId, event, data
  }).catch(error => {
    console.error('Cross-node player delivery failed:', error.message);
    return { delivered: false };
  });
  return Boolean(result?.delivered);
}

io.on('connection', socket => {
  socket.on('player:hello', async data => {
    const restoredSession = await verifyToken(data?.sessionToken);
    const restoredId = restoredSession?.playerId || null;
    const playerId = restoredId || randomUUID();
    let displayName = data?.name;
    if (restoredId && pg) {
      try {
        const account = await pg.query('SELECT display_name FROM players WHERE id=$1 AND suspended_at IS NULL',[restoredId]);
        if (account.rowCount) displayName = account.rows[0].display_name;
      } catch (e) { console.error('Player lookup failed:',e.message); }
    }
    await attachPlayerToSocket(socket, playerId, displayName);
    socket.emit('player:ready', { id: playerId, name: socket.data.player.name, sessionToken: restoredSession?.type === 'account' ? data.sessionToken : createGuestSession(playerId), reconnectGraceMs: RECONNECT_GRACE_MS });
  });
  socket.on('matchmaking:join', async data => {
    if (!socket.data.playerId) return socket.emit('match:error', { message: 'Initialize your player session first.' });
    const playerId = socket.data.playerId;
    if (playerMatch.has(playerId) || queueSockets.has(playerId)) return socket.emit('match:error', { message: 'You are already queued or in a match.' });
    const duration = [10,15,30].includes(Number(data?.duration)) ? Number(data.duration) : 10;
    const queuedAt = Date.now();
    try {
      let position;
      if (matchmakingStore) {
        position = await matchmakingStore.join({ playerId, duration, queuedAt, socketId: socket.id, serverId: serverInstanceId, name: socket.data.player.name });
      } else {
        if (queue.some(item => item.playerId === playerId)) return socket.emit('match:error', { message: 'You are already queued or in a match.' });
        queue.push({ socket, playerId, duration, queuedAt });
        position = queue.filter(item => item.duration === duration).length;
      }
      socket.emit('matchmaking:queued', { position, maxPlayers: MAX_PLAYERS });
      const timeout = setTimeout(async () => {
        await leaveQueue(socket);
        socket.emit('match:error', { message: 'Not enough players found. Try again in a moment.' });
      }, 12000);
      queueSockets.set(playerId, { socketId: socket.id, duration, timeout });
      const eligible = matchmakingStore
        ? Number(await redis.zCard(matchmakingStore.queueKey(duration)))
        : queue.filter(item => item.duration === duration).length;
      if (eligible >= MAX_PLAYERS) await launchQueue(duration);
      else if (eligible >= 2 && !queueBatchTimers.has(duration)) {
        queueBatchTimers.set(duration, setTimeout(() => { queueBatchTimers.delete(duration); launchQueue(duration).catch(error => console.error('Matchmaking claim failed:', error.message)); }, 2500));
      }
    } catch (error) {
      socket.emit('match:error', { message: error.message === 'PLAYER_ALREADY_QUEUED' ? 'You are already queued or in a match.' : 'Unable to join matchmaking. Please try again.' });
      console.error('Matchmaking join failed:', error.message);
    }
  });
  socket.on('matchmaking:leave', async () => { await leaveQueue(socket); socket.emit('matchmaking:left'); });
  socket.on('room:create', async data => {
    if (!socket.data.playerId) return socket.emit('match:error', { message: 'Initialize your player session first.' });
    if (playerMatch.has(socket.data.playerId)) return socket.emit('match:error', { message: 'You are already in a match.' });
    const duration = [10,15,30].includes(Number(data?.duration)) ? Number(data.duration) : 10;
    let code = makeCode(); while (privateRooms.has(code)) code = makeCode();
    const match = { id: code, duration, state: 'waiting', players: new Map(), createdAt: Date.now(), isPrivate: true, hostId: socket.data.playerId };
    const player = { id: socket.data.playerId, name: socket.data.player.name, score: 0, seq: 0, connected: true, inputMethod: 'unknown', flagged: false, socketId: socket.id };
    match.players.set(player.id, player);
    if (activeMatchStore) {
      try { await activeMatchStore.create(match); }
      catch (error) { socket.emit('match:error', { message: 'Unable to create a shared room.' }); console.error('Redis room creation failed:', error.message); return; }
    }
    matches.set(code, match); privateRooms.set(code, match); playerMatch.set(player.id, code); socket.join(code);
    socket.emit('room:created', { roomCode: code, matchId: code, duration, players: publicPlayers(match), isHost: true });
  });
  socket.on('room:join', async data => {
    if (!socket.data.playerId) return socket.emit('match:error', { message: 'Initialize your player session first.' });
    const code = String(data?.roomCode || '').trim().toUpperCase();
    const match = privateRooms.get(code);
    if (!match || match.state !== 'waiting') return socket.emit('match:error', { message: 'Room not found or already started.' });
    if (match.players.size >= MAX_PLAYERS) return socket.emit('match:error', { message: 'This room is full.' });
    if (playerMatch.has(socket.data.playerId)) return socket.emit('match:error', { message: 'You are already in a match.' });
    const player = { id: socket.data.playerId, name: socket.data.player.name, score: 0, seq: 0, connected: true, inputMethod: 'unknown', flagged: false, socketId: socket.id };
    if (activeMatchStore) {
      try { await activeMatchStore.addPlayer(match.id, player, MAX_PLAYERS); }
      catch (error) { return socket.emit('match:error', { message: error.message === 'MATCH_FULL' ? 'This room is full.' : 'Unable to join this room.' }); }
    }
    match.players.set(player.id, player); playerMatch.set(player.id, match.id); socket.join(match.id);
    io.to(match.id).emit('room:updated', { roomCode: code, players: publicPlayers(match), duration: match.duration });
  });
  socket.on('room:start', async () => {
    const matchId = playerMatch.get(socket.data.playerId);
    const match = matchId && privateRooms.get(matchId);
    if (!match || match.hostId !== socket.data.playerId) return socket.emit('match:error', { message: 'Only the room host can start this room.' });
    if (match.state !== 'waiting' || match.players.size < 2) return socket.emit('match:error', { message: 'At least two players are required.' });
    io.to(match.id).emit('match:found', { matchId: match.id, players: publicPlayers(match), duration: match.duration, private: true });
    emitStandings(match); await startMatch(match);
  });
  socket.on('game:input_batch', async data => {
    const playerId = socket.data.playerId;
    const matchId = playerMatch.get(playerId); const match = matchId && matches.get(matchId); const p = match?.players.get(playerId);
    if (!match || match.state !== 'running' || !p || data?.matchId !== match.id) return;
    const seq = Number(data.seq), count = Number(data.count);
    if (!Number.isSafeInteger(seq) || seq !== p.seq + 1 || !Number.isSafeInteger(count) || count < 1 || count > 5) { p.flagged = true; return; }
    const now = Date.now(); if (now >= match.endsAt) return;
    const elapsed = Math.max(0, (now - match.startedAt) / 1000);
    const nextScore = p.score + count;
    if (nextScore > Math.floor(elapsed * MAX_CPS) + 5) { p.flagged = true; socket.emit('game:input_rejected', { reason: 'Input rate exceeded the validation threshold.' }); return; }
    const inputMethod = ['mouse','touch','keyboard'].includes(data.inputMethod) ? data.inputMethod : 'unknown';
    if (activeMatchStore) {
      try {
        await activeMatchStore.updatePlayer(match.id, { playerId, seq, count, inputMethod, flagged: p.flagged, at: now });
      } catch (error) {
        socket.emit('game:input_rejected', { reason: error.message === 'INVALID_INPUT_SEQUENCE' ? 'Input sequence is out of date.' : 'Unable to record input. Please retry.' });
        return;
      }
    }
    p.seq = seq; p.score = nextScore; p.lastInputAt = now; p.inputMethod = inputMethod;
    emitStandings(match);
  });
  socket.on('match:reconnect', async () => {
    const id = playerMatch.get(socket.data.playerId); const match = id && matches.get(id);
    if (match) {
      const participant = match.players.get(socket.data.playerId);
      if (participant) {
        participant.connected = true; participant.socketId = socket.id; participant.disconnectedAt = null;
        if (activeMatchStore) await activeMatchStore.setPresence(id, participant.id, true).catch(error => console.error('Redis reconnect presence failed:', error.message));
        if (playerRegistry && socket.data.registryToken) await playerRegistry.refresh(participant.id, socket.data.registryToken).catch(error => console.error('Player ownership refresh failed:', error.message));
      }
      socket.join(id);
      socket.emit('match:state', { matchId: id, state: match.state, duration: match.duration, startedAt: match.startedAt, endsAt: match.endsAt, players: publicPlayers(match) });
      emitStandings(match);
    }
  });
  socket.on('disconnect', () => removePlayer(socket, true).catch(error => console.error('Disconnect cleanup failed:', error.message)));
});

async function shutdown(signal) {
  console.log(`Received ${signal}; shutting down ClickRush.`);
  if (coordinatorLeaseTimer) clearInterval(coordinatorLeaseTimer);
  if (playerRegistryTimer) clearInterval(playerRegistryTimer);
  if (nodeBus) await nodeBus.close();
  if (redis) {
    await redis.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", { keys: ['clickrush:match-coordinator:lease'], arguments: [coordinatorLeaseId] }).catch(() => {});
  }
  server.close();
  if (socketRedisAdapter) await socketRedisAdapter.close();
  if (nodeBusClients) await Promise.all([
    nodeBusClients.pubClient.isOpen ? nodeBusClients.pubClient.quit().catch(() => {}) : Promise.resolve(),
    nodeBusClients.subClient.isOpen ? nodeBusClients.subClient.quit().catch(() => {}) : Promise.resolve()
  ]);
  if (redis) await redis.quit().catch(() => {});
  if (pg) await pg.end().catch(() => {});
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
