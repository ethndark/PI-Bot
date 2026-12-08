'use strict';
// Bot 契约（docs/BOT-CONTRACT-DESIGN.md 2.5）：一个 Bot 的可交付标准。
// 权威副本存在 team.json 的 Bot 记录里（bot.contract）。工作目录沿用 bot.workDir，
// 契约里不再存一份，避免两个真值来源。
const CAPABILITIES = ['读代码', '定位问题', '写代码', '跑测试', '写文档', '评审', '调研'];
const WRITE_CAPABILITIES = ['写代码', '跑测试'];
const WHOLE = '整个工作目录';
const MAX_ITEMS = 12, MAX_PATH = 200, MAX_TEXT = 2000;
const clip = (value, max) => { const text = String(value ?? ''); return text.length <= max ? text : text.slice(0, max); };
const text = (value, max = MAX_TEXT) => String(value ?? '').trim().slice(0, max);
function items(value, max = MAX_ITEMS) {
  const source = Array.isArray(value) ? value : String(value ?? '').split(/[\n,，、;；]+/);
  return [...new Set(source.map(entry => text(entry, MAX_PATH)).filter(Boolean))].slice(0, max);
}
const normalizePath = value => String(value).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '').trim();
// 行为禁令（"不要动数据库脚本"）不是路径，不参与路径相交判断。
const isPathRule = value => /[*/]/.test(value) || /\.[A-Za-z0-9]{1,8}$/.test(value);
// outer 是否覆盖 inner。只做目录前缀推断：中间段带通配时一律当"不确定"，不猜。
function covers(outer, inner) {
  const o = normalizePath(outer), i = normalizePath(inner);
  if (o === i || o === '**' || o === '*' || o === WHOLE) return true;
  const ob = o.endsWith('/**') ? o.slice(0, -3) : o, ib = i.endsWith('/**') ? i.slice(0, -3) : i;
  if (!ob || ob.includes('*')) return false;
  return ib === ob || ib.startsWith(ob + '/');
}
function normalizeContract(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw Error('契约必须是一个对象。');
  const scope = raw.scope && typeof raw.scope === 'object' ? raw.scope : {};
  return {
    read: items(scope.read ?? raw.read),
    write: items(scope.write ?? raw.write),
    deny: items(raw.deny),
    capabilities: items(raw.capabilities),
    deliverable: text(raw.deliverable),
    acceptance: text(raw.acceptance)
  };
}
// 返回全部问题（空数组 = 可交付）。文案面向用户，每条都带可执行的下一步。
function contractProblems(contract, { workDir = '', permission = 'agent' } = {}) {
  if (!contract) return ['还没有契约。'];
  const out = [];
  if (!String(workDir || '').trim()) out.push('契约需要工作目录：请先填写工作目录。');
  if (!contract.read.length) out.push('可读范围至少写一项；整个工作目录都可以读就写「' + WHOLE + '」。');
  if (contract.read.length) for (const write of contract.write) {
    if (!contract.read.some(read => covers(read, write))) out.push('可写范围「' + write + '」不在可读范围内：请把它加进可读范围，或改小可写范围。');
  }
  const denyPaths = contract.deny.filter(isPathRule);
  for (const deny of denyPaths) {
    for (const write of contract.write) {
      if (covers(deny, write) || covers(write, deny)) { out.push('禁止项「' + deny + '」与可写范围「' + write + '」相交：请删掉其中一个。'); break; }
    }
  }
  // 能力标签是可选补充；填了就必须在词表内。
  for (const capability of contract.capabilities) {
    if (!CAPABILITIES.includes(capability)) out.push('能力标签「' + capability + '」不在词表里，可选：' + CAPABILITIES.join(' / ') + '。');
  }
  if (!contract.deliverable) out.push('交付物不能为空：写清它要交什么形态的东西。');
  if (!contract.acceptance) out.push('验收标准不能为空：写清做到什么算完成。');
  // 权限必须和可写范围一致：只读不能有可写范围，可写必须有可写范围。
  if (permission === 'contract' && contract.write.length) out.push('契约给了可写范围，但执行权限是只读：请把权限改成可写，或清空可写范围。');
  if (permission === 'agent' && !contract.write.length) out.push('执行权限是可写，但契约没有可写范围：请给出可写范围，或把权限改成只读。');
  if (permission === 'contract') {
    const writes = contract.capabilities.filter(capability => WRITE_CAPABILITIES.includes(capability));
    if (writes.length) out.push('契约要求「' + writes.join('、') + '」，但执行权限是只读：请把权限改成可写，或去掉这些能力。');
  }
  return [...new Set(out)];
}
const contractProblem = (contract, options) => contractProblems(contract, options)[0] || '';
// 契约决定宿主级只读/可写：有可写范围才给可写，否则只读。
function suggestPermission(contract) {
  if (!contract) return 'agent';
  return contract.write.length > 0 ? 'agent' : 'contract';
}
// 进 Bot 的系统提示：边界与交付要求。
function contractSection(bot) {
  const contract = bot && bot.contract;
  if (!contract) return '';
  const lines = ['契约（必须遵守；做不到就先说明原因并停下，不要绕过）：'];
  if (bot.workDir) lines.push('工作目录：' + bot.workDir);
  lines.push('可读范围：' + contract.read.join('、'));
  lines.push('可写范围：' + (contract.write.length ? contract.write.join('、') : '无（不要修改用户仓库里的任何文件）'));
  if (contract.deny.length) lines.push('禁止：' + contract.deny.join('；'));
  lines.push('交付物：' + contract.deliverable);
  lines.push('验收标准：' + contract.acceptance);
  return lines.join('\n') + '\n';
}
// 进规划回合的分派档案：群管理员按"能碰哪些路径 / 属于哪类工作 / 交付什么"选人。
function dispatchProfile(bot, fallbackWorkDir = '') {
  const base = { id: bot.id, name: bot.name, role: bot.roleLabel || bot.role, workDir: bot.workDir || fallbackWorkDir || '' };
  const contract = bot.contract;
  if (!contract) return { ...base, instructions: clip(bot.instructions, 200), contract: false };
  return {
    ...base,
    capabilities: contract.capabilities,
    read: contract.read,
    write: contract.write,
    deny: contract.deny,
    deliverable: contract.deliverable,
    acceptance: contract.acceptance,
    contract: true
  };
}
// 草案卡片的正文：让用户在确认前看到完整边界与交付要求。
function draftText({ name, roleLabel, instructions, workDir, permission, contract, creating }) {
  const lines = [];
  if (name) lines.push((creating ? '新 Bot：' : 'Bot：') + name + (roleLabel ? '（' + roleLabel + '）' : ''));
  if (instructions) lines.push('职责：' + instructions);
  if (workDir) lines.push('工作目录：' + workDir);
  lines.push('执行权限：' + (permission === 'contract' ? '只读（禁止修改文件）' : '可写'));
  lines.push('可读范围：' + contract.read.join('、'));
  lines.push('可写范围：' + (contract.write.length ? contract.write.join('、') : '无（不修改用户仓库）'));
  if (contract.deny.length) lines.push('禁止：' + contract.deny.join('；'));
  if (contract.capabilities.length) lines.push('能力标签：' + contract.capabilities.join('、'));
  lines.push('交付物：' + contract.deliverable);
  lines.push('验收标准：' + contract.acceptance);
  lines.push('确认后才会生效；选「我要改」或直接写修改意见，会让管理员重新给一份草案。');
  return lines.join('\n');
}
module.exports = { CAPABILITIES, WRITE_CAPABILITIES, WHOLE, normalizeContract, contractProblems, contractProblem, suggestPermission, contractSection, dispatchProfile, draftText };
