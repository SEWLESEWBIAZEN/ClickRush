'use strict';

// Redis scripts make queue membership and batch claiming atomic across callers.
// The current 0.5.0 release deliberately retains a single match coordinator;
// cross-instance socket routing and shared match state are later phases.
const JOIN_SCRIPT = `
if redis.call('HEXISTS', KEYS[2], ARGV[1]) == 1 then return {err='PLAYER_ALREADY_QUEUED'} end
redis.call('ZADD', KEYS[1], ARGV[2], ARGV[1])
redis.call('HSET', KEYS[2], ARGV[1], ARGV[4])
redis.call('HSET', KEYS[3], ARGV[1], ARGV[3])
return redis.call('ZRANK', KEYS[1], ARGV[1])
`;

const LEAVE_SCRIPT = `
local duration = redis.call('HGET', KEYS[1], ARGV[1])
if not duration then return 0 end
redis.call('ZREM', ARGV[2] .. duration, ARGV[1])
redis.call('HDEL', KEYS[1], ARGV[1])
redis.call('HDEL', KEYS[2], ARGV[1])
return 1
`;

const CLAIM_SCRIPT = `
local members = redis.call('ZRANGE', KEYS[1], 0, tonumber(ARGV[1]) - 1)
if #members < 2 then return {} end
local claimed = {}
for _, playerId in ipairs(members) do
  local raw = redis.call('HGET', KEYS[2], playerId)
  if raw then table.insert(claimed, raw) end
  redis.call('HDEL', KEYS[2], playerId)
  redis.call('HDEL', KEYS[3], playerId)
  redis.call('ZREM', KEYS[1], playerId)
end
return claimed
`;

class RedisMatchmakingStore {
  constructor(redis, prefix = 'clickrush:matchmaking') {
    if (!redis) throw new Error('Redis client is required');
    this.redis = redis;
    this.prefix = prefix;
  }
  queueKey(duration) { return `${this.prefix}:queue:${duration}`; }
  get membershipKey() { return `${this.prefix}:membership`; }
  async join({ playerId, duration, queuedAt, socketId, serverId, name }) {
    const metadata = JSON.stringify({ playerId, duration, queuedAt, socketId, serverId, name });
    const rank = await this.redis.eval(JOIN_SCRIPT, {
      keys: [this.queueKey(duration), this.membershipKey, `${this.prefix}:metadata`],
      arguments: [playerId, String(queuedAt), metadata, String(duration)]
    });
    return Number(rank) + 1;
  }
  async leave(playerId) {
    const removed = await this.redis.eval(LEAVE_SCRIPT, {
      keys: [this.membershipKey, `${this.prefix}:metadata`],
      arguments: [playerId, `${this.prefix}:queue:`]
    });
    return Number(removed) === 1;
  }
  async position(playerId, duration) {
    const rank = await this.redis.zRank(this.queueKey(duration), playerId);
    return rank === null ? null : rank + 1;
  }
  async claim(duration, maxPlayers = 16) {
    const raw = await this.redis.eval(CLAIM_SCRIPT, {
      keys: [this.queueKey(duration), `${this.prefix}:metadata`, this.membershipKey],
      arguments: [String(maxPlayers)]
    });
    return (raw || []).map(value => JSON.parse(value));
  }
  async removeStale(playerId, duration) {
    await this.redis.zRem(this.queueKey(duration), playerId);
    await this.redis.hDel(this.membershipKey, playerId);
    await this.redis.hDel(`${this.prefix}:metadata`, playerId);
  }
}

module.exports = { RedisMatchmakingStore, scripts: { JOIN_SCRIPT, LEAVE_SCRIPT, CLAIM_SCRIPT } };
