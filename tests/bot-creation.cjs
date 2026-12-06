'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {pathToFileURL}=require('node:url');
const root=path.resolve(__dirname,'..');
const {Team}=require(root+'/src/team'),{Vault}=require(root+'/src/vault'),{Handoffs}=require(root+'/src/handoffs'),{LongMessages}=require(root+'/src/long-messages');
const {createBotFrom,deliverKickoffs}=require(root+'/src/roster-actions');
// A newly created Bot must never start a model conversation on its own. It greets with a
// card (no model call) and the creation brief stays as background for the first real task.
async function fixture(ctx){
  const dir=await fs.mkdtemp(path.join(__dirname,'fixture-'));
  const team=new Team({models:{list:async()=>[]}});
  team.data=dir;team.file=path.join(dir,'team.json');
  team.state={version:1,bots:[{id:'admin',name:'Chief',role:'Administrator',modelKey:'',sessions:{}}],rooms:[],jobs:[],schedules:[],questions:[],archives:[],unattended:{sent:0}};
  team.vault=new Vault({...team,backups:{root:dir}});team.handoffs=new Handoffs(team);team.longMessages=new LongMessages(team);team.queueCheckpoint=()=>{};
  team.mentions=await import(pathToFileURL(root+'/src/upstream/mentions.mjs').href);
  ctx.after(async()=>{await Promise.allSettled([...team.background]);await fs.rm(dir,{recursive:true,force:true});});
  return {team,dir};
}

test('an administrator-created Bot greets with a card and starts no task',async ctx=>{
  const {team}=await fixture(ctx);
  const bot=await createBotFrom(team,team.bot('admin'),{name:'后端开发助手',roleLabel:'后端开发',instructions:'负责后端开发',brief:'在 D:\\git\\MalusAdmin-net 负责后端开发'});
  assert.equal(bot.kickoff,undefined,'no kickoff may be queued');
  assert.equal(bot.background,'在 D:\\git\\MalusAdmin-net 负责后端开发');
  assert.equal(bot.createdBy,'admin');
  assert.equal(team.state.jobs.length,0,'no model task may be dispatched for a new Bot');
  assert.equal(bot.chat.length,1);
  assert(bot.chat[0].creationGreeting,'the greeting line must be written');
  assert(team.state.questions.some(q=>q.botId===bot.id&&q.creationGreeting),'the choice card must exist');
});

test('a pending legacy kickoff becomes background instead of a conversation',async ctx=>{
  const {team}=await fixture(ctx);
  team.state.bots.push({id:'w2',name:'旧助手',role:'Worker',modelKey:'',sessions:{},kickoff:{text:'Chief just created you for the user. Why you exist: 负责前端构建',fromBotId:'admin',fromName:'Chief'}});
  await deliverKickoffs(team);
  const bot=team.bot('w2');
  assert.equal(bot.kickoff,undefined);
  assert(bot.background.includes('负责前端构建'),'the kickoff text must be preserved as background');
  assert.equal(team.state.jobs.length,0,'migration must not dispatch a task');
});

test('deliverKickoffs is a no-op when nothing is pending',async ctx=>{
  const {team}=await fixture(ctx);
  await deliverKickoffs(team);
  assert.equal(team.state.jobs.length,0);
  assert.equal(team.state.bots[0].background,undefined);
});
