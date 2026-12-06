'use strict';
// A member's finished report is the group's reusable result. Chat context is capped, so the
// report itself must stay reachable in full: the turn prompt carries a numbered index, and a
// member pulls the one it needs instead of re-reading the code another member already checked.
const REPORT_INDEX_MAX=12,PREVIEW=160,FULL_MAX=20000;
function isReport(line){return Boolean(line&&line.jobId&&!line.coordinator&&!line.progress&&typeof line.text==='string'&&line.text.trim());}
function reportsOf(room){return (room?.log||[]).filter(isReport);}
function numbered(room){return reportsOf(room).map((line,i)=>({index:i+1,line}));}
function when(line){return String(line.at||'').slice(0,16).replace('T',' ');}
function indexText(room){
  const all=numbered(room);if(!all.length)return '';
  return all.slice(-REPORT_INDEX_MAX).map(({index,line})=>{
    const text=line.text,preview=text.slice(0,PREVIEW).replace(/\s+/g,' ');
    return '['+index+'] '+(line.who||'成员')+' · '+when(line)+' · 完整报告 '+text.length+' 字 · 预览：'+preview+(text.length>PREVIEW?'…':'');
  }).join('\n');
}
function readReport(room,index){
  const found=numbered(room).find(item=>item.index===index);
  if(!found)throw new Error('没有编号 '+index+' 的成员成果；请查看提示里的「本群成员成果索引」。');
  const text=found.line.text;
  return {index,who:found.line.who||'成员',at:found.line.at||'',length:text.length,truncated:text.length>FULL_MAX,text:text.slice(0,FULL_MAX)};
}
module.exports={isReport,reportsOf,indexText,readReport,REPORT_INDEX_MAX,PREVIEW,FULL_MAX};
