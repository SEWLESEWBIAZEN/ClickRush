'use strict';

const REFRESH_SCRIPT = `
local current = redis.call('GET', KEYS[1])
if current ~= ARGV[1] then return 0 end
return redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2]))
`;

const RELEASE_SCRIPT = `
local current = redis.call('GET', KEYS[1])
if current ~= ARGV[1] then return 0 end
return redis.call('DEL', KEYS[1])
`;

class RedisPlayerRegistry {
  constructor(redis, prefix = 'clickrush:players:online', ttlSeconds = 30) {
    if (!redis) throw new Error('Redis client is required');
    if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 5) throw new Error('INVALID_PLAYER_LEASE_TTL');
    this.redis = redis;
    this.prefix = prefix;
    this.ttlSeconds = ttlSeconds;
  }

  key(playerId) { return `${this.prefix}:${playerId}`; }

  async claim(playerId, { serverId, socketId }) {
    if (!playerId || !serverId || !socketId) throw new Error('INVALID_PLAYER_OWNER');
    const owner = JSON.stringify({ playerId, serverId, socketId, claimedAt: Date.now() });
    await this.redis.set(this.key(playerId), owner, { EX: this.ttlSeconds });
    return owner;
  }

  async get(playerId) {
    const raw = await this.redis.get(this.key(playerId));
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return null; }
  }

  async refresh(playerId, ownerToken) {
    const result = await this.redis.eval(REFRESH_SCRIPT, {
      keys: [this.key(playerId)],
      arguments: [ownerToken, String(this.ttlSeconds)]
    });
    return Number(result) === 1;
  }

  async release(playerId, ownerToken) {
    const result = await this.redis.eval(RELEASE_SCRIPT, {
      keys: [this.key(playerId)],
      arguments: [ownerToken]
    });
    return Number(result) === 1;
  }
}

module.exports = { RedisPlayerRegistry, scripts: { REFRESH_SCRIPT, RELEASE_SCRIPT } };
