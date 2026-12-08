'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),{pathToFileURL}=require('node:url');
const root=path.resolve(__dirname,'..');
const {parsePlan,resolvePlan,dispatchModeOf,autoDispatchRequested}=require(root+'/src/plans');
const {Team}=require(root+'/src/team');
// Manual dispatch: the administrator proposes ways to split the request, the user picks one, and the
// plugin admits exactly that proposal without another model turn.

const roster=[{id:'b1',name:'后端开发助手'},{id:'b2',name:'前端开发助手'}];
const proposals=[
  {label:'只查原因',description:'先定位，不改代码',assignments:[{botId:'b1',task:'定位这个报错的原因，全程只读。'}]},
  {label:'定位并修复',description:'定位后直接修',assignments:[{botId:'b1',task:'定位并修复这个报错。'},{botId:'b2',task:'同步更新前端调用。'}]}
];
const manualPlan=JSON.stringify({reply:'有两种做法，请选择。',assignments:[],proposals});
const directPlan=JSON.stringify({reply:'已派发。',assignments:[{botId:'b1',task:'定位这个报错的原因。'}]});

async function fixture(dispatchMode){
  const team=new Team({models:{list:async()=>[]}});
  team.state={version:1,
    bots:[{id:'a1',name:'Chief',role:'Administrator',sessions:{},chat:[]},{id:'b1',name:'后端开发助手',role:'Worker',sessions:{},chat:[]},{id:'b2',name:'前端开发助手',role:'Worker',sessions:{},chat:[]}],
    rooms:[{id:'r1',name:'协作组',members:['a1','b1','b2'],adminId:'a1',log:[],workEpoch:0,...(dispatchMode?{dispatchMode}:{})}],
    jobs:[],completions:[],questions:[]};
  team.save=async(rollback,mutate)=>{if(typeof mutate==='function')mutate();};
  team.commitEdit=async()=>{};team.execute=async()=>{};team.userSpoke=()=>{};team.vault={redact:text=>text,clean:value=>value,cleanState:value=>value};team.handoffs={activity:()=>({})};
  team.mentions=await import(pathToFileURL(path.join(root,'src/upstream/mentions.mjs')).href);
  team.nativePlan=async()=>({text:manualPlan,usageId:'u1'});
  return team;
}
const jobsOf=team=>team.state.jobs.filter(job=>job.roomId==='r1');

test('a group dispatches manually unless it explicitly chooses automatic',()=>{
  assert.equal(dispatchModeOf(undefined),'manual');
  assert.equal(dispatchModeOf({}),'manual');
  assert.equal(dispatchModeOf({dispatchMode:'manual'}),'manual');
  assert.equal(dispatchModeOf({dispatchMode:'auto'}),'auto');
});

test('only a whole message asking the administrator to decide switches to automatic',()=>{
  assert.equal(autoDispatchRequested('你决定'),true);
  assert.equal(autoDispatchRequested('自动派发'),true);
  assert.equal(autoDispatchRequested('你决定吧，先看看'),false);
  assert.equal(autoDispatchRequested('帮我看看这个报错，你决定'),false);
});

test('manual mode keeps the proposals and dispatches nothing',()=>{
  const plan=parsePlan(manualPlan,roster,[],{dispatchMode:'manual'});
  assert.deepEqual(plan.assignments,[]);
  assert.equal(plan.proposals.length,2);
  assert.equal(plan.proposals[0].label,'只查原因');
  assert.deepEqual(plan.proposals[1].assignments.map(item=>item.botId),['b1','b2']);
});

test('manual mode refuses a plan that dispatches directly',()=>{
  assert.throws(()=>parsePlan(directPlan,roster,[],{dispatchMode:'manual'}),/proposals/);
});

test('a proposal needs a unique title, a member and a task',()=>{
  const invalid=[
    [[{label:'',assignments:[{botId:'b1',task:'x'}]}],/标题/],
    [[{label:'同一个',assignments:[{botId:'b1',task:'x'}]},{label:'同一个',assignments:[{botId:'b2',task:'y'}]}],/重复/],
    [[{label:'空的',assignments:[]}],/没有包含任何成员任务/],
    [[{label:'找不到人',assignments:[{botId:'nope',task:'x'}]}],/不存在/],
    [[{label:'重复派发',assignments:[{botId:'b1',task:'x'},{botId:'b1',task:'y'}]}],/重复分派/]
  ];
  for(const [list,pattern] of invalid)assert.throws(()=>parsePlan(JSON.stringify({reply:'x',assignments:[],proposals:list}),roster,[],{dispatchMode:'manual'}),pattern);
});

test('automatic mode refuses proposals and still dispatches assignments',()=>{
  assert.throws(()=>parsePlan(manualPlan,roster,[],{dispatchMode:'auto'}),/不需要 proposals/);
  assert.equal(parsePlan(directPlan,roster,[],{dispatchMode:'auto'}).assignments.length,1);
});

test('the corrective pass is told to return proposals in manual mode',async()=>{
  let prompt='';
  const plan=await resolvePlan({text:directPlan,usageId:'u1'},{workers:()=>roster,administrators:[],dispatchMode:'manual',repair:async(text)=>{prompt=text;return {text:manualPlan,usageId:'u2'};}});
  assert.match(prompt,/proposals/);
  assert.equal(plan.proposals.length,2);
});

test('a manual group offers proposals instead of dispatching',async()=>{
  const team=await fixture();
  const room=team.room('r1');
  await team.coordinate(room,'线上报错了，帮我看看',{});
  assert.equal(jobsOf(team).length,0,'nothing is dispatched before the user picks');
  const question=team.state.questions.at(-1);
  assert.deepEqual(question.options.map(option=>option.label),['只查原因','定位并修复']);
  assert.equal(question.allowCustom,true);
  assert.equal(room.pendingDispatch.questionId,question.id);
  assert.ok(question.dispatchId,'the card is routed to the dispatch handler');
});

test('picking a proposal admits exactly that proposal',async()=>{
  const team=await fixture();
  const room=team.room('r1');
  await team.coordinate(room,'线上报错了，帮我看看',{});
  await team.answerQuestion({id:team.state.questions.at(-1).id,selected:['定位并修复']});
  const jobs=jobsOf(team);
  assert.deepEqual(jobs.map(job=>job.botId).sort(),['b1','b2']);
  assert.equal(jobs.find(job=>job.botId==='b2').task,'同步更新前端调用。');
  assert.equal(room.pendingDispatch,undefined,'the pending proposal is consumed');
});

test('dismissing the card dispatches nothing',async()=>{
  const team=await fixture();
  const room=team.room('r1');
  await team.coordinate(room,'线上报错了',{});
  await team.answerQuestion({id:team.state.questions.at(-1).id,dismissed:true});
  assert.equal(jobsOf(team).length,0);
  assert.match(room.log.at(-1).text,/已取消这次派发/);
});

test('a free-form answer becomes a new request for the administrator',async()=>{
  const team=await fixture();
  const room=team.room('r1');
  await team.coordinate(room,'线上报错了',{});
  const sent=[];
  team.submitMessage=async(kind,id,text)=>{sent.push({kind,id,text});};
  await team.answerQuestion({id:team.state.questions.at(-1).id,custom:'先只看日志，别动代码'});
  assert.equal(jobsOf(team).length,0);
  assert.deepEqual(sent,[{kind:'room',id:'r1',text:'先只看日志，别动代码'}]);
});

test('an automatic group dispatches the plan directly',async()=>{
  const team=await fixture('auto');
  team.nativePlan=async()=>({text:directPlan,usageId:'u1'});
  await team.coordinate(team.room('r1'),'线上报错了',{});
  assert.equal(jobsOf(team).length,1);
  assert.equal(team.state.questions.length,0,'no card is shown');
});

test('asking the administrator to decide dispatches without a card',async()=>{
  const team=await fixture();
  team.nativePlan=async()=>({text:directPlan,usageId:'u1'});
  await team.coordinate(team.room('r1'),'你决定',{});
  assert.equal(jobsOf(team).length,1);
  assert.equal(team.state.questions.length,0);
});

test('an explicit mention goes straight to that member and the administrator stays out',async()=>{
  const team=await fixture();
  const room=team.room('r1');
  await team.coordinate(room,'@后端开发助手 只查这个报错的原因',{});
  const jobs=jobsOf(team);
  assert.equal(jobs.length,1);
  assert.equal(jobs[0].botId,'b1');
  assert.equal(jobs[0].direct,true);
  assert.equal((team.state.workBatches||[]).length,0,'no result-collection batch is created');
  const receipt=room.log.find(line=>String(line.text).includes('已直接交给'));
  assert.ok(receipt,'the receipt names the recipient');
  assert.equal(receipt.who,'System','the administrator does not claim the dispatch');
  assert.match(receipt.text,/后端开发助手/);
});

test('a direct round is not summarised by the administrator',async()=>{
  const team=await fixture();
  const room=team.room('r1');
  await team.coordinate(room,'@后端开发助手 只查这个报错的原因',{});
  const job=jobsOf(team)[0];job.status='completed';job.result='原因找到了。';
  await team.runSummary(room,job.roundId);
  assert.equal(room.log.some(line=>line.summary),false,'no summary line is added');
});

test('the room settings open the session panel',()=>{
  const app=fs.readFileSync(path.join(root,'renderer/app.mjs'),'utf8');
  assert(app.includes("$('room-sessions').onclick=()=>features.sessions('room'"),'the room entry is wired');
});

test('the group setting accepts only the two dispatch modes',async()=>{
  const team=await fixture();
  await assert.rejects(()=>team.saveRoom({id:'r1',name:'协作组',members:['a1','b1'],adminId:'a1',dispatchMode:'sometimes'}),/派发方式/);
});

test('the dispatch mode cannot change while the group is working',async()=>{
  const team=await fixture();
  const room=team.room('r1');room.planning=true;
  await assert.rejects(()=>team.saveRoom({id:'r1',name:'协作组',members:room.members,adminId:'a1',dispatchMode:'auto'}),/派发方式/);
});

test('saving the group keeps an unset dispatch mode manual',async()=>{
  const team=await fixture();
  await team.saveRoom({id:'r1',name:'协作组',members:['a1','b1','b2'],adminId:'a1'});
  assert.equal(team.room('r1').dispatchMode,'manual');
});
