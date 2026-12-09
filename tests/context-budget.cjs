'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
const {clip,budget,compressMemory}=require('../src/context-budget');
const {Team,ADMIN_RULES}=require('../src/team');
// Context, not storage, is the scarce resource: every fragment that enters a prompt has a cap.

test('clip keeps the head of a value and marks that it was cut',()=>{
  assert.equal(clip('abc',10),'abc');
  assert.equal(clip('x'.repeat(100),10).length,11);
  assert(clip('x'.repeat(100),10).endsWith('…'));
  assert.equal(clip(undefined,10),'');
});

test('budget keeps the newest parts that fit and drops the rest',()=>{
  assert.deepEqual(budget(['a','b','c'],10),['a','b','c']);
  assert.deepEqual(budget(['aaaa','bbbb','cccc'],6),['aaaa']);
  assert.deepEqual(budget([],10),[]);
  assert.deepEqual(budget(['','x'],10),['x']);
});

test('the memory rules shrink but the remembered content survives',()=>{
  const raw='# 你的记忆\n'+'English rule line.\n'.repeat(200)+'## 你的记忆（MEMORY.md）\n- 用户偏好中文回复\n\n## 团队记忆，每个 Bot 共享（team/MEMORY.md）\n- 团队约定用中文\n';
  const compressed=compressMemory(raw);
  assert(compressed.length<raw.length/4,'the rule block must shrink');
  assert(!compressed.includes('English rule line.'));
  assert(compressed.includes('用户偏好中文回复'),'remembered content must survive');
  assert(compressed.includes('团队约定用中文'));
  assert(compressed.includes('remember'),'the save behavior must still be described');
  assert.equal(compressMemory(''),'');
  assert.equal(compressMemory('没有记忆标记'),'没有记忆标记');
});

test('a turn carries the compact memory instead of the full rule block',()=>{
  const team=new Team({models:{list:async()=>[]}});
  const rules='# 你的记忆\n'+'rule.\n'.repeat(300);
  team.memory={section:()=>rules+'## 你的记忆（MEMORY.md）\n- 记住这条\n'};
  team.modesDir='/tmp/modes';
  const context=team.turnContext({id:'b',name:'Bot'},'s');
  assert(context.includes('记住这条'));
  assert(context.length<rules.length);
  team.memory={section:()=>rules+'## 你的记忆（MEMORY.md）\n（还没有保存任何内容）\n## 团队记忆\n（还没有保存任何内容）\n'};
  assert.equal(team.turnContext({id:'b',name:'Bot'},'s'),'','an empty memory costs nothing');
});

test('no prompt fragment can grow without a cap',()=>{
  const source=fs.readFileSync(path.join(root,'src/team.js'),'utf8');
  assert(!source.includes('.slice(0,1500)'),'the group transcript cap is gone');
  assert(!source.includes("slice(-20);\n      const planningInput"),'the private planning history is uncapped again');
  assert(source.includes('planningText('),'规划输入要用人能读的清单，不是 JSON 数据块');
  assert(!source.includes('"request":content'),'用户请求不该被包成 JSON 字段');
  assert(!/workspace:dirs\.current/.test(source),'会话本身就有工作目录，不用再塞 workspace');
  assert(source.includes("clip(options.referencesText||'',1200)"),'用户资料要截断');
  assert(source.includes('budget(room.log.slice(-25)'),'the remaining chat context stays capped');
  const history=fs.readFileSync(path.join(root,'src/history.js'),'utf8');
  assert(history.includes('budget(linesOf(team,kind,ref.id)'),'referenced chats must be capped');
  const results=fs.readFileSync(path.join(root,'src/group-results.js'),'utf8');
  assert(results.includes("result:clip(j.result||'',1200)"),'a member report must not travel in full');
});

test('the administrator planning request does not repeat its own rules',()=>{
  const source=fs.readFileSync(path.join(root,'src/team.js'),'utf8');
  assert(source.includes('const reply=await this.nativePlan(null,bot,planningPrompt,planningId'),'the private planning turn runs as an agent turn, so the rules live in the mode only');
  assert(!source.includes('this.complete(bot,ADMIN_RULES'),'the rules are still sent twice');
  assert(ADMIN_RULES.length>500,'the administrator rules stay in the system prompt');
});
