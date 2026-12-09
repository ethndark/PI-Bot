// 界面诊断日志：把点击与布局事实送到插件的诊断列表里，排查“按钮点不动”这类问题时用。
// 限流并吞掉失败：日志本身绝不能影响界面。点击与探针这类关键记录走 important 通道，
// 不容易被高频的布局记录挤掉。
export function createUiLog(invoke){
  let windowStart=0,normal=0,important=0;
  return (message,isImportant=false)=>{
    const now=Date.now();
    if(now-windowStart>1000){windowStart=now;normal=0;important=0;}
    if(isImportant){if(important++>=20)return;}else if(normal++>=4)return;
    try{const result=invoke('team.client.log',{message:String(message).slice(0,600)});if(result&&typeof result.catch==='function')result.catch(()=>{});}catch{}
  };
}
