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

test('同一个 Bot 内可以切换会话：切换改活跃指针，列表名字能互相区分', async ctx => {
  const { team } = await fixture(ctx);
  const view = await team.chatCreate({ botId: 'b1' });
  const created = view.activeChatId;
  assert.equal(team.bot('b1').activeChatId, created, '新会话建好就是当前会话');
  assert.ok(team.bot('b1').chatCreatedAt?.[created], '新会话要记下创建时间，列表里才分得清');
  const opened = await team.chatOpen({ botId: 'b1', chatId: 'default' });
  assert.equal(team.bot('b1').activeChatId, 'default', '切换后活跃指针跟着走');
  assert.equal(opened.activeChatId, 'default');
  assert.equal(opened.chats.find(chat => chat.id === 'default').title, '第一句话', '有消息的会话用首条用户消息当名字');
  assert.equal(opened.chats.find(chat => chat.id === created).title, '新会话', '空会话也要有能区分的名字');
  await assert.rejects(() => team.chatOpen({ botId: 'b1', chatId: 'nope' }), /不存在/);
});

test('界面给每个 Bot 私聊都接上了会话列表：列、开、切、删', () => {
  const read = file => require('node:fs').readFileSync(path.join(root, file), 'utf8');
  const ui = read('renderer/chat-sessions.mjs'), app = read('renderer/app.mjs');
  for (const channel of ['team.chat.list', 'team.chat.create', 'team.chat.open', 'team.chat.delete']) assert(ui.includes(channel), '界面必须调用 ' + channel);
  assert(!/Administrator/.test(ui), '会话列表不能只给主助手：每个 Bot 私聊都要有');
  assert(app.includes("from './chat-sessions.mjs'"), '界面必须挂载会话列表');
  assert(app.includes('chatSessions.button') && app.includes('chatSessions.sync()'), '入口必须在头部渲染并随状态刷新');
  assert(app.includes('chatSessions.close()') && app.includes('chatSessions.dispose()'), '切换会话要收起面板，卸载要清理');
});

test('规划输入不再带主助手自己上一轮的回答', async ctx => {
  const { team } = await fixture(ctx);
  team.state.completions = [];
  team.state.bots.push({ id: 'chief', name: 'Chief', role: 'Administrator', modelKey: '', sessions: {}, chat: [] });
  const prompts = [];
  team.nativePlan = async (room, bot, prompt) => { prompts.push(prompt); return { text: '{"reply":"上一轮的回答","assignments":[]}', usageId: 'u1' }; };
  await team.runPrivateChat('chief', '第一句');
  const chief = team.bot('chief');
  chief.sessions.private = 'native-1'; chief.sessionTurns = { private: 1 };
  await team.runPrivateChat('chief', '第二句');
  assert(!prompts[1].includes('"recent"'), '会话已有回合时不再把聊天记录塞进提示');
  assert(!prompts[1].includes('上一轮的回答'), '不能把主助手上一轮的回答喂回去');
  chief.sessionTurns = { private: 0 };
  await team.runPrivateChat('chief', '第三句');
  assert(prompts[2].includes('第一句'), '刚轮换的新会话要补用户说过的话');
  assert(!prompts[2].includes('上一轮的回答'), '任何时候都不含主助手自己的回答');
});

test('规划回合的用量带着会话 ID，失败行不再污染下一轮', () => {
  const source = require('node:fs').readFileSync(path.join(root, 'src/team.js'), 'utf8');
  assert(source.includes('botId:admin.id,sessionId,modelKey:model.key'), '规划回合的用量记录必须带 sessionId，否则按会话查不到上下文读数');
  assert(source.includes("l.status!=='error'&&!l.progress"), '失败行与进度行不能进规划输入');
  assert(source.includes("if(lines.at(-1)?.status!=='error')"), '一次失败只写一条错误行');
  const chrome = require('node:fs').readFileSync(path.join(root, 'renderer/window-chrome.mjs'), 'utf8');
  assert(chrome.includes('headerMutations.observe(header') && chrome.includes('actionsResize.observe'), '头部按钮变化时拖拽区必须重算');
});

test('界面诊断日志写进诊断列表，拖拽区避开顶栏按钮', async ctx => {
  const { team, dir } = await fixture(ctx);
  team.state.diagnostics = [];
  assert.deepEqual(team.clientLog({ message: '会话按钮点击' }), { ok: true });
  assert.equal(team.state.diagnostics.at(-1).message, '[界面] 会话按钮点击');
  assert.deepEqual(team.clientLog({}), { ok: false }, '空消息不写');
  assert.equal(team.state.diagnostics.length, 1);
  await new Promise(resolve => setTimeout(resolve, 1700));
  const disk = JSON.parse(await fs.readFile(path.join(dir, 'team.json'), 'utf8'));
  assert(disk.diagnostics.some(row => row.message.includes('会话按钮点击')), '诊断必须落到磁盘，否则事后读不到');
  team.stopped = true; clearTimeout(team.logSave);
  const read = file => require('node:fs').readFileSync(path.join(root, file), 'utf8');
  const main = read('main.js'), chrome = read('renderer/window-chrome.mjs'), app = read('renderer/app.mjs'), entry = read('renderer/entry.mjs');
  assert(main.includes("case 'team.client.log'") && main.includes("'team.client.log'"), '日志通道必须登记');
  assert(chrome.includes('actionsBox.left-6'), '顶栏按钮区必须整体排除在拖拽区之外');
  assert(chrome.includes("log('顶栏按下"), '必须记录按下事件落在谁身上');
  assert(chrome.includes('dropStale()') && chrome.includes('按钮区探针'), '必须清掉残留拖拽层，并留下不依赖点击的探针');
  assert(chrome.includes('data-pi-bot-window-no-drag') && chrome.includes('syncCovers()'), '必须在 light DOM 铺 no-drag 覆盖层，顶栏按钮才不会被宿主的拖拽带吃掉');
  const css = require('node:fs').readFileSync(path.join(root, 'renderer/style.css'), 'utf8');
  assert(css.includes('.pi-header-actions,.pi-header-actions *{-webkit-app-region:no-drag'), '顶栏按钮必须标 no-drag');
  assert(chrome.includes('拖拽区重算'), '拖拽区变化要留痕');
  assert(app.includes('createUiLog(invoke)') && entry.includes('createUiLog(client)'), '界面必须接上日志');
});

test('私聊任务记下它属于哪个会话', async ctx => {
  const { team } = await fixture(ctx);
  const created = (await team.chatCreate({ botId: 'b1' })).activeChatId;
  const job = team.enqueue(null, team.bot('b1'), '在这个会话里做事');
  assert.equal(job.chatId, created);
  assert.equal(botChats.keyOfJob(job, team.bot('b1')), 'private:' + created);
  assert.equal(botChats.chatIdOfJob({ id: 'legacy' }), 'default', '老任务算默认会话');
});
