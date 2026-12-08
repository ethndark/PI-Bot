'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),{pathToFileURL}=require('node:url');
const root=path.resolve(__dirname,'..');
const {Team}=require(root+'/src/team');
// A settings save returns only the changed item when asked, so the renderer merges it into its
// local state instead of replacing the whole snapshot and repainting everything.

async function fixture(){
  const team=new Team({models:{list:async()=>[]}});
  team.state={version:1,
    bots:[{id:'a1',name:'Chief',role:'Administrator',sessions:{},chat:[]},{id:'b1',name:'后端开发助手',role:'Worker',sessions:{},chat:[]}],
    rooms:[{id:'r1',name:'协作组',members:['a1','b1'],adminId:'a1',log:[],workEpoch:0,dispatchMode:'manual',replyMode:'admin'}],
    jobs:[],completions:[],questions:[]};
  team.save=async(rollback,mutate)=>{if(typeof mutate==='function')mutate();};
  team.commitEdit=async()=>{};team.execute=async()=>{};team.userSpoke=()=>{};
  team.vault={redact:text=>text,clean:value=>value,cleanState:value=>value};team.handoffs={activity:()=>({})};
  team.mentions=await import(pathToFileURL(path.join(root,'src/upstream/mentions.mjs')).href);
  return team;
}

test('a compact room patch returns only that room, with the change applied',async()=>{
  const team=await fixture();
  const result=await team.patchSettings('room',{id:'r1',patch:{replyMode:'everyone'},compact:true});
  assert.ok(result.room,'only the room comes back');
  assert.equal(result.room.replyMode,'everyone');
  assert.equal(result.bots,undefined,'no full snapshot');
  assert.equal(result.jobs,undefined,'no full snapshot');
  assert.equal(team.room('r1').replyMode,'everyone','the saved room changed too');
});

test('a compact bot patch returns only that bot',async()=>{
  const team=await fixture();
  const result=await team.patchSettings('bot',{id:'b1',patch:{roleLabel:'后端开发'},compact:true});
  assert.ok(result.bot);
  assert.equal(result.bot.roleLabel,'后端开发');
  assert.equal(result.rooms,undefined);
  assert.equal(team.bot('b1').roleLabel,'后端开发');
});

test('without compact the full snapshot still comes back',async()=>{
  const team=await fixture();
  const result=await team.patchSettings('room',{id:'r1',patch:{replyMode:'everyone'}});
  assert.ok(Array.isArray(result.rooms),'the snapshot carries every room');
  assert.ok(Array.isArray(result.bots));
});

test('the settings panel asks for the compact result and keeps its sidebar key cheap',()=>{
  const app=fs.readFileSync(path.join(root,'renderer/app.mjs'),'utf8');
  assert(app.includes("call('team.room.patch',{id,patch,compact:true})"),'room patches are compact');
  assert(app.includes("call('team.bot.patch',{id,patch,compact:true})"),'bot patches are compact');
  assert(app.includes('previewKey(j.result)'),'the sidebar key no longer serialises whole job results');
});
