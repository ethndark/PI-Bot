'use strict';
// PI-Bot 的会话目录：会话必须挂在 PI-Bot 自己的目录上，
// 不能挂在用户随手打开的仓库上（那会把那个仓库的 AGENTS.md / .pi/SYSTEM.md /
// .agents/skills 带进提示词，还会随工作区切换重建会话）。
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { pathToFileURL } = require('node:url');
const root = path.resolve(__dirname, '..');
const { Team } = require(root + '/src/team');
const botWorkspace = require(root + '/src/bot-workspace');
const { Vault } = require(root + '/src/vault'), { Handoffs } = require(root + '/src/handoffs'), { LongMessages } = require(root + '/src/long-messages');

const MODEL = { key: 'm1', providerId: 'p1', modelId: 'm1', isDefault: true };

async function fixture(ctx, { workspacePath = 'D:/git/DIY_Project', scope = { mode: 'global', projects: [] }, operations = [] } = {}) {
  const dir = await fs.mkdtemp(path.join(__dirname, 'fixture-'));
  const botDir = path.join(dir, 'pi-bot-workspace');
  // 测试不碰用户家目录：把专有目录换到临时目录，行为不变。
  const realEnv = process.env.PI_BOT_WORKSPACE_DIR;
  process.env.PI_BOT_WORKSPACE_DIR = botDir;
  ctx.after(() => { if (realEnv === undefined) delete process.env.PI_BOT_WORKSPACE_DIR; else process.env.PI_BOT_WORKSPACE_DIR = realEnv; });
  const team = new Team({
    models: { list: async () => [MODEL] },
    workspace: { get: async () => ({ path: workspacePath }) },
    desktop: { listOperations: async () => operations.map(id => ({ id })) },
  });
  team.data = dir; team.file = path.join(dir, 'team.json');
  team.state = { version: 1, bots: [{ id: 'chief', name: 'Chief', role: 'Administrator', modelKey: '', sessions: {}, sessionWorkspaces: {}, chat: [] }], rooms: [], jobs: [], schedules: [], questions: [], archives: [], unattended: { sent: 0 }, contractDrafts: [] };
  team.vault = new Vault({ ...team, backups: { root: dir } }); team.handoffs = new Handoffs(team); team.longMessages = new LongMessages(team); team.queueCheckpoint = () => {};
  team.mentions = await import(pathToFileURL(root + '/src/upstream/mentions.mjs').href);
  team.calls = [];
  team.existingProjectPath = null;
  team.invoke = async (operation, args) => {
    team.calls.push({ operation, args });
    if (operation === 'session/create') return { session: { id: 's-new', mode: 'agent', capabilities: { canPrompt: true }, providerId: 'p1', modelId: 'm1' } };
    if (operation === 'session/get') return { session: { id: 's-existing', mode: 'agent', projectPath: team.existingProjectPath, capabilities: { canPrompt: true }, providerId: 'p1', modelId: 'm1' } };
    if (operation === 'session/moveProject') return { session: { id: 's-existing', projectPath: args[0].projectPath } };
    if (operation === 'plugin/list') return { plugins: [{ id: 'local.pi-bot', scope }] };
    if (operation === 'project/list') return { projects: [{ name: 'pi-bot', path: botDir }, { name: 'DIY_Project', path: 'D:/git/DIY_Project' }] };
    return {};
  };
  ctx.after(async () => { await Promise.allSettled([...team.background]); await fs.rm(dir, { recursive: true, force: true }); });
  return { team, dir, botDir };
}

test('专有目录放在 ~/.pi/pi-bot，不在插件数据目录里', () => {
  assert.equal(botWorkspace.defaultWorkspaceDir(), path.join(os.homedir(), '.pi', 'pi-bot'));
  const source = require('node:fs').readFileSync(path.join(root, 'src/bot-workspace.js'), 'utf8');
  assert(!source.includes('plugins'), '专有目录不能挂在插件数据目录：卸载插件时宿主会删掉它');
});

test('ensureWorkspace 递归建目录', async () => {
  const dir = await fs.mkdtemp(path.join(__dirname, 'fixture-'));
  const target = path.join(dir, 'a', 'b', 'pi-bot');
  assert.equal(await botWorkspace.ensureWorkspace(target), target);
  assert.ok((await fs.stat(target)).isDirectory());
  await fs.rm(dir, { recursive: true, force: true });
});

test('同一个目录的不同写法算同一个目录', () => {
  assert.ok(botWorkspace.samePath('D:/git/App', 'd:\\git\\app\\'));
  assert.ok(!botWorkspace.samePath('D:/git/App', 'D:/git/App2'));
  assert.ok(!botWorkspace.samePath('', 'D:/git/App'));
});

test('目录归属判断与宿主一致：等于项目或位于项目之下', () => {
  assert.ok(botWorkspace.coversProject('D:/git/App', 'D:/git/App'));
  assert.ok(botWorkspace.coversProject('D:/git/App', 'D:/git/App/src'));
  assert.ok(!botWorkspace.coversProject('D:/git/App', 'D:/git/App2'));
  assert.ok(!botWorkspace.coversProject('D:/git/App', 'D:/git'));
});

test('专有目录不算给用户干活的地方', () => {
  assert.ok(botWorkspace.isInternal(path.join(os.homedir(), '.pi', 'pi-bot')));
  assert.ok(!botWorkspace.isInternal('D:/git/DIY_Project'));
});

test('会话建在 PI-Bot 专有目录，不跟着用户当前工作区走', async ctx => {
  const { team, botDir } = await fixture(ctx);
  const id = await team.session(null, team.bot('chief'));
  assert.equal(id, 's-new');
  const created = team.calls.find(call => call.operation === 'session/create');
  assert.ok(created, '必须创建宿主会话');
  assert.equal(created.args[0].projectPath, botDir);
  assert.notEqual(created.args[0].projectPath, 'D:/git/DIY_Project');
  assert.ok((await fs.stat(botDir)).isDirectory(), '专有目录必须先建好：宿主登记项目时会规范化路径');
});

test('成员自己的目录仍然优先于专有目录', async ctx => {
  const { team, dir } = await fixture(ctx);
  const work = path.join(dir, 'member-repo');
  await fs.mkdir(work, { recursive: true });
  const bot = team.bot('chief'); bot.workDir = work;
  await team.session(null, bot);
  const created = team.calls.find(call => call.operation === 'session/create');
  assert.equal(created.args[0].projectPath, work);
});

test('成员目录不存在时改用专有目录，并留下诊断', async ctx => {
  const { team, botDir } = await fixture(ctx);
  const bot = team.bot('chief'); bot.workDir = 'D:/git/Missing-Repo';
  await team.session(null, bot);
  const created = team.calls.find(call => call.operation === 'session/create');
  assert.equal(created.args[0].projectPath, botDir);
  assert.ok(team.state.diagnostics.some(row => /工作目录不可用/.test(row.message)), '必须留下诊断');
});

test('目录变了先把会话搬过去，对话记录留着', async ctx => {
  const { team, botDir } = await fixture(ctx, { operations: ['session/moveProject'] });
  const bot = team.bot('chief');
  bot.sessions.private = 's-existing'; bot.sessionWorkspaces.private = 'D:/git/Old-Repo';
  const id = await team.session(null, bot);
  assert.equal(id, 's-existing', '会话 id 不变，上下文不丢');
  const moved = team.calls.find(call => call.operation === 'session/moveProject');
  assert.ok(moved, '必须调用宿主换目录');
  assert.equal(moved.args[0].projectPath, botDir);
  assert.equal(bot.sessionWorkspaces.private, botDir);
  assert.ok(!team.calls.some(call => call.operation === 'session/create'), '搬得动就不重建会话');
});

test('搬不动才归档重建', async ctx => {
  const { team, botDir } = await fixture(ctx);
  const bot = team.bot('chief');
  bot.sessions.private = 's-existing'; bot.sessionWorkspaces.private = 'D:/git/Old-Repo';
  const id = await team.session(null, bot);
  assert.equal(id, 's-new');
  assert.ok(team.calls.some(call => call.operation === 'session/create'), '搬不动就新建会话');
  assert.ok(bot.sessionArchive.some(row => row.sessionId === 's-existing'), '旧会话要留档');
});

test('可选目录清单里不出现 PI-Bot 的内部目录', async ctx => {
  const { team, botDir } = await fixture(ctx);
  const view = await team.workspaces();
  assert.ok(!view.projects.some(item => item.path === botDir), '内部目录不能出现在候选目录里');
  assert.ok(view.projects.some(item => item.path === 'D:/git/DIY_Project'));
  assert.equal(view.botWorkspace, botDir, '后端要把专有目录告诉界面');
});

test('界面文案与实际行为一致：留空指向 PI-Bot 会话目录', () => {
  const read = file => require('node:fs').readFileSync(path.join(root, file), 'utf8');
  assert(!read('renderer/settings-markup.mjs').includes('留空使用当前 PI 工作区'), '留空的含义已经不是当前 PI 工作区');
  assert(!read('renderer/settings-pickers.mjs').includes('当前 PI 工作区'), '目录选择器不能说"当前 PI 工作区"');
  assert(!read('renderer/details-preview.mjs').includes('当前 PI 工作区'), '详情面板不能说"当前 PI 工作区"');
  assert(read('renderer/settings-markup.mjs').includes('~/.pi/pi-bot'), '设置页要写清专有目录在哪');
});

test('激活范围不含会话目录时直接说清楚，不让用户对着权限错误猜', async ctx => {
  const { team, botDir } = await fixture(ctx, { scope: { mode: 'projects', projects: ['D:/git/Other'] } });
  await assert.rejects(() => team.session(null, team.bot('chief')), /激活范围/);
  assert.ok(team.state.diagnostics.some(row => /激活范围/.test(row.message)), '必须留下诊断');
  assert.ok(botDir);
});

test('激活范围含会话目录时正常放行', async ctx => {
  const { team } = await fixture(ctx, { scope: { mode: 'projects', projects: ['D:/git/Other'] } });
  await assert.rejects(() => team.session(null, team.bot('chief')), /激活范围/);
  team.state.diagnostics = [];
  team.scopeCache = { at: Date.now(), value: { mode: 'projects', projects: ['D:/git'] } };
  const id = await team.session(null, team.bot('chief'));
  assert.equal(id, 's-new');
});

test('学习提案按会话目录核对，不再看用户当前工作区', () => {
  const source = require('node:fs').readFileSync(path.join(root, 'src/learning.js'), 'utf8');
  assert(source.includes('explicit||session||workspace?.path'), '提案必须按会话实际工作的目录核对');
});

test('宿主按范围拒绝读会话时给出中文提示，不甩权限错误码', async ctx => {
  const { team } = await fixture(ctx);
  team.invoke = async operation => {
    if (operation === 'session/get') { const error = new Error('session/get targets a session outside this plugin\'s activation scope'); error.errorCode = 'PERMISSION_DENIED'; throw error; }
    return {};
  };
  await assert.rejects(() => team.sessionGet('s-x'), /激活范围/);
  assert.ok(team.state.diagnostics.some(row => /激活范围/.test(row.message)), '必须留下诊断');
});

test('源码里不再从用户当前工作区取会话目录', () => {
  const source = require('node:fs').readFileSync(path.join(root, 'src/team.js'), 'utf8');
  assert(!source.includes('projectPathOf(bot,room,workspace?.path)'), '兜底必须是 PI-Bot 专有目录');
  assert(!source.includes('projectPath:(await this.pi.workspace.get())?.path'), '自检会话也必须用专有目录');
});
