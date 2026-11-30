'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { RedisPlayerRegistry } = require('../src/player-registry');

function fakeRedis() {
  const values = new Map();
  return {
    values,
    async set(key, value, options) { values.set(key, { value, ttl: options.EX }); return 'OK'; },
    async get(key) { return values.get(key)?.value ?? null; },
    async eval(script, { keys, arguments: args }) {
      const current = values.get(keys[0]);
      if (script.includes("redis.call('EXPIRE'")) {
        if (!current || current.value !== args[0]) return 0;
        current.ttl = Number(args[1]); return 1;
      }
      if (script.includes("redis.call('DEL'")) {
        if (!current || current.value !== args[0]) return 0;
        values.delete(keys[0]); return 1;
      }
      throw new Error('Unexpected script');
    }
  };
}

test('claims and reads a player socket owner with an expiry', async () => {
  const redis = fakeRedis();
  const registry = new RedisPlayerRegistry(redis, 'test:online', 30);
  const token = await registry.claim('p1', { serverId: 'node-a', socketId: 's1' });
  assert.deepEqual(await registry.get('p1'), JSON.parse(token));
  assert.equal(redis.values.get('test:online:p1').ttl, 30);
});

test('refresh and release require the exact current owner token', async () => {
  const registry = new RedisPlayerRegistry(fakeRedis(), 'test:online', 30);
  const oldToken = await registry.claim('p1', { serverId: 'node-a', socketId: 's1' });
  const newToken = await registry.claim('p1', { serverId: 'node-b', socketId: 's2' });
  assert.equal(await registry.refresh('p1', oldToken), false);
  assert.equal(await registry.release('p1', oldToken), false);
  assert.deepEqual(await registry.get('p1'), JSON.parse(newToken));
  assert.equal(await registry.refresh('p1', newToken), true);
  assert.equal(await registry.release('p1', newToken), true);
  assert.equal(await registry.get('p1'), null);
});

test('validates ownership claims and lease duration', async () => {
  const redis = fakeRedis();
  assert.throws(() => new RedisPlayerRegistry(redis, 'x', 2), /INVALID_PLAYER_LEASE_TTL/);
  const registry = new RedisPlayerRegistry(redis);
  await assert.rejects(() => registry.claim('p1', { serverId: '', socketId: 's1' }), /INVALID_PLAYER_OWNER/);
});
