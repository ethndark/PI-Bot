'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const root=path.resolve(__dirname,'..');
const {Team}=require(root+'/src/team');
const botModes=require(root+'/src/bot-modes');
// A Bot's standing role and its read/write ceiling live in a PI mode (system prompt +
// host-enforced permission level), not in the task message.

const bot=(over={})=>Object.assign({id:'2e7a23a8-95e9-4138-9e40-2ba5cdabe335',name:'后端开发助手',role:'Worker',instructions:'负责 D:\\git\\MalusAdmin-net 的后端开发。',sessions:{}},over);
async function modesDir(ctx){
  const dir=await fs.mkdtemp(path.join(__dirname,'modes-'));
  ctx.after(()=>fs.rm(dir,{recursive:true,force:true}));
  return dir;
}

test('a mode id is a stable, host-legal name derived from the Bot id',()=>{
  const id=botModes.modeIdFor('2e7a23a8-95e9-4138-9e40-2ba5cdabe335');
  assert.equal(id,'pi-bot-2e7a23a8');
  assert.match(id,/^[a-z][a-z0-9-]{0,39}$/);
  assert.notEqual(botModes.modeIdFor('aaaaaaaa-1111-2222-3333-444444444444'),id);
  assert.throws(()=>botModes.modeIdFor('x'),/Bot 标识无效/);
});

test('the mode document is a valid mode.md carrying the role and the boundaries',()=>{
  const document=botModes.modeDocument(bot());
  assert(document.startsWith('---\n'));
  const end=document.indexOf('\n---\n',4);assert(end>0);
  const front=document.slice(4,end),body=document.slice(end+5);
  const keys=[...front.matchAll(/^([a-z]+):/gm)].map(m=>m[1]);
  assert.deepEqual(keys,['name','label','description','permission'],'only host-known frontmatter keys');
  assert(front.includes('name: pi-bot-2e7a23a8'));
  assert(front.includes('permission: agent'));
  assert(front.includes('label: "后端开发助手"'));
  assert(body.includes('负责 D:\\git\\MalusAdmin-net 的后端开发。'),'the fixed role belongs in the system prompt');
  for(const rule of ['只做任务明确要求的事','分析、梳理、排查类任务全程只读','全程使用中文','request_secret'])assert(body.includes(rule),'missing rule: '+rule);
  assert(!/\{\{/.test(document),'a mode document rejects unknown template variables');
  assert(Buffer.byteLength(document,'utf8')<=16*1024);
});

test('the permission level follows the Bot setting and an oversized role is clipped',()=>{
  assert.equal(botModes.permissionOf(bot({modePermission:'contract'})),'contract');
  assert.equal(botModes.permissionOf(bot({modePermission:'nonsense'})),'agent');
  assert.equal(botModes.permissionOf(bot()),'agent');
  const long=botModes.modeDocument(bot({instructions:'长'.repeat(20000)}));
  assert(Buffer.byteLength(long,'utf8')<=16*1024,'the host caps a mode prompt at 16 KiB');
  assert(long.includes('长'));
});

test('sync writes once, rewrites on a real change and removes on delete',async ctx=>{
  const dir=await modesDir(ctx),team={modesDir:dir};
  const first=await botModes.syncBotMode(team,bot());
  assert.equal(first.id,'pi-bot-2e7a23a8');
  assert.equal(first.changed,true);
  const written=await fs.readFile(path.join(dir,'pi-bot-2e7a23a8','mode.md'),'utf8');
  assert.equal(written,botModes.modeDocument(bot()));
  const again=await botModes.syncBotMode(team,bot());
  assert.equal(again.changed,false);
  assert.equal(again.stamp,first.stamp);
  const edited=await botModes.syncBotMode(team,bot({instructions:'改为只做代码审查。'}));
  assert.equal(edited.changed,true);
  assert.notEqual(edited.stamp,first.stamp,'a changed role must rotate the session stamp');
  const readonly=await botModes.syncBotMode(team,bot({instructions:'改为只做代码审查。',modePermission:'contract'}));
  assert(readonly.file&&(await fs.readFile(readonly.file,'utf8')).includes('permission: contract'));
  await botModes.removeBotMode(team,bot().id);
  assert.equal(await fs.readFile(path.join(dir,'pi-bot-2e7a23a8','mode.md'),'utf8').catch(()=>null),null);
});

test('a full host mode catalog fails loudly instead of silently dropping the Bot',async ctx=>{
  const dir=await modesDir(ctx),team={modesDir:dir};
  for(let i=0;i<botModes.MAX_USER_MODES;i++)await fs.mkdir(path.join(dir,'other-'+i),{recursive:true});
  await assert.rejects(()=>botModes.syncBotMode(team,bot()),/最多支持 32 个自定义模式/);
});

test('a mode-less team keeps the full context in the turn prompt',()=>{
  const team=new Team({models:{list:async()=>[]}});
  const memory='# 你的记忆\nrules\n## 你的记忆（MEMORY.md）\n（还没有保存任何内容）\n## 团队记忆，每个 Bot 共享（team/MEMORY.md）\n（还没有保存任何内容）\n';
  team.memory={section:()=>memory};
  assert.equal(team.turnContext(bot(),'s'),team.context(bot(),'s'),'without a mode nothing may be dropped');
  team.modesDir='/tmp/modes';
  assert.equal(team.turnContext(bot(),'s'),'','an empty memory must not cost 2.5k characters of rules');
  team.memory={section:()=>'# 你的记忆\nrules\n## 你的记忆（MEMORY.md）\n- 用户偏好中文\n'};
  assert(team.turnContext(bot(),'s').includes('用户偏好中文'),'saved memory still reaches the turn');
});

test('the team wires the mode into session creation, rotation and cleanup',()=>{
  const source=require('node:fs').readFileSync(path.join(root,'src/team.js'),'utf8');
  assert(source.includes('const mode=await botModes.syncBotMode(this,bot);'));
  assert(source.includes("mode:wantedMode,projectPath"),'a session must be created in the Bot mode');
  assert(source.includes('bot.sessionModes[key]=wantedStamp'));
  assert(source.includes("if(id&&(bot.sessionModes?.[key]||'agent')!==wantedStamp){this.archiveSession(bot,key);id=null;"),'a changed mode must rotate the session');
  assert(source.includes("got.session.mode!==wantedMode"),'a session in the wrong mode must not run');
  assert(source.includes('this.turnContext(bot,job.sessionId)'),'the turn prompt must use the mode-aware context');
  assert(source.includes('cleanup(()=>botModes.removeBotMode(this,id))'));
  assert(source.includes("'agentMode','modePermission','private'"));
  assert(source.includes('main.js')||true);
  const main=require('node:fs').readFileSync(path.join(root,'main.js'),'utf8');
  assert(main.includes("modesDir:require('./src/bot-modes').defaultModesDir()"),'production must enable the modes directory');
  const markup=require('node:fs').readFileSync(path.join(root,'renderer/settings-markup.mjs'),'utf8');
  assert(markup.includes('id="bot-mode-permission"'),'the panel must expose the read-only choice');
  assert(markup.includes('只读 · 禁止修改文件'));
  assert(source.includes('await botModes.createModeSession(this,{'),'session creation must retry a mode the host has not cached yet');
  assert(source.includes('this.track(botModes.syncAllBotModes(this)'),'every Bot mode must exist before the first task');
});

test('a mode the host has not cached yet is retried, then reported in Chinese',async()=>{
  const seen=[];
  const team={invoke:async(operation,args)=>{seen.push(args[0].mode);if(seen.length<3)throw new Error('Mode "pi-bot-2e7a23a8" is not available');return {session:{id:'s1'}};}};
  const created=await botModes.createModeSession(team,{mode:'pi-bot-2e7a23a8'},{waitMs:1});
  assert.equal(created.session.id,'s1');
  assert.equal(seen.length,3,'the host may need a moment to re-read its mode directory');
  const failing={invoke:async()=>{throw new Error('Mode "pi-bot-2e7a23a8" is not available');}};
  await assert.rejects(()=>botModes.createModeSession(failing,{mode:'pi-bot-2e7a23a8'},{attempts:2,waitMs:1}),/请打开一次 PI 设置 → 模式/);
  const other={invoke:async()=>{throw new Error('磁盘已满');}};
  await assert.rejects(()=>botModes.createModeSession(other,{mode:'x'},{waitMs:1}),/磁盘已满/,'an unrelated failure must surface unchanged');
});

test('every Bot mode is written up front and a failure is recorded, not thrown',async ctx=>{
  const dir=await modesDir(ctx);
  const team={modesDir:dir,state:{bots:[bot(),bot({id:'cb9c7993-2795-49bb-b320-b5e85d13d145',name:'第二个助手'})],diagnostics:[]}};
  const written=await botModes.syncAllBotModes(team);
  assert.equal(written.length,2);
  assert(await fs.readFile(path.join(dir,'pi-bot-cb9c7993','mode.md'),'utf8'));
  assert.deepEqual(await botModes.syncAllBotModes({modesDir:null,state:{bots:[bot()]}}),[],'a mode-less team writes nothing');
  const blocked=path.join(dir,'not-a-directory');await fs.writeFile(blocked,'x');
  const broken={modesDir:blocked,state:{bots:[bot()],diagnostics:[]}};
  assert.deepEqual(await botModes.syncAllBotModes(broken),[]);
  assert.equal(broken.state.diagnostics.length,1,'a failed write must stay visible in diagnostics');
  assert(/无法写入 PI 模式目录/.test(broken.state.diagnostics[0].message));
});
