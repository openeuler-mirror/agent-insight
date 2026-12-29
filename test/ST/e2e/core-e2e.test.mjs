import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gradingCases } from '../../support/core-e2e/ci-failure-summary.mjs';
import { createCoreSuite } from '../../support/core-e2e/harness.mjs';

const cases = {
  '001': '账号登录、模型配置与客户端接入',
  '002': 'OpenCode 执行与 Trace 采集展示',
  '003': 'Skill 生成、数据集评测、优化发布',
  '004': '已有 Trace 评测、诊断、Skill 优化',
  '005': '故障注入、检测拦截、同客户端恢复',
};
const selection = process.env.CORE_E2E_CASES;
const selected = selection === 'all' ? Object.keys(cases) : selection?.split(',');
if (selected) assert.ok(selected.every(id => Object.hasOwn(cases, id)), 'Use CORE_E2E_CASES=all or select case numbers');

test('核心功能端到端回归', {
  timeout: 40 * 60_000,
  skip: !selected && 'Set CORE_E2E_CASES=all to run the browser and native OpenCode scenarios.',
}, async t => {
  const execute = await createCoreSuite(t);
  for (const id of [...new Set(selected)]) {
    // Allow a cold image pull and a real grading Trial in addition to the browser scenario.
    const timeout = (gradingCases.has(id) ? 10 : 5) * 60_000;
    await t.test(id + ' ' + cases[id], { timeout }, async () => {
      const scenario = await import('./core-e2e-' + id + '.mjs');
      await execute(id, scenario['scenario' + id]);
    });
  }
});
