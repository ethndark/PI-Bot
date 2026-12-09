'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const root=path.resolve(__dirname,'..');
const {Team}=require(root+'/src/team');
// A group-scoped direct chat is one more host session: its own session key and its own chat
// store, so the user's messages never enter the room log or the Bot's global private chat.

function fixture(){
  const team=new Team({models:{list:async()=>[]}});
  team.state={version:1,bots:[{id:'b1',name:'后端开发助手',role:'Worker',sessions:{},chat:[]},{id:'b2',name:'策划助手',role:'Worker',sessions:{},chat:[]}],rooms:[{id:'r1',name:'协作组',members:['b1','b2'],adminId:'b2',log:[{who:'User',text:'在吗',at:'2026-12-06T16:00:00.000Z'}]}],jobs:[],completions:[]};
  team.save=async(rollback,mutate)=>{if(typeof mutate==='function')mutate();};
  team.commitEdit=async()=>{};team.execute=async()=>{};team.userSpoke=()=>{};team.vault={redact:text=>text,clean:value=>value};
  return team;
}

test('a direct message to a worker stays out of the room log and the global chat',async()=>{
  const team=fixture();
  const result=await team.runPrivateChat('b1','只问你一件事',{directRoomId:'r1'});
  assert.equal(team.bot('b1').chat.length,0,'the global private chat is untouched');
  assert.equal(team.room('r1').log.length,1,'nothing is posted into the room');
  const job=team.state.jobs.find(j=>j.id===result.jobId);
  assert.equal(job.directRoomId,'r1','the job carries its scope');
  assert.equal(job.roomId,undefined,'it is not a group task');
});

test('a planner Bot keeps its scoped chat apart from the global one',async()=>{
  const team=fixture();
  const admin={id:'a1',name:'Chief',role:'Administrator',sessions:{},chat:[]};
  team.state.bots.push(admin);team.room('r1').members.push('a1');team.room('r1').adminId='a1';
  team.nativePlan=async()=>({text:JSON.stringify({reply:'已收到',assignments:[]}),usageId:'u1'});
  team.complete=async()=>({text:JSON.stringify({reply:'已收到',assignments:[]}),usageId:'u1'});
  await team.runPrivateChat('a1','私聊一句',{directRoomId:'r1'});
  assert.equal(admin.chat.length,0,'the global private chat is untouched');
  assert.equal(admin.directChats.r1.length,2,'the question and the reply stay in the scoped chat');
  assert.equal(admin.directChats.r1[0].text,'私聊一句');
});

test('a Bot outside the room cannot be opened as a direct chat',async()=>{
  const team=fixture();team.room('r1').members=['b2'];
  await assert.rejects(()=>team.runPrivateChat('b1','你好',{directRoomId:'r1'}),/不在这个群聊里/);
  await assert.rejects(()=>team.runPrivateChat('b1','你好',{directRoomId:'missing'}),/群聊不存在/);
});

test('the scoped session key is a real host session key',async()=>{
  const team=fixture();
  // 测试不碰用户家目录：PI-Bot 的会话目录指向临时目录。
  const realWorkspace=process.env.PI_BOT_WORKSPACE_DIR;
  process.env.PI_BOT_WORKSPACE_DIR=require('node:fs').mkdtempSync(path.join(require('node:os').tmpdir(),'pi-direct-'));
  const target=team.bot('b1');target.id='cb9c7993-2795-49bb-b320-b5e85d13d145';
  team.modesDir=path.join(__dirname,'modes-direct');
  team.pi={workspace:{get:async()=>({path:'D:/x'})},models:{list:async()=>[{key:'k',providerId:'p',modelId:'m',isDefault:true}]}};
  let created='agent';
  team.invoke=async(operation,args)=>{
    if(operation==='session/create'){created=args?.[0]?.mode||'agent';return {session:{id:'s-direct'}};}
    if(operation==='session/get')return {session:{mode:created,projectPath:'D:/x',providerId:'p',modelId:'m',capabilities:{canPrompt:true}}};
    throw Error(operation);
  };
  const id=await team.session(null,target,0,'direct:r1');
  assert.equal(id,'s-direct');
  assert.equal(target.sessions['direct:r1'],'s-direct');
  assert.equal(target.sessions.private,undefined,'the global private session is not reused');
  require('node:fs').rmSync(process.env.PI_BOT_WORKSPACE_DIR,{recursive:true,force:true});
  if(realWorkspace===undefined)delete process.env.PI_BOT_WORKSPACE_DIR;else process.env.PI_BOT_WORKSPACE_DIR=realWorkspace;
});

test('every in-group entry point opens the scoped chat',()=>{
  const app=fs.readFileSync(path.join(root,'renderer/app.mjs'),'utf8');
  const main=fs.readFileSync(path.join(root,'main.js'),'utf8');
  assert(app.includes("select('bot',author.id,undefined,roomId)"),'message author avatar');
  assert(app.includes("select('bot',member.id,undefined,value.id)"),'room settings member row');
  assert(app.includes("select('bot',id,undefined,item.id)"),'room details member row');
  assert(app.includes("select('bot',member.id,undefined,selected?.kind==='room'?selected.id:undefined)"),'mention token');
  assert(app.includes('entry.target.roomId'),'the composer sends the scope');
  assert(main.includes('directRoomId:input.roomId'),'the channel maps the scope');
});
