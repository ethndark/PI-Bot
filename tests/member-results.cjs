'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const root=path.resolve(__dirname,'..');
const results=require(root+'/src/member-results');
// A member's report must stay reachable in full: the prompt carries a numbered index and a
// member reads the one it needs instead of re-checking what another member already verified.

function room(){
  return {id:'r1',log:[
    {who:'User',text:'@后端 确认已实现的功能',at:'2026-12-06T16:28:00.000Z'},
    {who:'Chief',text:'任务已派发给执行成员。',coordinator:true,at:'2026-12-06T16:28:01.000Z'},
    {who:'后端开发助手',botId:'b1',jobId:'j1',text:'已完成盘点：编译成功，28 处 [Permission] 失效。',at:'2026-12-06T16:28:07.000Z'},
    {who:'后端开发助手',botId:'b1',jobId:'j2',text:'正在核对…',progress:true,at:'2026-12-06T16:29:00.000Z'},
    {who:'需求分析策划助手',botId:'b2',jobId:'j3',text:'文档已写入 doc/评估.md，共 230 行。',at:'2026-12-06T16:35:49.000Z'}
  ]};
}

test('only finished member results count as reusable reports',()=>{
  const found=results.reportsOf(room());
  assert.equal(found.length,2);
  assert.deepEqual(found.map(line=>line.jobId),['j1','j3']);
  assert.deepEqual(results.reportsOf({log:[]}),[]);
  assert.deepEqual(results.reportsOf(undefined),[]);
});

test('the index numbers reports in order and previews them',()=>{
  const text=results.indexText(room());
  assert(text.includes('[1] 后端开发助手'));
  assert(text.includes('[2] 需求分析策划助手'));
  assert(text.includes('完整报告 '+'已完成盘点：编译成功，28 处 [Permission] 失效。'.length+' 字'));
  assert(!text.includes('任务已派发给执行成员。'),'coordinator lines are not member results');
  assert.equal(results.indexText({log:[]}),'');
});

test('a report reads in full, and an unknown number says what to do',()=>{
  const one=results.readReport(room(),1);
  assert.equal(one.who,'后端开发助手');
  assert.equal(one.truncated,false);
  assert(one.text.includes('28 处 [Permission] 失效'));
  assert.throws(()=>results.readReport(room(),9),/本群成员成果索引/);
  const long=results.readReport({log:[{who:'X',botId:'b',jobId:'j',text:'字'.repeat(results.FULL_MAX+50),at:''}]},1);
  assert.equal(long.truncated,true);
  assert.equal(long.text.length,results.FULL_MAX);
});

test('the turn prompt offers the index and the tool that reads it',()=>{
  const source=fs.readFileSync(path.join(root,'src/team.js'),'utf8');
  const tools=fs.readFileSync(path.join(root,'src/tools.js'),'utf8');
  assert(source.includes('本群成员成果索引')&&source.includes('memberResults.indexText(scope)'),'the worker turn carries the index');
  assert(source.includes('read_group_report'),'the turn tells the member how to read a report');
  assert(tools.includes("register('read_group_report'"),'the tool is registered');
  assert(source.includes('memberResults.isReport(l)'),'member reports are not also pasted into the capped chat context');
});
