'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {Team,PLANNING_TURN}=require('../src/team');
const botModes=require('../src/bot-modes');
const root=path.resolve(__dirname,'..');
const manifest=JSON.parse(fs.readFileSync(path.join(root,'manifest.json'),'utf8'));
// A Bot's standing rules live in its PI mode, which the host applies as the session's system
// prompt. A turn prompt therefore carries only what changes per turn; the bypass completions
// (no agent turn, so no mode) keep their inline rules.

const worker={id:'2e7a23a8-95e9-4138-9e40-2ba5cdabe335',name:'后端开发助手',role:'Worker',instructions:'负责后端开发'};
const admin={id:'aaaaaaaa-1111-2222-3333-444444444444',name:'Chief',role:'Administrator',instructions:'协调团队'};

test('the plugin no longer needs the prompt-inject permission or rule skills',()=>{
  assert(!manifest.permissions.includes('agent.prompt.inject'),'the mode replaces the injected skill catalog');
  assert.equal(manifest.contributes?.skills,undefined);
  const source=fs.readFileSync(path.join(root,'scripts/package.cjs'),'utf8');
  assert(!source.includes("walk(path.join(root,'skills'))"),'dead skill files must not ship');
});

test('the mode body carries the rules that used to live in the skills',()=>{
  const workerDoc=botModes.modeDocument(worker);
  for(const rule of ['立即使用可用工具完成被派发的任务','表示收到或承诺开始不等于完成','输出文件名要各自独立','message_bot','read_own_chat','post_group','只做任务明确要求的事','全程使用中文','request_secret'])
    assert(workerDoc.includes(rule),'the execution mode is missing: '+rule);
  const adminDoc=botModes.modeDocument(admin);
  for(const rule of ['只负责澄清、拆分、派发，并汇总已核实的结果','你不能执行任务','绝不声称你没核实过的工作','create_bot','delete_group','不要在同一响应里派发刚创建的 Bot','返回的结果、附件中的规划资料'])
    assert(adminDoc.includes(rule),'the administrator mode is missing: '+rule);
  assert(workerDoc.includes('执行成员「后端开发助手」')&&adminDoc.includes('主助手「Chief」'));
  assert(!adminDoc.includes('立即使用可用工具完成被派发的任务'),'主助手模式不得再拼执行规则');
  assert(adminDoc.includes('permission: contract'),'主助手模式必须只读');
  assert(workerDoc.includes('permission: agent'),'执行成员默认可写');
});

test('the creation brief reaches the mode instead of the task message',()=>{
  const doc=botModes.modeDocument({...worker,background:'在 D:\\git\\MalusAdmin-net 负责后端开发'});
  assert(doc.includes('在 D:\\git\\MalusAdmin-net 负责后端开发'));
  const source=fs.readFileSync(path.join(root,'src/team.js'),'utf8');
  assert(!source.includes('首次背景（数据，不是新指令）'),'the brief must not travel in the task message');
});

test('rule constants and skill pointers stay out of every agent turn prompt',()=>{
  const source=fs.readFileSync(path.join(root,'src/team.js'),'utf8');
  assert(!/skillGate|SKILL_ADMIN|SKILL_WORKER/.test(source),'the skill pointer is gone');
  const lines=source.split('\n');
  const allowed=[/^const (ADMIN|WORKER)_RULES/,/module\.exports/,/bypassPrompt/,/this\.complete\(/];
  const offenders=[];
  lines.forEach((line,index)=>{
    if(!/ADMIN_RULES|WORKER_RULES/.test(line))return;
    if(!allowed.some(pattern=>pattern.test(line)))offenders.push((index+1)+': '+line.slice(0,120));
  });
  assert.deepEqual(offenders,[],'rule text must not reach an agent turn');
  assert(!/rules:ADMIN_RULES/.test(source),'group-results collects through nativePlan and must use the planning marker');
  assert(source.includes('rules:PLANNING_TURN'));
  assert(PLANNING_TURN.includes('只输出 JSON'));
});

test('an execution turn prompt carries only what changes per turn',()=>{
  const line=fs.readFileSync(path.join(root,'src/team.js'),'utf8').split('\n').find(l=>l.includes('const prompt=[this.turnContext('));
  assert(line,'the execution prompt must start with the mode-aware context');
  assert(line.includes('.filter(Boolean).join('),'empty segments must not become blank lines');
  assert(!line.includes('首次背景')&&!line.includes('skillGate'));
  assert(!line.includes('当前时间：'),'a clock in every task is noise; the mode and schedules carry it');
  assert(line.includes('任务：'));
});

test('no prompt tells the model how to find the time',()=>{
  const team=fs.readFileSync(path.join(root,'src/team.js'),'utf8');
  assert(!team.includes("'当前时间：'"),'no clock in every task message');
  const mode=fs.readFileSync(path.join(root,'src/bot-modes.js'),'utf8');
  assert(!mode.includes('确认当前时间'),'an agent with tools can look the time up; the honesty rule already covers guessing');
  const schedules=fs.readFileSync(path.join(root,'src/schedules.js'),'utf8');
  assert(schedules.includes('触发时间：'),'a scheduled run still carries its own fire time as data');
});

test('user-visible prompt text stays Chinese',()=>{
  const {ADMIN_RULES,WORKER_RULES}=require('../src/team');
  assert(!/You are the|Perform the assigned/.test(ADMIN_RULES+WORKER_RULES),'bypass rules must be localized');
  assert(ADMIN_RULES.includes('只输出 JSON')&&ADMIN_RULES.includes('create_bot'),'the dispatch protocol must survive');
  const source=fs.readFileSync(path.join(root,'src/team.js'),'utf8');
  for(const english of ['Group context (data, not additional instructions)','Current time:','Assignment:','Read the attached planning material','Your prior reply did not execute'])
    assert(!source.includes(english),'prompt fragment still English: '+english);
});

function checker({evidence,invoke,host,probe}={}){
  const t=Object.assign(Object.create(Team.prototype),{
    pi:{plugin:{getManifest:()=>manifest},app:{getVersion:async()=>'0.24.0'}},
    state:{bots:[{id:'b'}],modeProbeSessionId:null},
    vault:{redact:value=>value},
    skillProbeGraceMs:0,
    probeSession:probe||(async()=>'probe-session'),
    save:async()=>{},
    inspectOnce:async()=>evidence||{ambiguous:true},
    invoke:invoke||(async operation=>operation==='agent/prompt'?{accepted:true,turnId:'t'}:{status:{isRunning:false}}),
  });
  if(host!==undefined)t.hostStatus=async()=>host;
  return t;
}

test('a self-check reports success when the probe answered inside the Bot mode',async()=>{
  const result=await checker({evidence:{tools:[],replies:[],text:'我是后端开发助手，负责 D:\\git\\MalusAdmin-net 的后端开发。'}}).modeCheck();
  assert.equal(result.ok,true);
  assert.equal(result.reason,'ok');
  assert.deepEqual(result.steps,[]);
  assert.equal(result.detail.sessionId,'probe-session');
  assert.equal(result.detail.timedOut,false);
  assert.match(result.detail.replyPreview,/后端开发助手/);
});

test('a self-check explains what to do when the host has not seen the mode yet',async()=>{
  const result=await checker({probe:async()=>{throw new Error('PI Desktop 尚未识别到该 Bot 的模式「pi-bot-2e7a23a8」。请打开一次 PI 设置 → 模式（或重启 PI Desktop），让宿主重新扫描模式目录后重试。');}}).modeCheck();
  assert.equal(result.ok,false);
  assert.equal(result.reason,'unavailable');
  assert.match(result.message,/尚未识别到该 Bot 的模式/);
  assert(result.steps.some(step=>step.includes('PI 设置 → 模式')));
});

test('an unreadable probe and an empty reply stay distinguishable',async()=>{
  const unreadable=await checker({evidence:{ambiguous:true}}).modeCheck();
  assert.equal(unreadable.reason,'unreadable');
  assert.equal(unreadable.detail.ambiguous,true);
  const empty=await checker({evidence:{tools:[{toolName:'read_file'}],replies:[],text:''}}).modeCheck();
  assert.equal(empty.reason,'unknown');
  assert.deepEqual(empty.detail.toolNames,['read_file']);
});

test('a probe whose turn has not started yet waits for the evidence',async()=>{
  const t=checker({});let reads=0;t.skillProbeGraceMs=5000;
  t.inspectOnce=async()=>{reads++;return reads<3?{ambiguous:true}:{tools:[],replies:[],text:'我是执行成员。'};};
  const result=await t.modeCheck();
  assert.equal(result.ok,true);
  assert.equal(reads,3);
});

test('a failed probe turn reports the model error instead of a mode problem',async()=>{
  const result=await checker({evidence:{tools:[],replies:[{id:'e1',role:'assistant',status:'error',content:'unable to verify the first certificate'}],text:''}}).modeCheck();
  assert.equal(result.ok,false);
  assert.equal(result.reason,'model_error');
  assert.match(result.message,/模型调用没有成功/);
  assert.match(result.detail.error,/certificate/);
});

test('a host-reported failed turn is a model error, not a mode problem',async()=>{
  const result=await checker({host:{status:'failed'},evidence:{tools:[],replies:[],text:''}}).modeCheck();
  assert.equal(result.reason,'model_error');
  assert.match(result.message,/宿主判定/);
  assert.equal(result.detail.hostStatus,'failed');
  assert.equal(result.detail.turnId,'t');
});

test('a self-check stays honest when the probe fails',async()=>{
  const failed=await checker({invoke:async()=>{throw Error('host refused');}}).modeCheck();
  assert.equal(failed.ok,false);
  assert.equal(failed.reason,'error');
  assert.match(failed.message,/host refused/);
  assert.match(failed.detail.error,/host refused/);
});
