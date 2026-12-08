'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const root = path.resolve(__dirname, '..');
const { CAPABILITIES, WHOLE, normalizeContract, contractProblems, suggestPermission, contractSection, dispatchProfile } = require(root + '/src/bot-contract');
const base = { read: ['src/**'], write: ['src/api/**'], deny: [], capabilities: ['写代码'], deliverable: '接口改动说明', acceptance: '构建通过且接口可调用' };
const withDir = { workDir: 'D:/git/demo', permission: 'agent' };

test('normalizeContract 去掉空项、重复项并接受字符串写法', () => {
  const contract = normalizeContract({ scope: { read: 'src/**，docs/**\n src/**', write: 'src/api/**' }, deny: '不要动数据库脚本', capabilities: '写代码、跑测试', deliverable: '  改动说明 ', acceptance: '测试通过' });
  assert.deepEqual(contract.read, ['src/**', 'docs/**']);
  assert.deepEqual(contract.write, ['src/api/**']);
  assert.deepEqual(contract.deny, ['不要动数据库脚本']);
  assert.deepEqual(contract.capabilities, ['写代码', '跑测试']);
  assert.equal(contract.deliverable, '改动说明');
});

test('一份完整的契约没有校验问题', () => {
  assert.deepEqual(contractProblems(normalizeContract(base), withDir), []);
});

test('可读范围为空会被拦下，并给出可执行的下一步', () => {
  const problems = contractProblems(normalizeContract({ ...base, read: [] }), withDir);
  assert.equal(problems.length, 1);
  assert.match(problems[0], new RegExp(WHOLE));
});

test('可写范围必须是可读范围的子集', () => {
  const problems = contractProblems(normalizeContract({ ...base, write: ['tests/**'] }), withDir);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /不在可读范围内/);
});

test('写「整个工作目录」时任何可写范围都被覆盖', () => {
  assert.deepEqual(contractProblems(normalizeContract({ ...base, read: [WHOLE], write: ['anything/**'] }), withDir), []);
});

test('路径型禁止项与可写范围相交会被拦下，行为禁令不会', () => {
  const clash = contractProblems(normalizeContract({ ...base, deny: ['src/api/**'] }), withDir);
  assert.equal(clash.length, 1);
  assert.match(clash[0], /相交/);
  assert.deepEqual(contractProblems(normalizeContract({ ...base, deny: ['不要修改生产配置'] }), withDir), []);
});

test('能力标签可选，填了必须在词表内', () => {
  assert.deepEqual(contractProblems(normalizeContract({ ...base, capabilities: [] }), withDir), []);
  const unknown = contractProblems(normalizeContract({ ...base, capabilities: ['写前端'] }), withDir);
  assert.equal(unknown.length, 1);
  for (const capability of CAPABILITIES) assert.match(unknown[0], new RegExp(capability));
});

test('交付物与验收标准不能为空', () => {
  assert.equal(contractProblems(normalizeContract({ ...base, deliverable: '  ' }), withDir).length, 1);
  assert.equal(contractProblems(normalizeContract({ ...base, acceptance: '' }), withDir).length, 1);
});

test('没有工作目录的契约不可交付', () => {
  assert.match(contractProblems(normalizeContract(base), { workDir: '', permission: 'agent' })[0], /工作目录/);
});

test('只读权限与写能力、写入范围冲突会被拦下', () => {
  const problems = contractProblems(normalizeContract(base), { workDir: 'D:/git/demo', permission: 'contract' });
  assert.equal(problems.length, 2);
  assert.ok(problems.every(problem => /只读/.test(problem)));
});

test('权限建议：需要写代码或跑测试才给可写', () => {
  assert.equal(suggestPermission(normalizeContract(base)), 'agent');
  assert.equal(suggestPermission(normalizeContract({ ...base, write: [], capabilities: ['读代码', '评审'] })), 'contract');
  assert.equal(suggestPermission(null), 'agent');
});

test('契约段落写明边界与交付要求；没有契约时为空', () => {
  const section = contractSection({ workDir: 'D:/git/demo', contract: normalizeContract({ ...base, deny: ['不要动数据库脚本'] }) });
  assert.match(section, /可读范围：src\/\*\*/);
  assert.match(section, /可写范围：src\/api\/\*\*/);
  assert.match(section, /禁止：不要动数据库脚本/);
  assert.match(section, /交付物：接口改动说明/);
  assert.match(section, /验收标准：构建通过且接口可调用/);
  assert.equal(contractSection({ workDir: 'D:/git/demo' }), '');
});

test('空可写范围在提示里明确写成"不修改用户仓库"', () => {
  const section = contractSection({ workDir: 'D:/git/demo', contract: normalizeContract({ ...base, write: [], capabilities: ['读代码'] }) });
  assert.match(section, /不要修改用户仓库/);
});

test('分派档案：有契约给结构化档案，没有契约退回职责描述', () => {
  const withContract = dispatchProfile({ id: 'b1', name: '后端', roleLabel: '后端开发', instructions: '很长很长', contract: normalizeContract(base) });
  assert.equal(withContract.contract, true);
  assert.deepEqual(withContract.capabilities, ['写代码']);
  assert.equal(withContract.instructions, undefined);
  const without = dispatchProfile({ id: 'b2', name: '旧助手', role: 'Worker', instructions: '负责后端开发' });
  assert.equal(without.contract, false);
  assert.equal(without.instructions, '负责后端开发');
});

test('normalizeContract 拒绝非对象', () => {
  assert.throws(() => normalizeContract('契约'), /必须是一个对象/);
  assert.equal(normalizeContract(null), null);
});

test('renderer 镜像与后端规则逐条一致', async () => {
  const { pathToFileURL } = require('node:url');
  const ui = await import(pathToFileURL(path.join(root, 'renderer/bot-contract.mjs')).href);
  assert.deepEqual(ui.CAPABILITIES, CAPABILITIES);
  const cases = [base, { ...base, read: [] }, { ...base, write: ['tests/**'] }, { ...base, deny: ['src/api/**'] }, { ...base, deny: ['不要动数据库脚本'] }, { ...base, capabilities: [] }, { ...base, capabilities: ['写前端'] }, { ...base, deliverable: '' }, { ...base, acceptance: '' }, { ...base, read: [WHOLE], write: ['anything/**'] }];
  for (const raw of cases) {
    assert.deepEqual(ui.contractProblems(ui.normalizeContract(raw), withDir), contractProblems(normalizeContract(raw), withDir), JSON.stringify(raw));
    assert.equal(ui.suggestPermission(ui.normalizeContract(raw)), suggestPermission(normalizeContract(raw)), JSON.stringify(raw));
  }
  assert.deepEqual(ui.contractProblems(ui.normalizeContract(base), { workDir: '', permission: 'agent' }), contractProblems(normalizeContract(base), { workDir: '', permission: 'agent' }));
  assert.deepEqual(ui.contractProblems(ui.normalizeContract(base), { workDir: 'D:/git/demo', permission: 'contract' }), contractProblems(normalizeContract(base), { workDir: 'D:/git/demo', permission: 'contract' }));
});
