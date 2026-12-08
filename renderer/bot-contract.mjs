// 与 src/bot-contract.js 同一套规则：renderer 不能 require CJS，所以这里放一份镜像。
// tests/bot-contract.cjs 会逐条比对两边的校验结果，改规则时两边一起改。
export const CAPABILITIES = ['读代码', '定位问题', '写代码', '跑测试', '写文档', '评审', '调研'];
export const WRITE_CAPABILITIES = ['写代码', '跑测试'];
export const WHOLE = '整个工作目录';
const MAX_ITEMS = 12, MAX_PATH = 200, MAX_TEXT = 2000;
const text = (value, max = MAX_TEXT) => String(value ?? '').trim().slice(0, max);
function items(value, max = MAX_ITEMS) {
  const source = Array.isArray(value) ? value : String(value ?? '').split(/[\n,，、;；]+/);
  return [...new Set(source.map(entry => text(entry, MAX_PATH)).filter(Boolean))].slice(0, max);
}
const normalizePath = value => String(value).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '').trim();
const isPathRule = value => /[*/]/.test(value) || /\.[A-Za-z0-9]{1,8}$/.test(value);
function covers(outer, inner) {
  const o = normalizePath(outer), i = normalizePath(inner);
  if (o === i || o === '**' || o === '*' || o === WHOLE) return true;
  const ob = o.endsWith('/**') ? o.slice(0, -3) : o, ib = i.endsWith('/**') ? i.slice(0, -3) : i;
  if (!ob || ob.includes('*')) return false;
  return ib === ob || ib.startsWith(ob + '/');
}
export function normalizeContract(raw) {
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
export function contractProblems(contract, { workDir = '', permission = 'agent' } = {}) {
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
export function suggestPermission(contract) {
  if (!contract) return 'agent';
  return contract.write.length > 0 ? 'agent' : 'contract';
}
