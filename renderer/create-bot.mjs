import {el,icon} from './dom.mjs';
import {avatarEditor,mark} from './avatar-editor.mjs';
import {lookOf,MAIN_LOOK} from './upstream/characters.mjs';
import {nameProblem} from './upstream/mentions.mjs';
import {normalizeContract,contractProblems,suggestPermission} from './bot-contract.mjs';

// The upstream CreateBot is a conversation pane, separate from Bot settings. A Bot is only
// created with a complete contract: boundaries and delivery requirements are part of creation,
// not something to be filled in later.
export function createBotPage({host,getBots,models,create,onCreated,onOpen,onBack,notice,onLibrary}){
  const pane=el('section','','bt-create pi-create-bot');pane.hidden=true;
  pane.setAttribute('role','dialog');pane.setAttribute('aria-label','创建 Bot');
  const head=el('div','','bt-create-head'),back=el('button','','bt-icon-btn'),closeButton=el('button','','bt-icon-btn');
  for(const [button,label,ico] of [[back,'返回新建聊天','ChevronLeftIcon'],[closeButton,'关闭创建 Bot','CloseIcon']]){button.type='button';button.setAttribute('aria-label',label);button.append(icon(ico));}
  head.append(back,el('span','创建 Bot','bt-create-title'),closeButton);
  const body=el('div','','bt-create-body'),card=el('form','','bt-create-card');
  const preview=el('div','','bt-create-preview'),picture=el('span','','bt-create-pop'),title=el('span','','bt-create-name');preview.append(picture,title);
  const looks=el('div','','bt-create-looks');
  const field=(label,control,note)=>{const wrap=el('label','','bt-field');wrap.append(el('span',label,'bt-field-label'),control);if(note)wrap.append(el('span',note,'bt-note'));return wrap;};
  const input=(label,placeholder,max=400)=>{const node=el('input','','bt-input');node.maxLength=max;node.placeholder=placeholder;node.setAttribute('aria-label',label);return node;};
  const area=(label,placeholder,max=2000)=>{const node=el('textarea','','bt-input');node.maxLength=max;node.rows=3;node.placeholder=placeholder;node.setAttribute('aria-label',label);return node;};
  const name=input('新 Bot 名称','',200),model=el('select','','bt-input');model.setAttribute('aria-label','新 Bot 模型');
  const instructions=area('职责指引','这个 Bot 在团队里负责什么、怎么工作',16000);
  const workDir=input('工作目录','例如 D:\\git\\项目');workDir.setAttribute('list','work-directories');
  const read=input('可读范围','例如 src/**、docs/**；全部可读就写「整个工作目录」');
  const write=input('可写范围','留空表示不修改用户仓库');
  const deny=input('禁止项','路径或行为禁令，用顿号分隔');
  const deliverable=input('交付物','它要交什么形态的东西',2000);
  const acceptance=area('验收标准','做到什么算完成');
  const permission=el('select','','bt-input');permission.setAttribute('aria-label','执行权限');
  for(const [value,label] of [['contract','只读 · 禁止修改文件'],['agent','可写 · 可以修改文件']]){const option=el('option',label);option.value=value;permission.append(option);}
  permission.value='contract';let permissionTouched=false;
  const error=el('div','','bt-error');error.setAttribute('role','alert');error.hidden=true;
  const footer=el('div','','bt-create-foot'),cancel=el('button','后退','bt-soft'),submit=el('button','创建','bt-send bt-create-go');cancel.type='button';submit.type='submit';footer.append(cancel,submit);
  const fields=[name,model,instructions,workDir,read,write,deny,deliverable,acceptance,permission];
  card.append(preview,el('div','形象','bt-create-step'),looks,field('名字',name),field('模型',model,'Bot 会使用这个模型，以后可以在详情里修改。'),
    el('div','职责与边界','bt-create-step'),
    field('职责指引',instructions,'它在团队中负责什么，会作为系统提示的一部分。'),
    field('工作目录',workDir,'契约的边界都相对这个目录；留空无法通过校验。'),
    field('可读范围',read,'至少一项；用顿号分隔。'),
    field('可写范围',write,'必须是可读范围的子集；留空表示不修改用户仓库。'),
    field('禁止项',deny,'路径型禁止项不能与可写范围相交。'),
    field('交付物',deliverable),
    field('验收标准',acceptance),
    field('执行权限',permission,'只读不能给可写范围；可写必须给出可写范围。默认跟随可写范围，可手动改。'),
    error,footer);
  body.append(card);pane.append(head,body);host.append(pane);
  let draft,editor,revision=0,busy=false;
  function fallback(){let next='新 Bot',n=2;while(getBots().some(bot=>bot.name.toLowerCase()===next.toLowerCase()))next='新 Bot '+n++;return next;}
  function contract(){return normalizeContract({read:read.value,write:write.value,deny:deny.value,deliverable:deliverable.value,acceptance:acceptance.value});}
  function paint(){
    const finalName=name.value.trim()||name.placeholder;title.textContent=finalName;
    picture.replaceChildren(mark(lookOf(draft),88,true,{id:'new-bot',gaze:true,pokeable:true}));
    const next=contract();
    if(!permissionTouched)permission.value=suggestPermission(next);
    const problem=nameProblem(finalName)||(getBots().some(bot=>bot.name.toLowerCase()===finalName.toLowerCase())?'这个名字已被使用，请换一个。':'')
      ||(instructions.value.trim()?'':'请写职责指引：这个 Bot 负责什么。')
      ||contractProblems(next,{workDir:workDir.value,permission:permission.value})[0]||'';
    error.textContent=problem;error.hidden=!problem;submit.disabled=busy||Boolean(problem);
  }
  function close(){revision++;pane.hidden=true;editor?.dispose();editor=null;looks.replaceChildren();}
  function backToChat(){if(busy)return;close();onBack();}
  function show(start=''){
    if(busy)return;
    notice('');onOpen();close();const token=revision;
    draft={role:'Worker',instructions:'',modelKey:'',avatar:{shape:MAIN_LOOK.shape},color:MAIN_LOOK.color};
    name.value=start;name.placeholder=fallback();model.replaceChildren();const option=el('option','使用 PI 默认模型');option.value='';model.append(option);model.disabled=false;
    for(const node of [instructions,workDir,read,write,deny,deliverable,acceptance])node.value='';
    permission.value='contract';permissionTouched=false;
    editor=avatarEditor({bot:draft,anchor:looks,onLibrary,onClose:()=>{},onError:message=>notice(message),onSave:patch=>{Object.assign(draft,patch);paint();}});
    editor.node.setAttribute('role','group');editor.node.setAttribute('aria-label','新 Bot 形象');looks.append(editor.node);
    pane.hidden=false;paint();body.scrollTop=0;name.focus();
    models().then(catalog=>{
      if(pane.hidden||token!==revision)return;
      for(const item of catalog){const option=el('option',(item.alias||item.label||String(item.key).split('/').pop())+(item.providerName?' · '+item.providerName:''));option.value=item.key;option.title=item.key;model.append(option);}
    }).catch(()=>{if(!pane.hidden&&token===revision)notice('模型列表读取失败，仍可使用 PI 默认模型创建 Bot。');});
  }
  for(const node of fields)node.addEventListener('input',paint),node.addEventListener('change',paint);
  permission.addEventListener('change',()=>{permissionTouched=true;paint();});
  back.onclick=cancel.onclick=backToChat;closeButton.onclick=()=>{if(!busy)close();};
  card.onsubmit=async event=>{
    event.preventDefault();if(busy)return;paint();if(submit.disabled)return;
    busy=true;submit.disabled=true;submit.textContent='创建中…';for(const node of [...fields,cancel,back,closeButton])node.disabled=true;looks.inert=true;
    const token=revision,next=contract();
    try{
      const bot=await create({...draft,name:name.value.trim()||name.placeholder,modelKey:model.value,instructions:instructions.value.trim(),workDir:workDir.value.trim(),modePermission:permission.value,contract:next});
      if(token!==revision)return;close();onCreated(bot);
    }catch(failure){if(token===revision){error.textContent=failure.message||String(failure);error.hidden=false;}}
    finally{busy=false;submit.textContent='创建';submit.disabled=false;for(const node of [...fields,cancel,back,closeButton])node.disabled=false;looks.inert=false;}
  };
  const escape=event=>{if(!pane.hidden&&event.key==='Escape'&&!busy){event.preventDefault();event.stopPropagation();close();}};
  window.addEventListener('keydown',escape,true);
  return {show,close,isOpen:()=>!pane.hidden,dispose(){close();window.removeEventListener('keydown',escape,true);pane.remove();}};
}
