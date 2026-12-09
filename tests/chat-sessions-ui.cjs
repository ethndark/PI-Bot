'use strict';
// 会话列表界面用最小 DOM 桩实际跑一遍：入口只在 Bot 私聊出现，列/开/切/删都走 team.chat.*。
const test = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const { pathToFileURL } = require('node:url');
const root = path.resolve(__dirname, '..');

const node = tag => ({ tagName: tag, children: [], dataset: {}, style: {}, attrs: {}, textContent: '', className: '', hidden: false, disabled: false, title: '',
  append(...kids) { for (const kid of kids) this.children.push(kid); },
  setAttribute(key, value) { this.attrs[key] = value; }, getAttribute(key) { return this.attrs[key]; },
  remove() { this.removed = true; },
  addEventListener() {}, removeEventListener() {},
  getBoundingClientRect() { return { left: 100, right: 200, top: 10, bottom: 40 }; },
  focus() {} });
globalThis.document = { createElement: node, createElementNS: (ns, tag) => node(tag), addEventListener() {}, removeEventListener() {} };
globalThis.window = { addEventListener() {}, removeEventListener() {} };
globalThis.innerWidth = 1200; globalThis.innerHeight = 800;

const settle = () => new Promise(resolve => setTimeout(resolve, 5));
const view = { botId: 'b1', activeChatId: 'default', chats: [
  { id: 'default', title: '第一句话', turns: 3, lines: 6, sessionId: 's1', usage: { tokens: 12345 }, updatedAt: '2026-12-08T00:00:00.000Z' },
  { id: 'c1', title: '新会话', turns: 0, lines: 0, sessionId: null, usage: null, updatedAt: null }
] };

async function fixture(overrides = {}) {
  const { createChatSessions } = await import(pathToFileURL(path.join(root, 'renderer/chat-sessions.mjs')).href);
  const app = node('div'), calls = [], notices = [];
  let changed = 0, layouts = 0, selection = { kind: 'bot', id: 'b1' };
  const state = { bots: [{ id: 'b1', name: '后端开发助手', privateChats: { c1: [] } }] };
  const call = async (channel, payload) => { calls.push({ channel, payload }); if (channel === 'team.chat.list') return overrides.view || view; return { ok: true }; };
  const ui = createChatSessions({ app, call, getState: () => state, getSelection: () => selection, notice: message => notices.push(message), onChanged: async () => { changed++; }, onLayout: () => { layouts++; } });
  const panel = () => app.children.at(-1);
  const rows = () => panel().children.find(child => child.className === 'pi-chat-sessions-list').children;
  return { ui, app, calls, notices, state, panel, rows, select: value => { selection = value; }, changed: () => changed, layouts: () => layouts };
}

test('会话入口只在 Bot 私聊出现，并显示会话数', async () => {
  const f = await fixture();
  f.ui.sync();
  assert.equal(f.ui.button.hidden, false);
  assert.equal(f.ui.button.children[1].textContent, '会话 2');
  f.select({ kind: 'room', id: 'r1' }); f.ui.sync();
  assert.equal(f.ui.button.hidden, true, '群聊没有私聊会话列表');
  f.select({ kind: 'bot', id: 'b1', roomId: 'r1' }); f.ui.sync();
  assert.equal(f.ui.button.hidden, true, '群内私聊不是 Bot 私聊会话');
  assert.ok(f.layouts() >= 2, '入口出现与消失都要让窗口拖拽区重算，否则按钮会被拖拽层盖住');
  f.ui.dispose();
});

test('面板列出全部会话，当前会话不可再点，说明带轮数与上下文', async () => {
  const f = await fixture();
  f.ui.sync(); f.ui.button.onclick(); await settle();
  assert.equal(f.rows().length, 2);
  assert.equal(f.rows()[0].children[0].disabled, true, '当前会话不能再切换');
  assert.equal(f.rows()[1].children[0].disabled, false);
  assert.match(f.rows()[0].children[0].children[1].textContent, /当前会话 · 3 轮 · 6 条记录 · 上下文 12k/);
  assert.match(f.rows()[1].children[0].children[1].textContent, /0 轮 · 0 条记录 · 尚无上下文读数 · 尚无原生会话/);
  f.ui.dispose();
});

test('切换、开新会话与删除都走对应通道，并刷新状态', async () => {
  const f = await fixture();
  f.ui.sync(); f.ui.button.onclick(); await settle();
  f.rows()[1].children[0].onclick(); await settle();
  assert.deepEqual(f.calls.filter(c => c.channel === 'team.chat.open'), [{ channel: 'team.chat.open', payload: { botId: 'b1', chatId: 'c1' } }], '点会话标题也能切换');
  f.rows()[1].children[1].onclick(); await settle();
  assert.equal(f.calls.filter(c => c.channel === 'team.chat.open').length, 2, '切换按钮必须能用');
  assert.equal(f.rows()[0].children[1].disabled, true, '当前会话的切换按钮不可点');
  assert.equal(f.rows()[0].children[1].textContent, '当前');
  const remove = f.rows()[1].children[2];
  remove.onclick(); await settle();
  assert.deepEqual(f.calls.filter(c => c.channel === 'team.chat.delete'), [{ channel: 'team.chat.delete', payload: { botId: 'b1', chatId: 'c1' } }], '删除点一次就执行，不再原地二次确认');
  const head = f.panel().children.find(child => child.className === 'pi-chat-sessions-head');
  head.children[1].onclick(); await settle();
  assert.deepEqual(f.calls.filter(c => c.channel === 'team.chat.create'), [{ channel: 'team.chat.create', payload: { botId: 'b1' } }]);
  assert.equal(f.changed(), 4, '每次操作后都要把状态刷新回来');
  f.ui.dispose();
});

test('只剩一个会话时不能删除', async () => {
  const f = await fixture({ view: { botId: 'b1', activeChatId: 'default', chats: [view.chats[0]] } });
  f.ui.sync(); f.ui.button.onclick(); await settle();
  const remove = f.rows()[0].children[2];
  assert.equal(remove.disabled, true);
  assert.match(remove.title, /至少保留一个会话/);
  f.ui.dispose();
});
