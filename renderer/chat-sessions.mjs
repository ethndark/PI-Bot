import {el,icon} from './dom.mjs';
import {formatTokens} from './header-actions.mjs';

// 每个 Bot 的私聊都可以有多个会话。这个入口列出会话、开新会话、切换、删除；
// 会话本身由插件后端管理（team.chat.*），界面只负责展示与触发，不做任何自动行为。
export function createChatSessions({app,call,getState,getSelection,notice,onChanged,onLayout,log=()=>{}}){
  const button=el('button','','bt-round pi-chat-sessions');
  button.type='button';button.setAttribute('aria-haspopup','dialog');button.setAttribute('aria-expanded','false');button.setAttribute('aria-label','会话列表');button.title='会话列表';
  const label=el('span','会话','pi-chat-sessions-text');
  button.append(icon('ChatsIcon'),label);
  let panel=null,open=false,view=null,loading=false,disposed=false,ticket=0,shownBotId=null,shownCount=0,boxKey='';

  // 只有 Bot 私聊有会话列表；群聊与群内私聊没有。
  const target=()=>{const selection=getSelection();if(!selection||selection.kind!=='bot'||selection.roomId)return null;return (getState().bots||[]).find(b=>b.id===selection.id)||null;};
  const chatCount=item=>1+Object.keys(item.privateChats||{}).length;

  function position(){
    if(!panel)return;
    const rect=button.getBoundingClientRect(),width=Math.min(340,innerWidth-16);
    Object.assign(panel.style,{position:'fixed',width:width+'px',left:Math.max(8,Math.min(rect.right-width,innerWidth-width-8))+'px',top:(rect.bottom+6)+'px',maxHeight:Math.max(160,innerHeight-rect.bottom-24)+'px'});
  }
  function close(){open=false;panel?.remove();panel=null;button.setAttribute('aria-expanded','false');}

  async function load(){
    const item=target();if(!item)return;
    const mine=++ticket;loading=true;draw();
    try{const result=await call('team.chat.list',{botId:item.id});if(disposed||mine!==ticket)return;view=result;}
    catch(error){if(disposed||mine!==ticket)return;view=null;notice('读取会话列表失败：'+(error.message||String(error)));}
    if(disposed||mine!==ticket)return;
    loading=false;draw();
  }
  // call 失败时已经把原因显示在提示条里，这里只需要把成功后的状态刷新回来。
  async function run(channel,payload,message){
    try{await call(channel,payload);await onChanged();await load();if(message)notice(message);return true;}
    catch(error){log('操作失败：'+channel+' → '+(error?.message||String(error)),true);return false;}
  }
  const timeText=value=>{const at=Date.parse(value||'');return Number.isFinite(at)?new Date(at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'';};
  function metaText(chat){
    const parts=[chat.turns+' 轮',chat.lines+' 条记录',chat.usage?'上下文 '+formatTokens(chat.usage.tokens):'尚无上下文读数'];
    if(!chat.sessionId)parts.push('尚无原生会话');
    const time=timeText(chat.updatedAt);if(time)parts.push(time);
    else{const created=timeText(chat.createdAt);if(created)parts.push('建于 '+created);}
    return parts.join(' · ');
  }
  function switchTo(chat){
    log('切换会话：'+(view?.botId||'')+' / '+(chat.id||''),true);
    run('team.chat.open',{botId:view.botId,chatId:chat.id},'已切换到「'+(chat.title||'新会话')+'」。');
  }
  function row(chat,active,only){
    const item=el('div','','pi-chat-sessions-row'+(active?' is-active':''));
    const open_=el('button','','pi-chat-sessions-open');open_.type='button';
    open_.append(el('span',chat.title||'新会话','pi-chat-sessions-title'),el('span',active?'当前会话 · '+metaText(chat):metaText(chat),'pi-chat-sessions-meta'));
    if(active){open_.disabled=true;open_.setAttribute('aria-current','true');}
    else open_.onclick=()=>switchTo(chat);
    // 切换要看得见：单独给一个按钮，当前会话标成“当前”并且不可点。
    const switchBtn=el('button',active?'当前':'切换','bt-soft bt-soft-sm pi-chat-sessions-switch');switchBtn.type='button';
    if(active){switchBtn.disabled=true;switchBtn.title='已经是当前会话';}
    else switchBtn.onclick=()=>switchTo(chat);
    const remove=el('button','删除','bt-soft bt-soft-sm pi-chat-sessions-remove');remove.type='button';
    if(only){remove.disabled=true;remove.title='至少保留一个会话：先开新会话，再删除这个。';}
    else remove.onclick=()=>{
      // 点一次就删：原生会话存在时 PI 会弹它自己的确认框，没有原生会话时删的是本地记录。
      log('删除会话：'+(view?.botId||'')+' / '+(chat.id||''),true);
      remove.disabled=true;remove.textContent='删除中…';
      run('team.chat.delete',{botId:view.botId,chatId:chat.id},'已删除会话「'+(chat.title||'新会话')+'」。').then(ok=>{if(!ok){remove.disabled=false;remove.textContent='删除';}});
    };
    item.append(open_,switchBtn,remove);
    return item;
  }
  function draw(){
    panel?.remove();panel=null;
    if(!open)return;
    const item=target();
    if(!item){close();return;}
    panel=el('div','','bt-menu pi-context-panel pi-chat-sessions-panel');panel.setAttribute('role','dialog');panel.setAttribute('aria-label','会话列表');
    const head=el('div','','pi-chat-sessions-head');
    head.append(el('h4','会话列表 · '+item.name));
    const create=el('button','开新会话','bt-soft bt-soft-sm');create.type='button';
    create.onclick=()=>{create.disabled=true;run('team.chat.create',{botId:item.id},'已开新会话。');};
    head.append(create);panel.append(head);
    if(loading&&!view)panel.append(el('p','正在读取会话…','pi-context-note'));
    else if(!view?.chats?.length)panel.append(el('p','还没有会话。','pi-context-note'));
    else{
      const list=el('div','','pi-chat-sessions-list');
      const only=view.chats.length===1;
      for(const chat of view.chats)list.append(row(chat,chat.id===view.activeChatId,only));
      panel.append(list);
      panel.append(el('p','删除会连同聊天记录与原生会话一起移除；原生会话存在时 PI 会再确认一次。','pi-context-note'));
    }
    app.append(panel);position();
  }
  function sync(){
    if(disposed)return;
    const item=target();
    button.hidden=!item;
    // 入口出现、消失或变宽都要让窗口拖拽区重算，否则按钮会被拖拽层盖住点不到，
    // 隐藏后还会留下一个看不见却能点的空洞。
    const next=item?item.id+':'+chatCount(item):'';
    if(next!==boxKey){boxKey=next;onLayout?.();}
    if(!item){if(open)close();return;}
    const count=chatCount(item);
    label.textContent='会话 '+count;button.title='会话列表 · 共 '+count+' 个';
    // 面板开着时只刷新内容，不要直接收起：收起会让用户以为操作没生效。
    if(open){if(shownBotId!==item.id){close();return;}if(shownCount!==count){shownCount=count;void load();}}
  }
  button.onclick=()=>{
    log('会话按钮点击',true);
    const item=target();if(!item)return;
    open=!open;button.setAttribute('aria-expanded',String(open));
    if(!open){close();return;}
    shownBotId=item.id;shownCount=chatCount(item);
    draw();void load();
  };
  const outside=event=>{if(open&&!event.composedPath().includes(panel)&&!event.composedPath().includes(button))close();};
  const escape=event=>{if(open&&event.key==='Escape'){event.preventDefault();event.stopPropagation();close();button.focus({preventScroll:true});}};
  const scrolled=()=>{if(open)position();};
  document.addEventListener('pointerdown',outside,true);
  document.addEventListener('keydown',escape,true);
  app.addEventListener('scroll',scrolled,true);
  window.addEventListener('resize',scrolled);
  return {
    button,
    sync,
    close,
    dispose(){disposed=true;ticket++;close();document.removeEventListener('pointerdown',outside,true);document.removeEventListener('keydown',escape,true);app.removeEventListener('scroll',scrolled,true);window.removeEventListener('resize',scrolled);}
  };
}
