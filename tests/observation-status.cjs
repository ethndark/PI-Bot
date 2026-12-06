'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Team}=require('../src/team');
// Stage 1 observation path: the host collaboration projection decides the terminal state,
// so a settled job reads the transcript once instead of waiting for two identical
// fingerprints. Every host read is optional — a build without the operation, or a failed
// read, must leave the legacy path untouched.
const OPERATION='session/collaboration/status';
const team=pi=>Object.assign(Object.create(Team.prototype),{pi,hostOps:null,progressReads:new Map(),progressMs:1500});

test('the operation catalog is probed once and only cached after a successful read',async()=>{
  let calls=0;const t=team({desktop:{listOperations:async()=>{calls++;return [{id:OPERATION},{id:'session/get'}];}}});
  assert.equal((await t.hostOperations()).has(OPERATION),true);
  assert.equal((await t.hostOperations()).has(OPERATION),true);
  assert.equal(calls,1);
  const failing=team({desktop:{listOperations:async()=>{throw Error('host not ready');}}});
  assert.equal((await failing.hostOperations()).size,0);
  assert.equal(failing.hostOps,null,'a failed probe must stay retryable');
  const missing=team({desktop:{}});
  assert.equal((await missing.hostOperations()).size,0);
});

test('host status is unavailable without the operation, on a failed read, or without a status',async()=>{
  const noOperation=team({desktop:{listOperations:async()=>[{id:'session/get'}],invoke:async()=>{throw Error('must not be called');}}});
  assert.equal(await noOperation.hostStatus('s'),null);
  const failing=team({desktop:{listOperations:async()=>[{id:OPERATION}],invoke:async()=>{throw Error('PERMISSION_DENIED');}}});
  assert.equal(await failing.hostStatus('s'),null);
  const shapeless=team({desktop:{listOperations:async()=>[{id:OPERATION}],invoke:async()=>({observedAt:'now'})}});
  assert.equal(await shapeless.hostStatus('s'),null);
  let seen=null;const ok=team({desktop:{listOperations:async()=>[{id:OPERATION}],invoke:async input=>{seen=input;return {sessionId:'s',status:'completed'};}}});
  assert.deepEqual(await ok.hostStatus('s'),{sessionId:'s',status:'completed'});
  assert.deepEqual(seen,{operation:OPERATION,args:[{sessionId:'s'}]});
});

test('a host-confirmed terminal turn settles from a single transcript read',async()=>{
  let reads=0;const t=team({});t.inspectOnce=async()=>{reads++;return {replies:[{id:'a1',status:'completed'}],tools:[],text:'结果'};};
  const evidence=await t.inspectFinal({id:'j',sessionId:'s'});
  assert.equal(reads,1);
  assert.equal(evidence.text,'结果');
  assert.equal(evidence.pending,undefined);
});

test('a reply still marked streaming gets another read before it is accepted',async()=>{
  let reads=0;const t=team({});t.inspectOnce=async()=>{reads++;return reads<3?{replies:[{id:'a1',status:'streaming'}],tools:[],text:'半段'}:{replies:[{id:'a1',status:'completed'}],tools:[],text:'完整'};};
  const evidence=await t.inspectFinal({id:'j',sessionId:'s'});
  assert.equal(reads,3);
  assert.equal(evidence.text,'完整');
  const stuck=team({});let attempts=0;stuck.inspectOnce=async()=>{attempts++;return {replies:[{id:'a1',status:'streaming'}],tools:[],text:'半段'};};
  const pending=await stuck.inspectFinal({id:'j',sessionId:'s'});
  assert.equal(attempts,4);
  assert.equal(pending.pending,true);
});

test('an unmatched input stays ambiguous without further reads',async()=>{
  let reads=0;const t=team({});t.inspectOnce=async()=>{reads++;return {ambiguous:true};};
  assert.deepEqual(await t.inspectFinal({id:'j',sessionId:'s'}),{ambiguous:true});
  assert.equal(reads,1);
});

function settler(hostSettled){
  const calls=[];const t=team({});
  Object.assign(t,{active:()=>true,observed:new Set(),save:async()=>{},handoffs:{settled:async()=>false,root:job=>job},waiters:new Map(),
    inspectFinal:async()=>{calls.push('final');return {replies:[{id:'a1'}],tools:[],text:'结果'};},
    inspect:async()=>{calls.push('legacy');return {replies:[{id:'a1'}],tools:[],text:'结果'};}});
  const job={id:'j',sessionId:'s',status:'running'};
  return {t,job,calls,run:()=>t.settle(job,'completed',hostSettled?{hostSettled:true,recoveryOnly:true}:{recoveryOnly:true})};
}

test('settle uses the single-read path only when the host confirmed the terminal state',async()=>{
  const host=settler(true);await host.run();
  assert.deepEqual(host.calls,['final']);
  assert.equal(host.job.status,'completed');
  assert.equal(host.job.result,'结果');
  const legacy=settler(false);await legacy.run();
  assert.deepEqual(legacy.calls,['legacy']);
  assert.equal(legacy.job.status,'completed');
});

function poller(hostStatus){
  const settled=[];const t=team({desktop:{listOperations:async()=>[{id:OPERATION}],invoke:async input=>input.operation===OPERATION?{sessionId:'s',status:hostStatus}:{status:{isRunning:false}}}});
  Object.assign(t,{polling:false,stopped:false,storeConflict:false,observed:new Set(),lastUsageBackfill:Date.now(),reconcile:async()=>{},save:async()=>{},track:()=>{},settle:async(job,reason,options)=>settled.push(options||{})});
  t.state={bots:[],rooms:[],jobs:[{id:'j',botId:'a',sessionId:'s',turnId:'turn',status:'running'}],questions:[],views:[],workBatches:[]};
  return {t,settled};
}

test('poll marks the settle as host-confirmed only for an explicit terminal projection',async()=>{
  for(const status of ['completed','failed','cancelled']){const terminal=poller(status);await terminal.t.poll().catch(()=>{});assert.deepEqual(terminal.settled,[{hostSettled:true}],status);}
  // `idle` covers a turn the host has not classified, so it must not skip the fingerprint wait.
  for(const status of ['running','waiting_permission','idle']){const running=poller(status);await running.t.poll().catch(()=>{});assert.deepEqual(running.settled,[{}],status);}
});
