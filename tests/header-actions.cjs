'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const root=path.resolve(__dirname,'..');
const {Team}=require(root+'/src/team');
// The context readout shown next to the conversation must come from real recorded usage,
// and compressing or rotating a session stays a manual click.

function fixture(jobs=[]){
  const team=new Team({models:{list:async()=>[]}});
  team.state={version:1,bots:[{id:'b1',name:'后端开发助手',role:'Worker',sessions:{private:'s1'},sessionTurns:{private:3}}],rooms:[],jobs,completions:[]};
  team.save=async()=>{};
  return team;
}

test('a session reports the newest request it sent to the model',()=>{
  const team=fixture([
    {id:'j1',sessionId:'s1',at:'2026-12-06T10:00:00.000Z',usage:{operations:[{operationId:'a',totalTokens:8960,inputTokens:120,cacheReadTokens:8000,cacheWriteTokens:40,outputTokens:800}]}},
    {id:'j2',sessionId:'s1',at:'2026-12-06T11:00:00.000Z',usage:{operations:[{operationId:'b',totalTokens:48747,inputTokens:300,cacheReadTokens:47000,cacheWriteTokens:447,outputTokens:1000}]}},
    {id:'j3',sessionId:'other',at:'2026-12-06T12:00:00.000Z',usage:{operations:[{operationId:'c',totalTokens:999999}]}}
  ]);
  const view=team.sessionView('bot','b1');
  assert.equal(view.sessions.length,1);
  assert.equal(view.sessions[0].usage.tokens,48747,'the newest request of this session wins');
  assert.equal(view.sessions[0].usage.cacheReadTokens,47000);
});

test('a session without recorded usage stays unknown instead of guessing',()=>{
  const team=fixture([{id:'j1',sessionId:'s1',at:'2026-12-06T10:00:00.000Z'}]);
  assert.equal(team.sessionView('bot','b1').sessions[0].usage,null);
  assert.equal(team.sessionUsage(undefined),null);
});

test('token counts read as short labels',async()=>{
  const {formatTokens}=await import(require('node:url').pathToFileURL(path.join(root,'renderer/header-actions.mjs')).href);
  assert.equal(formatTokens(912),'912');
  assert.equal(formatTokens(48747),'49k');
  assert.equal(formatTokens(8960),'9.0k'.replace('.0',''));
  assert.equal(formatTokens(128000),'128k');
  assert.equal(formatTokens(1500000),'1.5M');
  assert.equal(formatTokens(null),'—');
});

test('the header keeps the manual session controls and no automatic policy',()=>{
  const header=fs.readFileSync(path.join(root,'renderer/header-actions.mjs'),'utf8');
  const app=fs.readFileSync(path.join(root,'renderer/app.mjs'),'utf8');
  const entry=fs.readFileSync(path.join(root,'renderer/entry.mjs'),'utf8');
  const markup=fs.readFileSync(path.join(root,'renderer/settings-markup.mjs'),'utf8');
  assert(header.includes('压缩会话')&&header.includes('轮换会话（带交接单）'),'both manual actions stay one click away');
  assert(!header.includes('自动策略')&&!markup.includes('自动策略'),'no leftover promise of an automatic policy');
  assert(app.includes('createHeaderActions')&&app.includes('headerActions.sync()'),'the header tools are mounted and refreshed with the state');
  assert(entry.includes('pi-bot:chrome-update'),'the window chrome re-cuts its drag holes around the new buttons');
  assert(header.includes("icon('MoreDotsIcon')"),'the more button must show a visible glyph');
  const dom=fs.readFileSync(path.join(root,'renderer/dom.mjs'),'utf8');
  assert(dom.includes('MoreDotsIcon')&&dom.includes('cx:5,cy:10,r:1.7'),'the dots glyph must be solid circles, not 1px strokes');
  assert(header.includes('MIN_INTERVAL'),'the readout refetch is throttled so it cannot lengthen the renderer call queue');
  assert(header.includes('requestAnimationFrame'),'the drag-hole recalculation is deferred instead of forcing layout on every update');
});
