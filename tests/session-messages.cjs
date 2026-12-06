'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Team}=require('../src/team');
// Host-authenticated session messages arrive as user rows carrying `sessionMessage`
// provenance. They are agent-to-agent input, so they must stay inside the evidence
// window instead of ending it the way a human message does.
const completion={messageId:'receipt-1',sourceSessionId:'worker-1',sourceTitle:'Build',targetSessionId:'native-a',kind:'completion',replyToMessageId:'delivery-1'};
const task={messageId:'receipt-2',sourceSessionId:'worker-2',sourceTitle:'Tests',targetSessionId:'native-a',kind:'task'};
function reader(messages){
  return {
    vault:{clean:value=>value,redact:value=>value},
    invoke:async(operation,args)=>{assert.equal(operation,'session/get');assert.equal(args[0].id,'native-a');return {session:{messages,hasMoreBefore:false}};},
  };
}
const inspect=(messages,job={id:'job',sessionId:'native-a'})=>Team.prototype.inspectOnce.call(reader(messages),job);

test('a completion session message does not truncate the evidence window',async()=>{
  const evidence=await inspect([
    {id:'job',role:'user',content:'任务'},
    {id:'a1',role:'assistant',content:'第一段'},
    {id:'c1',role:'user',content:'Build · completed\n报告正文',sessionMessage:completion},
    {id:'a2',role:'assistant',content:'最终答复'},
  ]);
  assert.equal(evidence.isLatestInput,true);
  assert.deepEqual(evidence.replies.map(m=>m.id),['a1','a2']);
  assert.equal(evidence.text,'第一段\n最终答复');
  assert.equal(evidence.tools.length,0);
});

test('a human message still ends the evidence window',async()=>{
  const evidence=await inspect([
    {id:'job',role:'user',content:'任务'},
    {id:'a1',role:'assistant',content:'第一段'},
    {id:'u2',role:'user',content:'用户新消息'},
    {id:'a2',role:'assistant',content:'不该被收集'},
  ]);
  assert.equal(evidence.isLatestInput,false);
  assert.deepEqual(evidence.replies.map(m=>m.id),['a1']);
  assert.equal(evidence.text,'第一段');
});

test('session messages stay inside the window until a human message ends it',async()=>{
  const evidence=await inspect([
    {id:'job',role:'user',content:'任务'},
    {id:'a1',role:'assistant',content:'第一段'},
    {id:'c1',role:'user',content:'Build · completed\n报告',sessionMessage:completion},
    {id:'a2',role:'assistant',content:'第二段'},
    {id:'t1',role:'user',content:'{"task":"继续"}',sessionMessage:task},
    {id:'a3',role:'assistant',content:'第三段'},
    {id:'u2',role:'user',content:'用户新消息'},
    {id:'a4',role:'assistant',content:'不该被收集'},
  ]);
  assert.equal(evidence.isLatestInput,false);
  assert.deepEqual(evidence.replies.map(m=>m.id),['a1','a2','a3']);
  assert.equal(evidence.text,'第一段\n第二段\n第三段');
});

test('a session message is never collected as a reply or a tool',async()=>{
  const evidence=await inspect([
    {id:'job',role:'user',content:'任务'},
    {id:'c1',role:'user',content:'Build · completed\n报告',sessionMessage:completion},
    {id:'a1',role:'assistant',content:'答复'},
  ]);
  assert.deepEqual(evidence.replies.map(m=>m.id),['a1']);
  assert.equal(evidence.tools.length,0);
  assert.equal(evidence.text,'答复');
});

test('an unmatched input stays ambiguous',async()=>{
  const evidence=await inspect([{id:'other',role:'user',content:'别的任务'}],{id:'job',sessionId:'native-a'});
  assert.equal(evidence.ambiguous,true);
});
