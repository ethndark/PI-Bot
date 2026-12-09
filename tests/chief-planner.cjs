'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path');
const { pathToFileURL } = require('node:url');
const root = path.resolve(__dirname, '..');
const { Team, projectPathOf } = require(root + '/src/team');
const botModes = require(root + '/src/bot-modes');
const { dispatchProfile } = require(root + '/src/bot-contract');
const { Vault } = require(root + '/src/vault'), { Handoffs } = require(root + '/src/handoffs'), { LongMessages } = require(root + '/src/long-messages');

async function fixture(ctx) {
  const dir = await fs.mkdtemp(path.join(__dirname, 'fixture-'));
  const team = new Team({ models: { list: async () => [] } });
  team.data = dir; team.file = path.join(dir, 'team.json');
  team.state = { version: 1, bots: [{ id: 'admin', name: 'Chief', role: 'Administrator', modelKey: '', sessions: {} }], rooms: [], jobs: [], schedules: [], questions: [], archives: [], unattended: { sent: 0 }, contractDrafts: [] };
  team.vault = new Vault({ ...team, backups: { root: dir } }); team.handoffs = new Handoffs(team); team.longMessages = new LongMessages(team); team.queueCheckpoint = () => {};
  team.mentions = await import(pathToFileURL(root + '/src/upstream/mentions.mjs').href);
  ctx.after(async () => { await Promise.allSettled([...team.background]); await fs.rm(dir, { recursive: true, force: true }); });
  return { team, dir };
}
const admin = { id: 'aaaaaaaa-1111-2222-3333-444444444444', name: 'Chief', role: 'Administrator', instructions: '协调团队' };
const worker = { id: '2e7a23a8-95e9-4138-9e40-2ba5cdabe335', name: '后端开发助手', role: 'Worker', instructions: '负责后端开发' };

test('主助手的模式只读，且不再拼执行规则', () => {
  const doc = botModes.modeDocument(admin);
  assert(doc.includes('permission: contract'), '主助手模式必须只读');
  assert(!doc.includes('立即使用可用工具完成被派发的任务'), '主助手模式不得再拼执行规则');
  assert(!doc.includes('原生 Agent'), '直接执行模式已移除');
  assert(doc.includes('目录按成员各自生效'));
});

test('执行成员仍然可写并保留执行规则', () => {
  const doc = botModes.modeDocument(worker);
  assert(doc.includes('permission: agent'));
  assert(doc.includes('立即使用可用工具完成被派发的任务'));
});

test('主助手不能被切换为直接执行', async ctx => {
  const { team } = await fixture(ctx);
  await assert.rejects(() => team.upsertBot({ id: 'admin', name: 'Chief', role: 'Administrator', modelKey: '', agentMode: 'agent' }), /只做规划与分派/);
});

test('保存主助手时权限固定为只读，执行模式固定为只规划', async ctx => {
  const { team } = await fixture(ctx);
  await team.upsertBot({ id: 'admin', name: 'Chief', role: 'Administrator', modelKey: '', modePermission: 'agent' });
  assert.equal(team.bot('admin').agentMode, 'planner');
  assert.equal(team.bot('admin').modePermission, 'contract');
});

test('执行成员的权限仍然可以设置', async ctx => {
  const { team } = await fixture(ctx);
  team.state.bots.push({ id: 'w1', name: '后端开发助手', role: 'Worker', modelKey: '', sessions: {} });
  await team.upsertBot({ id: 'w1', name: '后端开发助手', role: 'Worker', modelKey: '', modePermission: 'contract' });
  assert.equal(team.bot('w1').modePermission, 'contract');
});

test('目录按成员各自生效：成员目录优先，群目录兜底', () => {
  assert.equal(projectPathOf({ workDir: 'D:/front' }, { workDir: 'D:/group' }, 'D:/workspace'), 'D:/front');
  assert.equal(projectPathOf({ workDir: '' }, { workDir: 'D:/group' }, 'D:/workspace'), 'D:/group');
  assert.equal(projectPathOf({ workDir: '' }, { workDir: '' }, 'D:/workspace'), 'D:/workspace');
  assert.equal(projectPathOf({}, null, 'D:/workspace'), 'D:/workspace');
  assert.equal(projectPathOf({}, null, ''), '');
});

test('分派档案带上成员自己的工作目录', () => {
  assert.equal(dispatchProfile({ id: 'b', name: '后端', role: 'Worker', workDir: 'D:/back' }, 'D:/group').workDir, 'D:/back');
  assert.equal(dispatchProfile({ id: 'b', name: '后端', role: 'Worker' }, 'D:/group').workDir, 'D:/group');
});

test('规划输入带候选目录、成员目录与群目录', () => {
  const source = require('node:fs').readFileSync(path.join(root, 'src/team.js'), 'utf8');
  assert(source.includes('projects:dirs.projects'), '规划输入必须带候选目录');
  assert(source.includes("(worker.workDir||'未设置')"), '规划输入必须带每个成员自己的工作目录');
  assert(source.includes("group.workDir?' · 目录 '+group.workDir"), '规划输入必须带每个群的工作目录');
  assert(!source.includes('workspace:dirs.current'), '会话本身就有工作目录，不用再塞 workspace');
});

test('规划回合发给 Agent 的是短清单，不是 JSON 数据块', async ctx => {
  const { team } = await fixture(ctx);
  team.state.completions = [];
  let input;
  team.nativePlan = async (room, bot, prompt) => { input = prompt; return { text: '{"reply":"好的","assignments":[]}', usageId: 'u1' }; };
  await team.runPrivateChat('admin', '你好');
  assert(input.includes('用户请求：你好'), '必须是给人看的清单');
  assert(!input.includes('"projects"'), '不再塞 JSON 数据块');
  assert(!input.includes('"workspace"'), '不再塞 JSON 数据块');
});

test('主助手设置页不再提供直接执行开关', () => {
  const markup = require('node:fs').readFileSync(path.join(root, 'renderer/settings-markup.mjs'), 'utf8');
  const app = require('node:fs').readFileSync(path.join(root, 'renderer/app.mjs'), 'utf8');
  assert(!markup.includes('bot-agent-mode'));
  assert(!app.includes("'bot-agent-mode'"));
});
