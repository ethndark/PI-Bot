'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const root=path.resolve(__dirname,'..');
const {parsePlan,resolvePlan}=require(root+'/src/plans');
// A team action belongs in `actions`. When the model writes it inside `assignments` instead,
// the plan must still work: the action moves across and no member is invented.

const roster=[{id:'w1',name:'后端开发助手'}];
const createBot={type:'create_bot',name:'后端开发助手',roleLabel:'后端开发',instructions:'负责后端开发相关任务。',workDir:'D:\\git\\MalusAdmin-net'};

test('a team action written inside assignments is moved to actions',()=>{
  const text=JSON.stringify({reply:'将创建一个负责后端开发的助手，创建完成后不会立即派发任务。',assignments:[createBot]});
  const plan=parsePlan(text,[],[]);
  assert.deepEqual(plan.assignments,[],'nothing is dispatched');
  assert.equal(plan.actions.length,1);
  assert.equal(plan.actions[0].type,'create_bot');
  assert.equal(plan.actions[0].workDir,'D:\\git\\MalusAdmin-net');
});

test('an assignment without a member names the next step',()=>{
  assert.throws(()=>parsePlan('{"reply":"x","assignments":[{"task":"做点什么"}]}',roster),/botId 为空/);
});

test('an item that names both a member and an action stays invalid',()=>{
  const text=JSON.stringify({reply:'x',assignments:[{...createBot,botId:'w1',task:'做点什么'}]});
  assert.throws(()=>parsePlan(text,roster),/同时写了成员和团队动作/);
});

test('the corrective pass may move a misplaced action into actions',async()=>{
  const original=JSON.stringify({reply:'将创建助手并分派。',assignments:[createBot,{botId:'missing',task:'做点什么'}]});
  const corrected=JSON.stringify({reply:'将创建助手并分派。',assignments:[{botId:'w1',task:'做点什么'}],actions:[createBot]});
  let repaired=false;
  const plan=await resolvePlan({text:original,usageId:'u1'},{workers:()=>roster,administrators:[],repair:async()=>{repaired=true;return {text:corrected,usageId:'u2'};}});
  assert.equal(repaired,true,'the first plan was invalid, so one corrective pass ran');
  assert.equal(plan.actions.length,1,'the action the original already contained survives the correction');
  assert.equal(plan.actions[0].type,'create_bot');
  assert.equal(plan.assignments.length,1);
  assert.equal(plan.assignments[0].botId,'w1');
});

test('the planning rules name the actions key',()=>{
  for(const file of ['src/team.js','src/bot-modes.js']){
    const source=fs.readFileSync(path.join(root,file),'utf8');
    assert(source.includes('actions'),file+' names the actions key');
    assert(/绝不能把动作放进\s*`?assignments/.test(source),file+' forbids actions inside assignments');
  }
});
