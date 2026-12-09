'use strict';
// 私聊可以有多个会话。默认会话沿用旧字段 bot.chat 与旧键 'private'，其余会话用
// privateChats[chatId] 与键 'private:<chatId>'；切换会话时把记录在桶之间搬移。
// 群内私聊沿用 directChats[roomId]。
const { randomUUID } = require('node:crypto');
const PRIVATE = 'private:';
const DEFAULT_CHAT = 'default';
const DEFAULT_KEY = 'private';
const privateKey = chatId => (chatId && chatId !== DEFAULT_CHAT ? PRIVATE + chatId : DEFAULT_KEY);
const isPrivateKey = key => key === DEFAULT_KEY || (typeof key === 'string' && key.startsWith(PRIVATE));
const chatIdOf = key => (key === DEFAULT_KEY ? DEFAULT_CHAT : isPrivateKey(key) ? key.slice(PRIVATE.length) : null);
// 读取不改动状态；只有写入路径才创建桶。
const activeChatId = bot => (typeof bot?.activeChatId === 'string' && bot.activeChatId ? bot.activeChatId : DEFAULT_CHAT);
const readLines = (bot, chatId) => (chatId === DEFAULT_CHAT ? (bot?.chat || []) : (bot?.privateChats?.[chatId] || []));
const linesOfChat = (bot, chatId) => (chatId === DEFAULT_CHAT ? (bot.chat ??= []) : ((bot.privateChats ??= {})[chatId] ??= []));
const activeLines = bot => linesOfChat(bot, activeChatId(bot));
const readActiveLines = bot => readLines(bot, activeChatId(bot));
const allLines = bot => [bot.chat || [], ...Object.values(bot.privateChats || {})].flat();
const chatIds = bot => [DEFAULT_CHAT, ...Object.keys(bot.privateChats || {})];
const activeKey = bot => privateKey(activeChatId(bot));
// 切换会话只改活跃指针：每个会话的记录留在自己的桶里（默认会话在 bot.chat）。
function switchChat(bot, chatId) {
  linesOfChat(bot, chatId);
  bot.activeChatId = chatId;
}
// 会话创建时间：让列表里的会话能互相区分（两个空会话不能都叫“新会话”）。
const createdAt=(bot,chatId)=>bot?.chatCreatedAt?.[chatId]||null;
const markCreated=(bot,chatId,at)=>{bot.chatCreatedAt??={};bot.chatCreatedAt[chatId]=at||new Date().toISOString();};
const forgetCreated=(bot,chatId)=>{if(bot?.chatCreatedAt)delete bot.chatCreatedAt[chatId];};
// 任务属于哪个私聊会话：老任务没有 chatId，一律算默认会话。
const chatIdOfJob = job => job?.chatId || (job?.roomId || job?.directRoomId ? null : DEFAULT_CHAT);
const keyOfJob = (job, bot) => (job?.directRoomId ? 'direct:' + job.directRoomId : job?.roomId ? job.roomId : privateKey(job?.chatId || (bot ? activeChatId(bot) : DEFAULT_CHAT)));
// 存量数据只需要补齐行 id；键与默认桶都不变。
function migrate(bot) {
  bot.privateChats ??= {};
  for (const lines of [bot.chat || [], ...Object.values(bot.privateChats)]) for (const line of lines) line.id ??= randomUUID();
  for (const lines of Object.values(bot.directChats || {})) for (const line of lines) line.id ??= randomUUID();
}
module.exports = { PRIVATE, DEFAULT_CHAT, DEFAULT_KEY, privateKey, isPrivateKey, chatIdOf, activeChatId, readLines, activeLines, readActiveLines, linesOfChat, allLines, chatIds, activeKey, switchChat, chatIdOfJob, keyOfJob, migrate, createdAt, markCreated, forgetCreated };
