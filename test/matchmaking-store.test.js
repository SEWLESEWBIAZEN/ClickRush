'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { RedisMatchmakingStore, scripts } = require('../src/matchmaking-store');

// Deterministic Redis command double for store-contract tests. Real Lua execution
// must additionally be verified against Redis in the integration environment.
class FakeRedis {
  constructor() { this.queues = new Map(); this.members = new Map(); this.metadata = new Map(); }
  queue(key) { if (!this.queues.has(key)) this.queues.set(key, new Map()); return this.queues.get(key); }
  async eval(script, { keys, arguments: args }) {
    if (script === scripts.JOIN_SCRIPT) {
      const [queueKey, memberKey, metadataKey] = keys;
      const [playerId, score, raw, duration] = args;
      if (this.members.has(playerId)) throw new Error('PLAYER_ALREADY_QUEUED');
      this.members.set(playerId, duration); this.metadata.set(playerId, raw);
      this.queue(queueKey).set(playerId, Number(score));
      return [...this.queue(queueKey)].sort((a,b) => a[1]-b[1]).findIndex(x => x[0] === playerId);
    }
    if (script === scripts.LEAVE_SCRIPT) {
      const [memberKey, metadataKey] = keys; const [playerId, prefix] = args;
      const duration = this.members.get(playerId); if (!duration) return 0;
      this.queue(`${prefix}${duration}`).delete(playerId); this.members.delete(playerId); this.metadata.delete(playerId); return 1;
    }
    if (script === scripts.CLAIM_SCRIPT) {
      const [queueKey, metadataKey, memberKey] = keys; const max = Number(args[0]);
      const ids = [...this.queue(queueKey)].sort((a,b)=>a[1]-b[1]).slice(0,max).map(x=>x[0]);
      if (ids.length < 2) return [];
      const result = ids.flatMap(id => { const raw=this.metadata.get(id); this.metadata.delete(id); this.members.delete(id); this.queue(queueKey).delete(id); return raw ? [raw] : []; });
      return result;
    }
    throw new Error('Unexpected Redis script');
  }
  async zRank(key,id) { const rows=[...this.queue(key)].sort((a,b)=>a[1]-b[1]); const index=rows.findIndex(x=>x[0]===id); return index<0?null:index; }
  async zCard(key) { return this.queue(key).size; }
  async zRem(key,id) { return this.queue(key).delete(id); }
  async hDel(key,id) { return key.endsWith(':membership')?this.members.delete(id):this.metadata.delete(id); }
}

test('queue admission records membership and routing metadata atomically through one operation', async () => {
  const redis=new FakeRedis(); const store=new RedisMatchmakingStore(redis);
  const position=await store.join({playerId:'p1',duration:10,queuedAt:100,socketId:'s1',serverId:'node-a',name:'One'});
  assert.equal(position,1); assert.equal(await store.position('p1',10),1);
  assert.deepEqual(JSON.parse(redis.metadata.get('p1')), {playerId:'p1',duration:10,queuedAt:100,socketId:'s1',serverId:'node-a',name:'One'});
});

test('duplicate queue admission is rejected', async () => {
  const store=new RedisMatchmakingStore(new FakeRedis());
  const entry={playerId:'p1',duration:10,queuedAt:100,socketId:'s1',serverId:'node-a',name:'One'};
  await store.join(entry);
  await assert.rejects(store.join({...entry,socketId:'s2'}), /PLAYER_ALREADY_QUEUED/);
});

test('a batch is not claimed until at least two players exist', async () => {
  const store=new RedisMatchmakingStore(new FakeRedis());
  await store.join({playerId:'p1',duration:10,queuedAt:100,socketId:'s1',serverId:'node-a',name:'One'});
  assert.deepEqual(await store.claim(10,16),[]);
});

test('claim atomically removes up to the player cap and releases membership', async () => {
  const redis=new FakeRedis(); const store=new RedisMatchmakingStore(redis);
  for(let i=1;i<=18;i++) await store.join({playerId:`p${i}`,duration:10,queuedAt:i,socketId:`s${i}`,serverId:'node-a',name:`P${i}`});
  const batch=await store.claim(10,16);
  assert.equal(batch.length,16); assert.equal(await redis.zCard(store.queueKey(10)),2);
  assert.equal(await store.position('p1',10),null);
  assert.equal(await store.position('p18',10),2);
});

test('leaving a queue clears queue membership and routing metadata', async () => {
  const redis=new FakeRedis(); const store=new RedisMatchmakingStore(redis);
  await store.join({playerId:'p1',duration:15,queuedAt:100,socketId:'s1',serverId:'node-a',name:'One'});
  assert.equal(await store.leave('p1'),true); assert.equal(await store.leave('p1'),false);
  assert.equal(await store.position('p1',15),null); assert.equal(redis.metadata.has('p1'),false);
});
