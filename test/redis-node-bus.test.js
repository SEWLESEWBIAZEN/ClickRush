'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { RedisNodeBus } = require('../src/redis-node-bus');

function createFabric() {
  const subscribers = new Map();
  const client = () => ({
    async subscribe(channel, handler) {
      if (!subscribers.has(channel)) subscribers.set(channel, new Set());
      subscribers.get(channel).add(handler);
    },
    async unsubscribe(channel) { subscribers.delete(channel); },
    async publish(channel, message) {
      for (const handler of [...(subscribers.get(channel) || [])]) {
        queueMicrotask(() => handler(message, channel));
      }
      return (subscribers.get(channel) || new Set()).size;
    }
  });
  return { pubClient: client(), subClient: client() };
}

test('routes a request to a node and returns its handler result', async () => {
  const aClients = createFabric(), bClients = createFabric();
  // Both node clients share the same simulated Redis pub/sub namespace.
  const fabric = new Map();
  const sharedClient = () => ({
    async subscribe(channel, handler) {
      if (!fabric.has(channel)) fabric.set(channel, new Set());
      fabric.get(channel).add(handler);
    },
    async unsubscribe(channel) { fabric.delete(channel); },
    async publish(channel, message) {
      for (const handler of [...(fabric.get(channel) || [])]) queueMicrotask(() => handler(message, channel));
      return (fabric.get(channel) || new Set()).size;
    }
  });
  const a = new RedisNodeBus({ pubClient: sharedClient(), subClient: sharedClient(), nodeId: 'node-a' });
  const b = new RedisNodeBus({ pubClient: sharedClient(), subClient: sharedClient(), nodeId: 'node-b' });
  await Promise.all([a.start(), b.start()]);
  b.register('socket:emit', async payload => ({ delivered: payload.playerId, event: payload.event }));
  assert.deepEqual(await a.request('node-b', 'socket:emit', { playerId: 'p1', event: 'match:state' }), {
    delivered: 'p1', event: 'match:state'
  });
  await Promise.all([a.close(), b.close()]);
});

test('returns remote handler errors to the requester', async () => {
  const fabric = new Map();
  const client = () => ({
    async subscribe(channel, handler) {
      if (!fabric.has(channel)) fabric.set(channel, new Set());
      fabric.get(channel).add(handler);
    },
    async unsubscribe(channel) { fabric.delete(channel); },
    async publish(channel, message) {
      for (const handler of [...(fabric.get(channel) || [])]) queueMicrotask(() => handler(message, channel));
      return 1;
    }
  });
  const a = new RedisNodeBus({ pubClient: client(), subClient: client(), nodeId: 'a' });
  const b = new RedisNodeBus({ pubClient: client(), subClient: client(), nodeId: 'b' });
  await Promise.all([a.start(), b.start()]);
  b.register('match:command', async () => { throw new Error('MATCH_NOT_OWNED'); });
  await assert.rejects(() => a.request('b', 'match:command', {}), /MATCH_NOT_OWNED/);
  await Promise.all([a.close(), b.close()]);
});

test('times out when target node does not answer', async () => {
  const fabric = new Map();
  const client = () => ({
    async subscribe(channel, handler) { fabric.set(channel, handler); },
    async unsubscribe(channel) { fabric.delete(channel); },
    async publish(channel, message) {
      const handler = fabric.get(channel);
      if (handler) queueMicrotask(() => handler(message, channel));
      return handler ? 1 : 0;
    }
  });
  const a = new RedisNodeBus({ pubClient: client(), subClient: client(), nodeId: 'a', defaultTimeoutMs: 60 });
  await a.start();
  await assert.rejects(() => a.request('missing', 'match:command', {}), /NODE_REQUEST_TIMEOUT/);
  await a.close();
});

test('validates bus startup, target and handler registration', async () => {
  const c = createFabric();
  const bus = new RedisNodeBus({ pubClient: c.pubClient, subClient: c.subClient, nodeId: 'a' });
  await assert.rejects(() => bus.request('b', 'match:command', {}), /NODE_BUS_NOT_STARTED/);
  assert.throws(() => bus.register('bad type', () => {}), /INVALID_NODE_BUS_HANDLER/);
  await bus.start();
  await assert.rejects(() => bus.request('a', 'match:command', {}), /INVALID_REMOTE_NODE/);
  await bus.close();
});
