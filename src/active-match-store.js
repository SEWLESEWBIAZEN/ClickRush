'use strict';

// Redis is the shared coordination layer for active matches. PostgreSQL remains
// the durable source of completed match results.
const CREATE_SCRIPT = `
for _, playerId in ipairs(cjson.decode(ARGV[2])) do
  if redis.call('HEXISTS', KEYS[2], playerId) == 1 then
    return {err='PLAYER_ALREADY_IN_MATCH'}
  end
end
if redis.call('EXISTS', KEYS[1]) == 1 then return {err='MATCH_ALREADY_EXISTS'} end
redis.call('HSET', KEYS[1], 'document', ARGV[1], 'state', 'waiting')
redis.call('ZADD', KEYS[3], ARGV[3], ARGV[4])
for _, playerId in ipairs(cjson.decode(ARGV[2])) do
  redis.call('HSET', KEYS[2], playerId, ARGV[4])
end
return 1
`;


const ADD_PLAYER_SCRIPT = `
if redis.call('HGET', KEYS[1], 'state') ~= 'waiting' then return -1 end
if redis.call('HEXISTS', KEYS[2], ARGV[1]) == 1 then return -2 end
local doc = cjson.decode(redis.call('HGET', KEYS[1], 'document'))
if #doc.players >= tonumber(ARGV[5]) then return -3 end
table.insert(doc.players, cjson.decode(ARGV[2]))
redis.call('HSET', KEYS[1], 'document', cjson.encode(doc))
redis.call('HSET', KEYS[2], ARGV[1], ARGV[3])
return 1
`;

const TRANSITION_SCRIPT = `
local current = redis.call('HGET', KEYS[1], 'state')
if not current then return -1 end
if current ~= ARGV[1] then return 0 end
local doc = cjson.decode(redis.call('HGET', KEYS[1], 'document'))
doc.state = ARGV[2]
local patch = cjson.decode(ARGV[3])
for k,v in pairs(patch) do doc[k] = v end
redis.call('HSET', KEYS[1], 'state', ARGV[2], 'document', cjson.encode(doc))
return 1
`;

const UPDATE_PLAYER_SCRIPT = `
if redis.call('HGET', KEYS[1], 'state') ~= 'running' then return -1 end
local doc = cjson.decode(redis.call('HGET', KEYS[1], 'document'))
for _, p in ipairs(doc.players) do
  if p.id == ARGV[1] then
    if tonumber(ARGV[2]) ~= tonumber(p.seq or 0) + 1 then return -2 end
    local count = tonumber(ARGV[3])
    if not count or count < 1 or count > 5 or count ~= math.floor(count) then return -4 end
    p.seq = tonumber(ARGV[2])
    p.score = tonumber(p.score or 0) + count
    p.inputMethod = ARGV[4]
    p.flagged = p.flagged or (ARGV[5] == '1')
    p.lastInputAt = tonumber(ARGV[6])
    redis.call('HSET', KEYS[1], 'document', cjson.encode(doc))
    return 1
  end
end
return -3
`;

const PRESENCE_SCRIPT = `
local raw = redis.call('HGET', KEYS[1], 'document')
if not raw then return -1 end
local doc = cjson.decode(raw)
local found = false
for _, p in ipairs(doc.players) do
  if p.id == ARGV[1] then
    p.connected = ARGV[2] == '1'
    p.lastSeenAt = tonumber(ARGV[3])
    if ARGV[2] == '1' then p.disconnectedAt = cjson.null
    else p.disconnectedAt = tonumber(ARGV[3]) end
    found = true
    break
  end
end
if not found then return -2 end
redis.call('HSET', KEYS[1], 'document', cjson.encode(doc))
return 1
`;

const FINALIZE_SCRIPT = `
local current = redis.call('HGET', KEYS[1], 'state')
if not current then return -1 end
if current == 'finished' or current == 'cancelled' then return 0 end
local doc = cjson.decode(redis.call('HGET', KEYS[1], 'document'))
doc.state = ARGV[1]
doc.finishedAt = ARGV[2]
doc.results = cjson.decode(ARGV[3])
redis.call('HSET', KEYS[1], 'state', ARGV[1], 'document', cjson.encode(doc))
redis.call('ZREM', KEYS[2], ARGV[4])
return 1
`;

const RELEASE_SCRIPT = `
local raw = redis.call('HGET', KEYS[1], 'document')
if raw then
  local doc = cjson.decode(raw)
  for _, p in ipairs(doc.players) do
    if redis.call('HGET', KEYS[2], p.id) == ARGV[1] then
      redis.call('HDEL', KEYS[2], p.id)
    end
  end
end
redis.call('ZREM', KEYS[3], ARGV[1])
redis.call('DEL', KEYS[1])
return 1
`;

class RedisActiveMatchStore {
  constructor(redis, prefix = 'clickrush:active-matches') {
    if (!redis) throw new Error('Redis client is required');
    this.redis = redis;
    this.prefix = prefix;
  }
  matchKey(id) { return `${this.prefix}:match:${id}`; }
  get playerIndexKey() { return `${this.prefix}:player-index`; }
  get activeIndexKey() { return `${this.prefix}:active`; }

  async create(match) {
    if (!match?.id || !match.players || match.players.size < 1) throw new Error('INVALID_MATCH');
    const document = {
      id: match.id, duration: Number(match.duration), state: 'waiting',
      isPrivate: Boolean(match.isPrivate), hostId: match.hostId || null,
      createdAt: match.createdAt || Date.now(),
      startedAt: null, endsAt: null, finishedAt: null, results: null,
      players: [...match.players].map(([id, p]) => ({
        id, name: p.name, score: Number(p.score || 0), seq: Number(p.seq || 0),
        connected: Boolean(p.connected), inputMethod: p.inputMethod || 'unknown',
        flagged: Boolean(p.flagged), lastSeenAt: Date.now(), disconnectedAt: null
      }))
    };
    if (![10, 15, 30].includes(document.duration)) throw new Error('INVALID_MATCH_DURATION');
    const playerIds = document.players.map(p => p.id);
    const result = await this.redis.eval(CREATE_SCRIPT, {
      keys: [this.matchKey(match.id), this.playerIndexKey, this.activeIndexKey],
      arguments: [JSON.stringify(document), JSON.stringify(playerIds), String(document.createdAt), match.id]
    });
    if (Number(result) !== 1) throw new Error('MATCH_CREATE_REJECTED');
    return document;
  }

  async addPlayer(matchId, player, maxPlayers = 16) {
    const normalized = {
      id: player.id, name: player.name, score: 0, seq: 0,
      connected: true, inputMethod: 'unknown', flagged: false,
      lastSeenAt: Date.now(), disconnectedAt: null
    };
    const result = Number(await this.redis.eval(ADD_PLAYER_SCRIPT, {
      keys: [this.matchKey(matchId), this.playerIndexKey],
      arguments: [player.id, JSON.stringify(normalized), matchId, String(Date.now()), String(maxPlayers)]
    }));
    if (result === -1) throw new Error('MATCH_NOT_WAITING');
    if (result === -2) throw new Error('PLAYER_ALREADY_IN_MATCH');
    if (result === -3) throw new Error('MATCH_FULL');
    return result === 1;
  }

  async transition(matchId, expectedState, nextState, patch = {}) {
    const allowed = { waiting: ['countdown', 'cancelled'], countdown: ['running', 'cancelled'], running: ['finished', 'cancelled'] };
    if (!allowed[expectedState]?.includes(nextState)) throw new Error('INVALID_MATCH_TRANSITION');
    const result = Number(await this.redis.eval(TRANSITION_SCRIPT, {
      keys: [this.matchKey(matchId)],
      arguments: [expectedState, nextState, JSON.stringify(patch)]
    }));
    if (result === -1) throw new Error('MATCH_NOT_FOUND');
    return result === 1;
  }

  async updatePlayer(matchId, { playerId, seq, count, inputMethod = 'unknown', flagged = false, at = Date.now() }) {
    if (!Number.isSafeInteger(seq) || seq < 1) throw new Error('INVALID_INPUT_SEQUENCE');
    const result = Number(await this.redis.eval(UPDATE_PLAYER_SCRIPT, {
      keys: [this.matchKey(matchId)],
      arguments: [playerId, String(seq), String(count), inputMethod, flagged ? '1' : '0', String(at)]
    }));
    if (result === -1) throw new Error('MATCH_NOT_RUNNING');
    if (result === -2) throw new Error('INVALID_INPUT_SEQUENCE');
    if (result === -3) throw new Error('PLAYER_NOT_IN_MATCH');
    if (result === -4) throw new Error('INVALID_INPUT_COUNT');
    return result === 1;
  }

  async setPresence(matchId, playerId, connected, at = Date.now()) {
    const result = Number(await this.redis.eval(PRESENCE_SCRIPT, {
      keys: [this.matchKey(matchId)],
      arguments: [playerId, connected ? '1' : '0', String(at)]
    }));
    if (result === -1) throw new Error('MATCH_NOT_FOUND');
    if (result === -2) throw new Error('PLAYER_NOT_IN_MATCH');
    return result === 1;
  }

  async finalize(matchId, status, finishedAt, results) {
    if (!['finished', 'cancelled'].includes(status)) throw new Error('INVALID_FINAL_STATUS');
    const result = Number(await this.redis.eval(FINALIZE_SCRIPT, {
      keys: [this.matchKey(matchId), this.activeIndexKey],
      arguments: [status, finishedAt, JSON.stringify(results), matchId]
    }));
    if (result === -1) throw new Error('MATCH_NOT_FOUND');
    return result === 1;
  }

  async get(matchId) {
    const raw = await this.redis.hGet(this.matchKey(matchId), 'document');
    return raw ? JSON.parse(raw) : null;
  }

  async activeIds(limit = 500) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('INVALID_LIMIT');
    return this.redis.zRange(this.activeIndexKey, 0, limit - 1);
  }

  async release(matchId) {
    return Number(await this.redis.eval(RELEASE_SCRIPT, {
      keys: [this.matchKey(matchId), this.playerIndexKey, this.activeIndexKey],
      arguments: [matchId]
    })) === 1;
  }

  async matchForPlayer(playerId) {
    return this.redis.hGet(this.playerIndexKey, playerId);
  }
}

module.exports = {
  RedisActiveMatchStore,
  scripts: { CREATE_SCRIPT, ADD_PLAYER_SCRIPT, TRANSITION_SCRIPT, UPDATE_PLAYER_SCRIPT, PRESENCE_SCRIPT, FINALIZE_SCRIPT, RELEASE_SCRIPT }
};
