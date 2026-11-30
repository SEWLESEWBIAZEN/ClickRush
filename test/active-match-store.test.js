'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { RedisActiveMatchStore, scripts } = require('../src/active-match-store');

class FakeRedis {
  constructor() { this.hashes = new Map(); this.zsets = new Map(); }
  hash(key) { if (!this.hashes.has(key)) this.hashes.set(key, new Map()); return this.hashes.get(key); }
  zset(key) { if (!this.zsets.has(key)) this.zsets.set(key, new Set()); return this.zsets.get(key); }
  async eval(script, {keys, arguments: a}) {
    if (script === scripts.CREATE_SCRIPT) {
      const [matchKey, playerKey, activeKey] = keys;
      const doc = JSON.parse(a[0]), ids = JSON.parse(a[1]);
      if (ids.some(id => this.hash(playerKey).has(id))) throw new Error('PLAYER_ALREADY_IN_MATCH');
      if (this.hash(matchKey).has('document')) throw new Error('MATCH_ALREADY_EXISTS');
      this.hash(matchKey).set('document', a[0]); this.hash(matchKey).set('state','waiting');
      this.zset(activeKey).add(a[3]); ids.forEach(id => this.hash(playerKey).set(id,a[3]));
      return 1;
    }
    if (script === scripts.ADD_PLAYER_SCRIPT) {
      const h=this.hash(keys[0]); if(h.get('state')!=='waiting') return -1;
      if(this.hash(keys[1]).has(a[0])) return -2;
      const doc=JSON.parse(h.get('document')); if(doc.players.length>=Number(a[4])) return -3;
      doc.players.push(JSON.parse(a[1])); h.set('document',JSON.stringify(doc)); this.hash(keys[1]).set(a[0],a[2]); return 1;
    }
    if (script === scripts.TRANSITION_SCRIPT) {
      const h=this.hash(keys[0]); const state=h.get('state');
      if (!state) return -1; if (state!==a[0]) return 0;
      const doc=JSON.parse(h.get('document')); Object.assign(doc,JSON.parse(a[2]),{state:a[1]});
      h.set('state',a[1]); h.set('document',JSON.stringify(doc)); return 1;
    }
    if (script === scripts.PRESENCE_SCRIPT) {
      const h=this.hash(keys[0]); if(!h.has('document')) return -1;
      const doc=JSON.parse(h.get('document')); const player=doc.players.find(x=>x.id===a[0]);
      if(!player) return -2; player.connected=a[1]==='1'; player.lastSeenAt=Number(a[2]);
      player.disconnectedAt=a[1]==='1'?null:Number(a[2]); h.set('document',JSON.stringify(doc)); return 1;
    }
    if (script === scripts.RELEASE_SCRIPT) {
      const h=this.hash(keys[0]);
      if(h.has('document')) { const doc=JSON.parse(h.get('document')); for(const p of doc.players) if(this.hash(keys[1]).get(p.id)===a[0]) this.hash(keys[1]).delete(p.id); }
      this.zset(keys[2]).delete(a[0]); this.hashes.delete(keys[0]); return 1;
    }
    if (script === scripts.UPDATE_PLAYER_SCRIPT) {
      const h=this.hash(keys[0]); if(h.get('state')!=='running') return -1;
      const doc=JSON.parse(h.get('document')); const p=doc.players.find(x=>x.id===a[0]);
      if(!p) return -3; if(Number(a[1])!==Number(p.seq||0)+1) return -2;
      const count=Number(a[2]); if(!Number.isInteger(count)||count<1||count>5) return -4;
      p.seq=Number(a[1]); p.score=Number(p.score||0)+count; p.inputMethod=a[3]; p.flagged=p.flagged||a[4]==='1'; p.lastInputAt=Number(a[5]);
      h.set('document',JSON.stringify(doc)); return 1;
    }
    if (script === scripts.FINALIZE_SCRIPT) {
      const h=this.hash(keys[0]); const state=h.get('state'); if(!state) return -1;
      if(state==='finished'||state==='cancelled') return 0;
      const doc=JSON.parse(h.get('document')); doc.state=a[0]; doc.finishedAt=a[1]; doc.results=JSON.parse(a[2]);
      h.set('state',a[0]); h.set('document',JSON.stringify(doc)); this.zset(keys[1]).delete(a[3]); return 1;
    }
    throw new Error('Unexpected script');
  }
  async hGet(key,field) { return this.hash(key).get(field) ?? null; }
  async hDel(key,field) { return this.hash(key).delete(field); }
  async zRange(key,start,stop) { return [...this.zset(key)].slice(start,stop+1); }
  async zRem(key,value) { return this.zset(key).delete(value); }
  async del(key) { return this.hashes.delete(key); }
  multi() {
    const ops=[];
    const api={zRem:(...a)=>{ops.push(()=>this.zRem(...a));return api;},hDel:(...a)=>{ops.push(()=>this.hDel(...a));return api;},del:(...a)=>{ops.push(()=>this.del(...a));return api;},exec:async()=>Promise.all(ops.map(fn=>fn()))};
    return api;
  }
}
const sample = (id='m1') => ({
  id, duration:10, createdAt:1000,
  players:new Map([
    ['p1',{name:'One',score:0,seq:0,connected:true}],
    ['p2',{name:'Two',score:0,seq:0,connected:true}]
  ])
});

test('creates shared match and indexes every player', async()=>{
  const r=new FakeRedis(), s=new RedisActiveMatchStore(r);
  await s.create(sample());
  assert.equal(await s.matchForPlayer('p1'),'m1');
  assert.equal((await s.get('m1')).players.length,2);
  assert.deepEqual(await s.activeIds(),['m1']);
});
test('prevents a player from being assigned to two active matches atomically', async()=>{
  const s=new RedisActiveMatchStore(new FakeRedis()); await s.create(sample('m1'));
  await assert.rejects(s.create(sample('m2')),/PLAYER_ALREADY_IN_MATCH/);
});
test('match lifecycle transition is compare-and-set', async()=>{
  const s=new RedisActiveMatchStore(new FakeRedis()); await s.create(sample());
  assert.equal(await s.transition('m1','waiting','countdown',{startedAt:2000}),true);
  assert.equal(await s.transition('m1','waiting','cancelled'),false);
  assert.equal((await s.get('m1')).startedAt,2000);
});
test('score update enforces server-side sequence progression', async()=>{
  const s=new RedisActiveMatchStore(new FakeRedis()); await s.create(sample());
  await s.transition('m1','waiting','countdown');
  await s.transition('m1','countdown','running',{startedAt:2000,endsAt:12000});
  await s.updatePlayer('m1',{playerId:'p1',seq:1,count:3,inputMethod:'mouse'});
  await assert.rejects(s.updatePlayer('m1',{playerId:'p1',seq:1,count:3}),/INVALID_INPUT_SEQUENCE/);
  assert.equal((await s.get('m1')).players[0].score,3);
});
test('finalization is idempotent and preserves result payload', async()=>{
  const s=new RedisActiveMatchStore(new FakeRedis()); await s.create(sample());
  const results=[{playerId:'p1',score:7,rank:1}];
  assert.equal(await s.finalize('m1','finished','2026-11-29T00:00:00.000Z',results),true);
  assert.equal(await s.finalize('m1','finished','2026-11-29T00:00:01.000Z',results),false);
  assert.deepEqual((await s.get('m1')).results,results);
});
test('release removes match and player indexes', async()=>{
  const r=new FakeRedis(),s=new RedisActiveMatchStore(r); await s.create(sample());
  await s.release('m1',['p1','p2']);
  assert.equal(await s.get('m1'),null); assert.equal(await s.matchForPlayer('p1'),null);
});

test('presence updates are shared and reconnect clears disconnect timestamp', async()=>{
  const s=new RedisActiveMatchStore(new FakeRedis()); await s.create(sample());
  await s.setPresence('m1','p1',false,3000);
  assert.equal((await s.get('m1')).players[0].disconnectedAt,3000);
  await s.setPresence('m1','p1',true,4000);
  assert.equal((await s.get('m1')).players[0].connected,true);
  assert.equal((await s.get('m1')).players[0].disconnectedAt,null);
});
test('finalization removes match from active recovery index', async()=>{
  const r=new FakeRedis(),s=new RedisActiveMatchStore(r); await s.create(sample());
  await s.finalize('m1','finished','2026-11-29T00:00:00.000Z',[]);
  assert.deepEqual(await s.activeIds(),[]);
});
test('lifecycle rejects illegal transitions and invalid input counts', async()=>{
  const s=new RedisActiveMatchStore(new FakeRedis()); await s.create(sample());
  await assert.rejects(s.transition('m1','waiting','running'),/INVALID_MATCH_TRANSITION/);
  await s.transition('m1','waiting','countdown'); await s.transition('m1','countdown','running');
  await assert.rejects(s.updatePlayer('m1',{playerId:'p1',seq:1,count:6}),/INVALID_INPUT_COUNT/);
});

test('private-room admission atomically adds a player to a waiting match', async()=>{
  const s=new RedisActiveMatchStore(new FakeRedis()); await s.create(sample());
  await s.addPlayer('m1',{id:'p3',name:'Three'});
  assert.equal((await s.get('m1')).players.length,3);
  assert.equal(await s.matchForPlayer('p3'),'m1');
});
test('private-room admission rejects duplicate player ownership', async()=>{
  const s=new RedisActiveMatchStore(new FakeRedis()); await s.create(sample());
  await assert.rejects(s.addPlayer('m1',{id:'p1',name:'One'}),/PLAYER_ALREADY_IN_MATCH/);
});

test('persists private-room recovery metadata', async()=>{
  const s=new RedisActiveMatchStore(new FakeRedis());
  const match=sample('private1'); match.isPrivate=true; match.hostId='p1';
  await s.create(match);
  const restored=await s.get('private1');
  assert.equal(restored.isPrivate,true); assert.equal(restored.hostId,'p1');
});
