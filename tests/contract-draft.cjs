'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path');
const { pathToFileURL } = require('node:url');
const root = path.resolve(__dirname, '..');
const { Team } = require(root + '/src/team'), { Vault } = require(root + '/src/vault'), { Handoffs } = require(root + '/src/handoffs'), { LongMessages } = require(root + '/src/long-messages');

async function fixture(ctx) {
  const dir = await fs.mkdtemp(path.join(__dirname, 'fixture-'));
  const team = new Team({ models: { list: async () => [] } });
  team.data = dir; team.file = path.join(dir, 'team.json');
  team.state = { version: 1, bots: [{ id: 'admin', name: 'Chief', role: 'Administrator', modelKey: '', sessions: {} }], rooms: [], jobs: [], schedules: [], questions: [], archives: [], unattended: { sent: 0 }, contractDrafts: [] };
  team.vault = new Vault({ ...team, backups: { root: dir } }); team.handoffs = new Handoffs(team); team.longMessages = new LongMessages(team); team.queueCheckpoint = () => {};
  team.mentions = await import(pathToFileURL(root + '/src/upstream/mentions.mjs').href);
  team.submitted = []; team.submitMessage = async (kind, id, text, options) => { team.submitted.push({ kind, id, text, options }); };
  ctx.after(async () => { await Promise.allSettled([...team.background]); await fs.rm(dir, { recursive: true, force: true }); });
  return { team, dir };
}
const contract = { read: ['src/**'], write: ['src/api/**'], deny: ['不要动数据库脚本'], capabilities: ['写代码', '跑测试'], deliverable: '接口改动说明', acceptance: '构建通过且接口可调用' };
const readOnly = { read: ['整个工作目录'], write: [], deny: [], capabilities: ['读代码', '评审'], deliverable: '评审结论', acceptance: '每条结论都指到具体文件' };
const createAction = dir => ({ type: 'create_bot', name: '后端开发助手', roleLabel: '后端开发', instructions: '负责后端开发', workDir: dir, contract });
const card = team => team.state.questions.find(q => q.contractId && q.status === 'pending');

test('Chief 的 create_bot 只出草案卡，不落库', async ctx => {
  const { team, dir } = await fixture(ctx);
  await team.applyAdminActions(team.bot('admin'), [createAction(dir)], null, {});
  assert.equal(team.state.bots.length, 1, '确认前不能创建 Bot');
  const question = card(team);
  assert.ok(question, '必须有一张契约草案卡');
  assert.deepEqual(question.options.map(o => o.label), ['确认生效', '我要改']);
  assert.match(question.detail, /可读范围：src\/\*\*/);
  assert.match(question.detail, /可写范围：src\/api\/\*\*/);
  assert.match(question.detail, /验收标准：构建通过且接口可调用/);
  assert.equal(team.state.contractDrafts.length, 1);
});

test('确认生效后按草案创建 Bot，并带上契约与推导出的权限', async ctx => {
  const { team, dir } = await fixture(ctx);
  await team.applyAdminActions(team.bot('admin'), [createAction(dir)], null, {});
  await team.answerQuestion({ id: card(team).id, selected: ['确认生效'] });
  const bot = team.state.bots.find(b => b.name === '后端开发助手');
  assert.ok(bot, '确认后必须创建 Bot');
  assert.deepEqual(bot.contract.read, ['src/**']);
  assert.deepEqual(bot.contract.write, ['src/api/**']);
  assert.deepEqual(bot.contract.capabilities, ['写代码', '跑测试']);
  assert.equal(bot.modePermission, 'agent');
  assert.equal(team.state.contractDrafts.length, 0);
  assert.equal(team.submitted.length, 0);
});

test('写修改意见不会创建 Bot，而是把意见交回管理员重新规划', async ctx => {
  const { team, dir } = await fixture(ctx);
  await team.applyAdminActions(team.bot('admin'), [createAction(dir)], null, {});
  await team.answerQuestion({ id: card(team).id, custom: '可写范围只给 src/api，测试目录不要动' });
  assert.equal(team.state.bots.length, 1);
  assert.equal(team.submitted.length, 1);
  assert.equal(team.submitted[0].kind, 'bot');
  assert.match(team.submitted[0].text, /修改意见/);
  assert.match(team.submitted[0].text, /测试目录不要动/);
});

test('选「我要改」同样回到管理员', async ctx => {
  const { team, dir } = await fixture(ctx);
  await team.applyAdminActions(team.bot('admin'), [createAction(dir)], null, {});
  await team.answerQuestion({ id: card(team).id, selected: ['我要改'] });
  assert.equal(team.state.bots.length, 1);
  assert.equal(team.submitted.length, 1);
});

test('取消草案什么都不做', async ctx => {
  const { team, dir } = await fixture(ctx);
  await team.applyAdminActions(team.bot('admin'), [createAction(dir)], null, {});
  await team.answerQuestion({ id: card(team).id, dismissed: true });
  assert.equal(team.state.bots.length, 1);
  assert.equal(team.submitted.length, 0);
  assert.equal(team.state.contractDrafts.length, 0);
});

test('没有契约的 create_bot 被拒绝，并说明缺什么', async ctx => {
  const { team, dir } = await fixture(ctx);
  await assert.rejects(() => team.applyAdminActions(team.bot('admin'), [{ type: 'create_bot', name: '后端开发助手', instructions: '负责后端开发', workDir: dir }], null, {}), /必须给出完整契约/);
  assert.equal(team.state.bots.length, 1);
});

test('契约校验不过时不创建，并给出可执行的原因', async ctx => {
  const { team, dir } = await fixture(ctx);
  await assert.rejects(() => team.applyAdminActions(team.bot('admin'), [{ ...createAction(dir), contract: { ...contract, write: ['tests/**'] } }], null, {}), /未通过校验/);
  await assert.rejects(() => team.applyAdminActions(team.bot('admin'), [{ ...createAction(dir), contract: { ...contract, capabilities: ['写前端'] } }], null, {}), /不在词表里/);
  await assert.rejects(() => team.applyAdminActions(team.bot('admin'), [{ ...createAction(dir), workDir: '' }], null, {}), /工作目录/);
  assert.equal(team.state.bots.length, 1);
  assert.equal(team.state.questions.length, 0, '校验不过不该留下草案卡');
});

test('update_bot 带契约时先出草案，确认后写入并按能力改成只读', async ctx => {
  const { team, dir } = await fixture(ctx);
  team.state.bots.push({ id: 'w1', name: '需求分析策划助手', role: 'Worker', modelKey: '', sessions: {}, workDir: dir, modePermission: 'agent' });
  await team.applyAdminActions(team.bot('admin'), [{ type: 'update_bot', id: 'w1', contract: readOnly }], null, {});
  assert.equal(team.bot('w1').contract, undefined, '确认前不能写入契约');
  await team.answerQuestion({ id: card(team).id, selected: ['确认生效'] });
  assert.deepEqual(team.bot('w1').contract.capabilities, ['读代码', '评审']);
  assert.equal(team.bot('w1').modePermission, 'contract');
});

test('update_bot 不带契约时照旧直接生效', async ctx => {
  const { team, dir } = await fixture(ctx);
  team.state.bots.push({ id: 'w1', name: '旧助手', role: 'Worker', modelKey: '', sessions: {}, workDir: dir });
  await team.applyAdminActions(team.bot('admin'), [{ type: 'update_bot', id: 'w1', roleLabel: '后端开发' }], null, {});
  assert.equal(team.bot('w1').roleLabel, '后端开发');
  assert.equal(team.state.questions.length, 0);
});

test('同一管理员的新草案会作废上一张未确认的卡', async ctx => {
  const { team, dir } = await fixture(ctx);
  await team.applyAdminActions(team.bot('admin'), [createAction(dir)], null, {});
  const first = card(team);
  await team.applyAdminActions(team.bot('admin'), [{ ...createAction(dir), name: '前端开发助手' }], null, {});
  assert.equal(first.status, 'dismissed');
  assert.equal(team.state.contractDrafts.length, 1);
  const second = card(team);
  assert.match(second.text, /前端开发助手/);
});

test('契约草案失效后回答会给出可执行提示', async ctx => {
  const { team, dir } = await fixture(ctx);
  await team.applyAdminActions(team.bot('admin'), [createAction(dir)], null, {});
  const question = card(team);
  team.state.contractDrafts = [];
  await assert.rejects(() => team.answerQuestion({ id: question.id, selected: ['确认生效'] }), /已失效/);
});
