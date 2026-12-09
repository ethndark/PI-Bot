import {el,icon} from './dom.mjs';

// A context readout belongs next to the conversation, not behind settings: it is the one
// number that grows with every turn, and compressing or rotating a session is the only
// thing a user has to do about it by hand.
export function formatTokens(value){
  if(!Number.isFinite(value)||value<0)return '—';
  if(value<1000)return String(Math.round(value));
  if(value<1e6)return (value/1000).toFixed(value<10000?1:0).replace(/\.0$/,'')+'k';
  return (value/1e6).toFixed(1).replace(/\.0$/,'')+'M';
}

export function createHeaderActions({app,host,call,invoke,getState,getSelection,notice,menu,actions,onLayout,extra=[],log=()=>{}}){
  let view=null,signature='',ticket=0,panel=null,open=false,disposed=false,lastFetch=0,retryTimer=0,layoutFrame=0,boxKey='';
  // The renderer answers host calls from one queue at 8 calls/s, and the host gives each call
  // 2s. A readout that refetched on every state change would lengthen that queue for everyone.
  const MIN_INTERVAL=2000;
  function requestLayout(){
    if(!onLayout)return;
    const box=host.getBoundingClientRect(),key=Math.round(box.left)+','+Math.round(box.width);
    if(key===boxKey)return;
    boxKey=key;
    if(layoutFrame)return;
    layoutFrame=requestAnimationFrame(()=>{layoutFrame=0;onLayout();});
  }
  const pill=el('button','','bt-round pi-context-pill');
  pill.type='button';pill.setAttribute('aria-haspopup','dialog');pill.setAttribute('aria-expanded','false');pill.setAttribute('aria-label','会话上下文');
  const pillLabel=el('span','上下文','pi-context-pill-text');
  pill.append(icon('GaugeIcon'),pillLabel);
  const more=el('button','','bt-round pi-header-more');
  more.type='button';more.title='更多';more.setAttribute('aria-label','更多操作');more.setAttribute('aria-haspopup','menu');more.setAttribute('aria-expanded','false');
  more.append(icon('MoreDotsIcon'));
  host.replaceChildren(...extra,pill,more);
  requestLayout();

  const note=text=>el('p',text,'pi-context-note');
  function paint(){
    const sessions=view?.sessions||[];
    const primary=sessions.reduce((best,session)=>session.usage&&(!best||session.usage.tokens>best.usage.tokens)?session:best,null);
    pillLabel.textContent=primary?formatTokens(primary.usage.tokens):'上下文';
    pill.title=primary?'会话上下文 · 最近一次请求 '+formatTokens(primary.usage.tokens)+' tokens':'会话上下文 · 压缩或轮换';
    if(open)drawPanel();
    requestLayout();
  }
  function position(){
    if(!panel)return;
    const rect=pill.getBoundingClientRect(),width=Math.min(320,innerWidth-16);
    Object.assign(panel.style,{position:'fixed',width:width+'px',left:Math.max(8,Math.min(rect.right-width,innerWidth-width-8))+'px',top:(rect.bottom+6)+'px',maxHeight:Math.max(120,innerHeight-rect.bottom-24)+'px'});
  }
  function closePanel(){
    open=false;panel?.remove();panel=null;pill.setAttribute('aria-expanded','false');
  }
  function actButton(label,confirm,run){
    const button=el('button',label,'bt-soft bt-soft-sm');button.type='button';
    button.onclick=async()=>{
      if(confirm&&button.dataset.confirm!=='yes'){button.dataset.confirm='yes';button.textContent='再点一次确认轮换';return;}
      button.disabled=true;button.textContent=label+'…';
      try{await run();}
      catch(error){notice(error.message||String(error));button.disabled=false;button.textContent=label;}
    };
    return button;
  }
  async function act(selection,session,action){
    const result=await call('team.session.act',{kind:selection.kind,id:selection.id,key:session.key,botId:session.botId,action});
    notice(result.results?.[0]?.message||'已处理。');
    await sync(true);
  }
  function sessionCard(selection,session){
    const card=el('section','','pi-context-session');
    card.append(el('h4',session.botName+' · '+session.name));
    const usage=session.usage;
    if(usage){
      card.append(el('div',formatTokens(usage.tokens)+' tokens','pi-context-readout'));
      const parts=[['输入',usage.inputTokens],['缓存读',usage.cacheReadTokens],['缓存写',usage.cacheWriteTokens],['输出',usage.outputTokens]].filter(([,value])=>Number.isFinite(value)).map(([name,value])=>name+' '+formatTokens(value));
      card.append(note('最近一次请求'+(parts.length?' · '+parts.join(' · '):'')));
    }else card.append(note('还没有用量读数，发一条消息后显示。'));
    card.append(note('已用 '+session.turns+' 轮 · 归档 '+session.archived+' 个旧会话'));
    if(session.handoff)card.append(note('待交接：'+session.handoff));
    const row=el('div','','pi-context-actions');
    row.append(actButton('压缩会话',false,()=>act(selection,session,'compact')),actButton('轮换会话（带交接单）',true,()=>act(selection,session,'rotate')));
    card.append(row);
    return card;
  }
  function drawPanel(){
    panel?.remove();panel=null;
    if(!open)return;
    panel=el('div','','bt-menu pi-context-panel');panel.setAttribute('role','dialog');panel.setAttribute('aria-label','会话上下文');
    const selection=getSelection();
    if(!selection)panel.append(note('请先打开一个会话。'));
    else if(!view)panel.append(note('正在读取会话…'));
    else if(!view.sessions.length)panel.append(note('这个会话还没有上下文。发一条消息后，这里会显示读数。'));
    else{
      for(const session of view.sessions)panel.append(sessionCard(selection,session));
      const all=el('button','查看全部会话','bt-soft bt-soft-sm pi-context-all');all.type='button';
      all.onclick=()=>{closePanel();actions.sessions(selection);};
      panel.append(all);
    }
    app.append(panel);position();
  }
  function signatureOf(){
    const selection=getSelection();if(!selection)return '';
    const jobs=getState().jobs||[],last=jobs.at(-1);
    return [selection.kind,selection.id,jobs.length,last?.id||'',last?.status||'',last?.endedAt||'',last?.usage?.operations?.length||0].join('|');
  }
  async function sync(force=false){
    if(disposed)return;
    const selection=getSelection(),next=signatureOf();
    if(!selection){view=null;signature='';paint();return;}
    if(!force&&next===signature)return;
    const wait=MIN_INTERVAL-(Date.now()-lastFetch);
    if(!force&&wait>0){clearTimeout(retryTimer);retryTimer=setTimeout(()=>{retryTimer=0;void sync();},wait);return;}
    signature=next;lastFetch=Date.now();
    const mine=++ticket;
    try{const result=await invoke('team.session.status',{kind:selection.kind,id:selection.id});if(disposed||mine!==ticket)return;view=result;}
    catch{if(disposed||mine!==ticket)return;view=null;}
    paint();
  }
  pill.onclick=()=>{log('上下文按钮点击',true);open=!open;pill.setAttribute('aria-expanded',String(open));if(!open){closePanel();return;}drawPanel();void sync(true);};
  more.onclick=()=>{
    log('更多按钮点击',true);
    const rect=more.getBoundingClientRect(),selection=getSelection();
    more.setAttribute('aria-expanded','true');
    const group=[
      {icon:'MemoryIcon',label:'长期记忆',action:()=>actions.memory(selection)},
      {icon:'SkillIcon',label:'技能与能力',action:()=>actions.skills(selection)},
      {icon:'TranscriptIcon',label:'会话与上下文',action:()=>actions.sessions(selection)},
      {icon:'RefreshIcon',label:'任务恢复中心',action:()=>actions.recovery()},
      {icon:'GaugeIcon',label:'用量',action:()=>actions.usage()},
      {icon:'CopyIcon',label:'复制会话',action:()=>actions.copy()}
    ];
    menu.open({x:rect.right,y:rect.bottom+6,label:'更多操作',source:more,keyboard:true,groups:[group]});
    more.setAttribute('aria-expanded','false');
  };
  const outside=event=>{if(open&&!event.composedPath().includes(panel)&&!event.composedPath().includes(pill))closePanel();};
  const escape=event=>{if(open&&event.key==='Escape'){event.preventDefault();event.stopPropagation();closePanel();pill.focus({preventScroll:true});}};
  const scrolled=()=>{if(open)position();};
  document.addEventListener('pointerdown',outside,true);
  document.addEventListener('keydown',escape,true);
  app.addEventListener('scroll',scrolled,true);
  window.addEventListener('resize',scrolled);
  return {
    sync,
    close:closePanel,
    dispose(){disposed=true;clearTimeout(retryTimer);cancelAnimationFrame(layoutFrame);closePanel();document.removeEventListener('pointerdown',outside,true);document.removeEventListener('keydown',escape,true);app.removeEventListener('scroll',scrolled,true);window.removeEventListener('resize',scrolled);host.replaceChildren();}
  };
}
