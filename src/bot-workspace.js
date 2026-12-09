'use strict';
// PI-Bot 自己的会话目录。
//
// 宿主的 session/create 一旦带上 projectPath，就会把那个目录当成"项目"：
// 启动会话时按项目路径读 AGENTS.md / AGENTS.override.md / CLAUDE.md /
// .claude/CLAUDE.md 与 .pi/SYSTEM.md，并扫描 <projectPath>/.agents/skills
// 与该项目范围内的 MCP 服务器。所以主助手的规划会话不能随便挂在某个用户
// 项目下面，否则会带进那个仓库的指令与技能，还会随着用户在 PI Desktop 里
// 切换工作区而重建会话、丢掉原生上下文。
//
// 这个目录属于 PI-Bot，不属于任何用户项目：里面不放团队数据，也不放在插件
// 数据目录里（卸载插件时宿主会删掉插件私有数据，而 team.json 与私密 Bot
// 的聊天记录都在那里，会话文件根一旦指过去就等于把团队状态交出去）。
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');

const DIR_NAME='pi-bot';

// 环境变量 PI_BOT_WORKSPACE_DIR 可以改到别处，但必须是绝对路径：
// 非法值一律按默认目录处理，不让配置把会话指到奇怪的地方。
function defaultWorkspaceDir(){
  const override=String(process.env.PI_BOT_WORKSPACE_DIR||'').trim();
  if(override&&path.isAbsolute(override))return path.resolve(override);
  return path.join(os.homedir(),'.pi',DIR_NAME);
}

// 目录必须在 session/create 之前就存在：宿主会规范化项目路径，
// 路径不存在时项目登记会失败。
async function ensureWorkspace(dir){
  const target=dir||defaultWorkspaceDir();
  await fs.mkdir(target,{recursive:true});
  return target;
}

// 同一目录的不同写法（大小写、分隔符、末尾斜杠）必须算作同一个目录，
// 否则换个写法就会把会话判成"换了项目"并重建。
function samePath(a,b){
  if(!a||!b)return false;
  const norm=value=>{
    const resolved=path.resolve(value);
    return process.platform==='win32'?resolved.toLowerCase():resolved;
  };
  return norm(a)===norm(b);
}

// 宿主判断"目录是否落在某项目范围内"的规则：目标等于该项目或位于其之下。
function coversProject(base,target){
  if(!base||!target)return false;
  const norm=value=>{
    const resolved=path.resolve(value);
    return process.platform==='win32'?resolved.toLowerCase():resolved;
  };
  const root=norm(base),child=norm(target);
  return child===root||child.startsWith(root.endsWith(path.sep)?root:root+path.sep);
}

// PI-Bot 自己的目录在宿主那边会被登记成一个项目，所以不能出现在"可选工作目录"
// 清单里：用户不该把 PI-Bot 的内部目录当成干活的地方。
function internalDirs(){return [defaultWorkspaceDir()];}
function isInternal(dir){
  if(!dir)return false;
  const target=path.resolve(dir);
  return internalDirs().some(base=>coversProject(base,target));
}

module.exports={DIR_NAME,defaultWorkspaceDir,ensureWorkspace,samePath,coversProject,internalDirs,isInternal};
