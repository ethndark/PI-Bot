// Cover the host titlebar with our own surface, retaining its real window
// controls above the plugin layer. No host program files or button handlers change.
export function attachWindowChrome(root,{log=()=>{}}={}) {
  root.dataset.piBotSurface='inactive';
  const style=document.createElement('style');style.dataset.piBotWindowChrome='';document.head.append(style);
  const app=root.shadowRoot.querySelector('.pi-bot-app');
  // 头部里的按钮会随时出现或消失（例如私聊的会话入口）。拖拽区必须跟着重算：
  // 否则新出现的按钮会被拖拽层盖住点不到，隐藏后的按钮会留下一个看不见却能点的空洞。
  const header=app.querySelector('.conversation-header');
  const headerMutations=new MutationObserver(schedule);
  headerMutations.observe(header,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden','class','style','aria-expanded']});
  const actionsResize=new ResizeObserver(schedule);
  actionsResize.observe(app.querySelector('.pi-header-actions'));
  // 诊断：顶栏区域的按下事件落在谁身上。落在拖拽层上，就说明按钮被盖住了。
  const pressed=event=>{
    const node=event.composedPath().find(part=>part instanceof Element);
    if(!node)return;
    const box=header.getBoundingClientRect();
    if(event.clientY<box.top-4||event.clientY>box.bottom+4)return;
    const segment=node.closest('[data-pi-bot-window-drag-segment]');
    const button=node.closest('button');
    const actions=node.closest('.pi-header-actions');
    log('顶栏按下 → '+(segment?'拖拽层':actions?'顶栏按钮 '+(button?.className||'非按钮'):(button?.className||node.tagName)),true);
  };
  document.addEventListener('pointerdown',pressed,true);
  // Electron's draggable region lives outside the clipped Shadow DOM surface.
  // 宿主窗口的标题栏拖拽带铺在 light DOM 里，我们的界面却在影子 DOM 里：
  // 影子 DOM 上的 no-drag 标记对原生命中不生效，顶栏按钮会被拖拽带吃掉。
  // 按宿主的做法，在 light DOM 铺 no-drag 覆盖层，宿主会把它从拖拽区里扣掉。
  const covers=[['actions','.pi-header-actions'],['title','#title']].map(([name,selector])=>{const node=document.createElement('div');node.dataset.piBotWindowNoDrag='';node.setAttribute('aria-hidden','true');node.style.cssText='position:fixed;display:none;pointer-events:none;background:transparent;-webkit-app-region:no-drag;app-region:no-drag;';root.parentElement.append(node);return {name,selector,node};});
  const syncCovers=()=>{for(const cover of covers){const target=app.querySelector(cover.selector);if(!target){cover.node.style.display='none';continue;}const box=target.getBoundingClientRect();if(box.width<=0||box.height<=0){cover.node.style.display='none';continue;}Object.assign(cover.node.style,{left:box.left+'px',top:box.top+'px',width:box.width+'px',height:box.height+'px',display:'block'});}};
  const drag=document.createElement('div');drag.dataset.piBotWindowDrag='';drag.setAttribute('aria-hidden','true');
  drag.style.cssText='position:fixed;display:none;pointer-events:none;user-select:none;';root.parentElement.append(drag);
  // 之前几次挂载可能留下旧的拖拽层：它们按旧布局留洞口，会盖住顶栏按钮，点击被系统层吃掉。
  const dropStale=()=>{let removed=0;for(const stale of document.querySelectorAll('[data-pi-bot-window-drag]'))if(stale!==drag){stale.remove();removed++;}return removed;};
  log('窗口层挂载：清掉残留拖拽层 '+dropStale()+' 个',true);
  // 诊断探针：不依赖点击，每 5 秒看一次按钮区中心点上最上层是谁，只在变化时记一条。
  let probeKey='',dragDisabled=false;
  const describe=node=>!node?'无':node.dataset?.piBotWindowDragSegment!==undefined?'拖拽段':node.dataset?.piBotWindowDrag?'拖拽层':(typeof node.className==='string'&&node.className)||node.tagName;
  const probe=()=>{
    if(stopped)return;
    const actions=app.querySelector('.pi-header-actions');if(!actions)return;
    const box=actions.getBoundingClientRect();if(box.width<=0||box.height<=0)return;
    const x=Math.round(box.left+box.width/2),y=Math.round(box.top+box.height/2);
    const stack=document.elementsFromPoint(x,y).slice(0,4).map(describe);
    const inside=root.shadowRoot.elementFromPoint(x,y);
    const layers=document.querySelectorAll('[data-pi-bot-window-drag]').length;
    const key=stack.join('>')+'|'+(inside?.className||inside?.tagName||'无')+'|'+layers;
    if(key===probeKey)return;probeKey=key;
    log('按钮区探针：外层 '+stack.join('>')+'；内层 '+(inside?.className||inside?.tagName||'无')+'；拖拽层 '+layers+' 个',true);
    // 兜底：按钮区被拖拽段盖住就整体停用拖拽，并清掉别的挂载留下的拖拽层。
    if(stack.includes('拖拽段')){dropStale();if(!dragDisabled){dragDisabled=true;log('探针发现按钮区被拖拽段覆盖：已停用拖拽',true);}drag.style.display='none';}
  };
  const probeTimer=setInterval(probe,5000);
  let stopped=false,frame=0,controls,segmentsKey='';
  const resize=new ResizeObserver(schedule);
  resize.observe(root);
  function update(){
    frame=0;if(stopped)return;
    dropStale();
    const next=document.querySelector('.app-shell > .window-controls');
    if(next!==controls){resize.disconnect();resize.observe(root);resize.observe(app.querySelector('.conversation-header'));controls=next;if(controls)resize.observe(controls);}
    const rect=controls?.getBoundingClientRect();
    const rootRect=root.getBoundingClientRect(),width=rect?.width>0?Math.max(0,Math.ceil(rootRect.right-rect.left)):0;
    const conversation=app.querySelector('.conversation').getBoundingClientRect(),start=Math.max(rootRect.left,conversation.left);
    // 顶栏按钮区整体排除在拖拽区之外：洞口算错或过期时，按钮也不会被拖拽层盖住。
    const actionsBox=app.querySelector('.pi-header-actions')?.getBoundingClientRect();
    const end=Math.min(rootRect.right,rect?.left||rootRect.right,actionsBox&&actionsBox.width>0?actionsBox.left-6:Infinity);
    const header=app.querySelector('.conversation-header'),headerRect=header.getBoundingClientRect(),height=headerRect.height||60,dragWidth=Math.max(0,end-start);
    Object.assign(drag.style,{left:start+'px',top:rootRect.top+'px',width:dragWidth+'px',height:height+'px',display:root.dataset.piBotSurface==='active'&&end>start?'block':'none'});
    // Electron consumes native rectangular drag regions. Build separate real
    // rectangles beside controls rather than relying on CSS clipping holes.
    const holes=[];
    for(const node of header.querySelectorAll('button,a,input')){
      const box=node.getBoundingClientRect();if(box.width<=0||box.height<=0)continue;
      const l=Math.max(0,box.left-start-2),r=Math.min(dragWidth,box.right-start+2),t=Math.max(0,box.top-rootRect.top-2),b=Math.min(height,box.bottom-rootRect.top+2);
      if(r>l&&b>t)holes.push([l,r]);
    }
    holes.sort((a,b)=>a[0]-b[0]);const segments=[];let cursor=0;
    for(const [l,r] of holes){if(l>cursor)segments.push([cursor,l-cursor]);cursor=Math.max(cursor,r);}if(cursor<dragWidth)segments.push([cursor,dragWidth-cursor]);
    // 兜底：拖拽区一旦盖住顶栏按钮区，就整体停用拖拽——宁可不能拖窗口，也不能点不动按钮。
    const actionsLeft=actionsBox&&actionsBox.width>0?actionsBox.left:Infinity,actionsRight=actionsBox&&actionsBox.width>0?actionsBox.right:-Infinity;
    const overlaps=segments.some(([left,width])=>start+left<actionsRight&&start+left+width>actionsLeft);
    if(overlaps&&!dragDisabled){dragDisabled=true;log('拖拽区盖住按钮区：已停用拖拽',true);}
    else if(!overlaps&&dragDisabled){dragDisabled=false;log('拖拽区不再覆盖按钮区：已恢复',true);}
    drag.style.display=root.dataset.piBotSurface==='active'&&end>start&&!dragDisabled?'block':'none';
    syncCovers();
    const nextSegments=JSON.stringify(segments);
    if(segmentsKey!==nextSegments){segmentsKey=nextSegments;drag.replaceChildren(...segments.map(([left,width])=>{const node=document.createElement('div');node.dataset.piBotWindowDragSegment='';node.style.cssText=`position:absolute;top:0;bottom:0;left:${left}px;width:${width}px;pointer-events:auto;-webkit-app-region:drag;app-region:drag;`;return node;}));log('拖拽区重算：宽 '+Math.round(dragWidth)+'，段 '+segments.length+'，洞口 '+holes.length+'，按钮区左缘 '+Math.round(actionsBox?.left||0)+'，拖拽层 '+document.querySelectorAll('[data-pi-bot-window-drag]').length+' 个');}
    const headerInset=Math.max(0,Math.ceil(headerRect.right-(rect?.left||rootRect.right)))+'px';
    if(app.style.getPropertyValue('--pi-header-controls-inset')!==headerInset)app.style.setProperty('--pi-header-controls-inset',headerInset);
    if(app.style.getPropertyValue('--pi-window-controls-width')!==width+'px')app.style.setProperty('--pi-window-controls-width',width+'px');
    // The native app shell may isolate stacking contexts. Leave a real hole
    // in our surface so its window controls remain visible and clickable.
    // Use the control's viewport coordinate, not a percentage of a resizing
    // Bot surface. Relative notches jumped left for one frame on dock resize.
    const edge=Math.max(0,Math.floor((rect?.left||innerWidth)-rootRect.left))+'px',bottom=Math.max(0,Math.ceil((rect?.bottom||rootRect.top+52)-rootRect.top));
    const clip=width?`polygon(0 0,${edge} 0,${edge} ${bottom}px,100% ${bottom}px,100% 100%,0 100%)`:'none';
    if(root.style.clipPath!==clip)root.style.clipPath=clip;
    const palette=getComputedStyle(app),bg=palette.getPropertyValue('--bt-main').trim()||'#fcfcfc',ink=palette.getPropertyValue('--bt-ink').trim()||'#141414';
    // Only the exposed native dock and real controls inherit Bot colors.
    // No host theme preference is changed; closing Bot removes this CSS scope.
    const card=palette.getPropertyValue('--bt-card').trim()||bg,dark=app.hasAttribute('data-ds-dark-theme');
    const mix=n=>`color-mix(in srgb,${ink} ${n}%,${bg})`;
    const tokens={'--ds-bg-primary':bg,'--ds-bg-secondary':card,'--ds-bg-tertiary':mix(7),'--ds-bg-inset':mix(4),'--ds-bg-under':bg,'--ds-bg-dock':bg,'--ds-bg-dock-raised':bg,'--ds-bg-elevated':card,'--ds-bg-elevated-opaque':card,'--ds-bg-hover':mix(7),'--ds-bg-active':mix(12),'--ds-bg-chip':mix(6),'--ds-text-primary':ink,'--ds-text-secondary':mix(75),'--ds-text-muted':mix(60),'--ds-text-faint':mix(44),'--ds-border-default':mix(12),'--ds-border-subtle':mix(7),'--ds-border-strong':mix(20),'--ds-tile':mix(4),'--ds-tile-hover':mix(7),'--ds-tile-deep':mix(10),'--ds-raised':card,'--ds-accent':ink,'--ds-settings-field-bg':card,'--ds-field-inset-bg':mix(4),'--ds-placeholder-ink':mix(60)};
    // Host icons carry inline calc(size * font-scale) dimensions. Override those
    // boxes explicitly; retain Lucide paths and native maximize/restore updates.
    const scope='body:has([data-pi-bot-surface="active"]) .app-shell';
    const css=`${scope}{--ds-window-controls-width:138px}${scope} > .window-controls,${scope} .work-panel{${Object.entries(tokens).map(([key,value])=>key+':'+value).join(';')};color:${ink};color-scheme:${dark?'dark':'light'}}${scope} > .window-controls{background:${bg};width:138px;height:51px;padding:0;gap:0;align-items:stretch}${scope} > .window-controls > .window-control-btn{width:46px;min-width:46px;flex:1 1 46px;height:51px;padding:0;border:0;border-radius:0;box-shadow:none;color:${mix(78)};background:transparent}${scope} > .window-controls > .window-control-btn:hover{background:${mix(8)}}${scope} > .window-controls > .window-control-close:hover{background:#e81123;color:#fff}${scope} > .window-controls .window-control-btn svg{width:16px!important;height:16px!important;min-width:16px;flex-shrink:0;stroke-width:1.5}${scope} > .window-controls .window-control-btn:nth-child(2) svg{width:12px!important;height:12px!important;min-width:12px;stroke-width:1.5}`;

    if(style.textContent!==css)style.textContent=css;
  }
  function schedule(){if(!stopped&&!frame)frame=requestAnimationFrame(update);}
  const observer=new MutationObserver(schedule);
  observer.observe(document.body,{childList:true,subtree:true});
  const appearance=new MutationObserver(schedule);
  appearance.observe(app,{attributes:true,attributeFilter:['style','data-ds-dark-theme','data-frame-layout','data-sidebar-collapsed','data-sidebar-drawer','data-details-docked']});
  window.addEventListener('resize',schedule);update();
  return {
    update,
    setActive(value){root.dataset.piBotSurface=value?'active':'inactive';schedule();},
    close(){stopped=true;clearInterval(probeTimer);cancelAnimationFrame(frame);observer.disconnect();appearance.disconnect();headerMutations.disconnect();actionsResize.disconnect();document.removeEventListener('pointerdown',pressed,true);resize.disconnect();window.removeEventListener('resize',schedule);style.remove();for(const node of document.querySelectorAll('[data-pi-bot-window-drag],[data-pi-bot-window-no-drag]'))node.remove();delete root.dataset.piBotSurface;},
  };
}
