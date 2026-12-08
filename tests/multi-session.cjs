'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path');
const { pathToFileURL } = require('node:url');
const root = path.resolve(__dirname, '..');
const { Team } = require(root + '/src/team'), { Vault } = require(root + '/src/vault'), { Handoffs } = require(root + '/src/handoffs'), { LongMessages } = require(root + '/src/long-messages');
const botChats = require(root + '/src/bot-chats');

async function fixture(ctx) {
  const dir = await fs.mkdtemp(path.join(__dirname, 'fixture-'));
  const team = new Team({ models: { list: async () => [] } });
  team.data = dir; team.file = path.join(dir, 'team.json');
  team.state = { version: 1, bots: [{ id: 'b1', name: '后端开发助手', role: 'Worker', modelKey: '', sessions: { private: 'native-default' }, chat: [{ id: 'u1', who: 'User', text: '第一句话', at: '2026-12-08T00:00:00.000Z' }] }], rooms: [], jobs: [], schedules: [], questions: [], archives: [], unattended: { sent: 0 }, contractDrafts: [] };
  team.vault = new Vault({ ...team, backups: { root: dir } }); team.handoffs = new Handoffs(team); team.longMessages = new LongMessages(team); team.queueCheckpoint = () => {};
  team.mentions = await import(pathToFileURL(root + '/src/upstream/mentions.mjs').href);
  team.calls = [];
  // 这个文件只验证会话与分桶，不跑执行：避免夹具清理后还有后台写入。
  team.execute = async () => {}; team.wakePoll = () => {};
  team.invoke = async (operation, args) => { team.calls.push({ operation, args }); if (operation === 'agent/getStatus') return { status: { isRunning: false } }; return {}; };
  ctx.after(async () => { await Promise.allSettled([...team.background]); await fs.rm(dir, { recursive: true, force: true }); });
  return { team, dir };
}

test('默认会话沿用旧键与旧字段，列表只看到一个会话', async ctx => {
  const { team } = await fixture(ctx);
  const view = team.chatList({ botId: 'b1' });
  assert.equal(view.activeChatId, 'default');
  assert.deepEqual(view.chats.map(c => c.id), ['default']);
  assert.equal(view.chats[0].sessionId, 'native-default');
  assert.equal(view.chats[0].title, '第一句话');
  assert.equal(team.bot('b1').chat.length, 1, '读取列表不得改动默认会话的记录');
  assert.equal(team.bot('b1').activeChatId, undefined, '读取列表不得写入活跃指针');
});

test('开新会话得到空会话，旧记录留在默认会话里', async ctx => {
  const { team } = await fixture(ctx);
  const view = await team.chatCreate({ botId: 'b1' });
  const created = view.activeChatId;
  assert.notEqual(created, 'default');
  assert.equal(view.chats.length, 2);
  assert.equal(team.bot('b1').chat.length, 1, '默认会话的记录不能被搬走');
  assert.deepEqual(botChats.readLines(team.bot('b1'), created), []);
  assert.equal(team.bot('b1').sessions['private:' + created], undefined, '新会话还没有原生会话');
});

test('切换会话只改活跃指针，记录各归各桶', async ctx => {
  const { team } = await fixture(ctx);
  const created = (await team.chatCreate({ botId: 'b1' })).activeChatId;
  botChats.linesOfChat(team.bot('b1'), created).push({ id: 'u2', who: 'User', text: '新会话里的话', at: '2026-12-08T00:01:00.000Z' });
  await team.chatOpen({ botId: 'b1', chatId: 'default' });
  assert.equal(botChats.activeChatId(team.bot('b1')), 'default');
  assert.equal(team.bot('b1').chat.length, 1);
  assert.equal(botChats.readLines(team.bot('b1'), created).length, 1, '切走不会丢掉另一个会话的记录');
  const view = team.chatList({ botId: 'b1' });
  assert.equal(view.chats.find(c => c.id === created).title, '新会话里的话');
});

test('删除会话会删掉宿主会话并移除桶', async ctx => {
  const { team } = await fixture(ctx);
  const created = (await team.chatCreate({ botId: 'b1' })).activeChatId;
  team.bot('b1').sessions['private:' + created] = 'native-new';
  const view = await team.chatDelete({ botId: 'b1', chatId: created });
  assert.deepEqual(view.chats.map(c => c.id), ['default']);
  assert.equal(view.activeChatId, 'default');
  const del = team.calls.find(call => call.operation === 'session/delete');
  assert.ok(del, '必须调用宿主的删除会话');
  assert.deepEqual(del.args, [{ id: 'native-new' }]);
  assert.equal(team.bot('b1').sessions['private:' + created], undefined);
});

test('运行中的会话不能删除，最后一个会话也不能删', async ctx => {
  const { team } = await fixture(ctx);
  await assert.rejects(() => team.chatDelete({ botId: 'b1', chatId: 'default' }), /至少保留一个会话/);
  const created = (await team.chatCreate({ botId: 'b1' })).activeChatId;
  team.bot('b1').sessions['private:' + created] = 'native-busy';
  team.invoke = async operation => { if (operation === 'agent/getStatus') return { status: { isRunning: true } }; return {}; };
  await assert.rejects(() => team.chatDelete({ botId: 'b1', chatId: created }), /正在运行/);
  await assert.rejects(() => team.chatDelete({ botId: 'b1', chatId: 'nope' }), /不存在/);
});

test('主助手私聊无附件也走宿主 agent 回合，并落在当前会话键上', async ctx => {
  const { team } = await fixture(ctx);
  team.state.completions = [];
  team.state.bots.push({ id: 'chief', name: 'Chief', role: 'Administrator', modelKey: '', sessions: {}, chat: [] });
  const plans = [];
  // nativePlan 自己把空的 sessionKey 解析成当前会话键，这里按同样的规则取值。
  team.nativePlan = async (room, bot, prompt, planningId, startedAt, generation, files, key) => { plans.push({ room, key: key || botChats.activeKey(bot), files }); return { text: '{"reply":"好的","assignments":[]}', usageId: 'u1' }; };
  await team.runPrivateChat('chief', '你好');
  assert.equal(plans.length, 1, '无附件也必须提交宿主回合，否则没有会话');
  assert.equal(plans[0].room, null);
  assert.equal(plans[0].key, 'private');
  assert.ok(!plans[0].files?.length, '无附件时不应凭空造附件');
  const lines = team.bot('chief').chat;
  assert.equal(lines.length, 2);
  assert.equal(lines[0].who, 'User');
  assert.equal(lines[1].text, '好的');
  assert.equal(lines[1].progress, false, '进度行必须被最终回复替换');
  const created = (await team.chatCreate({ botId: 'chief' })).activeChatId;
  await team.runPrivateChat('chief', '换个会话');
  assert.equal(plans[1].key, 'private:' + created, '新会话的回合必须落在自己的键上');
});

test('私聊任务记下它属于哪个会话', async ctx => {
  const { team } = await fixture(ctx);
  const created = (await team.chatCreate({ botId: 'b1' })).activeChatId;
  const job = team.enqueue(null, team.bot('b1'), '在这个会话里做事');
  assert.equal(job.chatId, created);
  assert.equal(botChats.keyOfJob(job, team.bot('b1')), 'private:' + created);
  assert.equal(botChats.chatIdOfJob({ id: 'legacy' }), 'default', '老任务算默认会话');
});
