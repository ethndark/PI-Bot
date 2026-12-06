'use strict';
const {randomUUID}=require('node:crypto');
async function createBotFrom(team,creator,input){
  if(input.private!==undefined)throw Error('只有用户可以在 Bot 设置中修改私密状态。');
  const brief=String(input.brief||'').trim();if(brief.length>8000)throw Error('首次背景最多 8000 字符。');
  const models=await team.models();
  const modelKey=input.modelKey||models.find(m=>m.key===creator.modelKey)?.key||models.find(m=>m.isDefault)?.key||models[0]?.key||'';
  const id=randomUUID();try{await team.upsertBot({...input,id:undefined,role:'Worker',modelKey},id);}catch(error){await team.rosterChange(async()=>{team.state.bots=team.state.bots.filter(b=>b.id!==id);await team.save().catch(()=>{});});throw error;}
  // A new Bot must not start working on its own: saveBot already wrote the greeting card,
  // so the brief only stays as background for the first real task the user sends.
  await team.rosterChange(async()=>{const bot=team.bot(id);bot.createdBy=creator.id;if(brief)bot.background=brief;await team.save();});
  return team.bot(id);
}
async function deliverKickoffs(team){
  // A pending kickoff used to start a model conversation with a Bot nobody had talked to.
  // Keep its text as background instead, so nothing is lost and no Bot talks on its own.
  return team.rosterChange(async()=>{if(team.stopped)return;let changed=false;
    for(const bot of team.state.bots){if(!bot.kickoff)continue;const text=String(bot.kickoff.text||'').trim();if(text&&!bot.background)bot.background=text;delete bot.kickoff;changed=true;}
    if(changed)await team.save();
  });
}
async function createGroupFrom(team,creator,input){
  const adminId=input.adminId===null?null:input.adminId||creator.id;
  const members=[...new Set([creator.id,...(input.members||[]),...(adminId?[adminId]:[])])];
  const id=randomUUID();try{await team.upsertRoom({...input,id:undefined,members,adminId},id);}catch(error){await team.rosterChange(async()=>{team.state.rooms=team.state.rooms.filter(r=>r.id!==id);await team.save().catch(()=>{});});throw error;}await team.rosterChange(async()=>{team.room(id).createdBy=creator.id;await team.save();});return team.room(id);
}
function archiveChat(team,kind,item){
  const {linesOf}=require('./history');
  const archive={kind,id:item.id,name:item.name,deletedAt:new Date().toISOString(),item:structuredClone(item),lines:structuredClone(linesOf(team,kind,item.id)),questions:structuredClone((team.state.questions||[]).filter(q=>kind==='room'?q.roomId===item.id:!q.roomId&&q.botId===item.id))};
  if(kind==='bot')archive.views=structuredClone((team.state.views||[]).filter(view=>view.botId===item.id));
  (team.state.archives??=[]).push(archive);return archive;
}
module.exports={createBotFrom,createGroupFrom,archiveChat,deliverKickoffs};
