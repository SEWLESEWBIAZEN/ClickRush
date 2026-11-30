'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { installSocketRedisAdapter } = require('../src/socket-redis-adapter');

test('installs Socket.IO adapter with dedicated connected Redis clients', async () => {
  const calls = [];
  const clients = [];
  const redis = { duplicate() {
    const client = { isOpen: false, async connect() { this.isOpen = true; calls.push('connect'); },
      async quit() { this.isOpen = false; calls.push('quit'); } };
    clients.push(client); return client;
  }};
  const io = { adapter(value) { calls.push('adapter'); this.value = value; } };
  const factory = (pub, sub) => ({ pub, sub, marker: 'redis-adapter' });
  const installed = await installSocketRedisAdapter(io, redis, factory);
  assert.equal(clients.length, 2);
  assert.equal(io.value.marker, 'redis-adapter');
  assert.equal(io.value.pub, installed.pubClient);
  assert.equal(io.value.sub, installed.subClient);
  assert.deepEqual(calls, ['connect', 'connect', 'adapter']);
  await installed.close();
  assert.equal(calls.filter(x => x === 'quit').length, 2);
});

test('rejects incomplete adapter configuration', async () => {
  await assert.rejects(() => installSocketRedisAdapter({}, null, null), /INVALID_SOCKET_REDIS_ADAPTER_CONFIGURATION/);
});
