#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { runDemoStep } = require('./demo-executor.cjs');

const ROOT = path.resolve(__dirname, '..');
const EXAMPLE = path.join(ROOT, 'examples', 'coding-demo');
const ROUND1_FIX = path.join(ROOT, 'test', 'e2e', 'fixtures', 'demo', 'round1', 'src');
const REFERENCE_FIX = path.join(EXAMPLE, 'fixtures', 'reference', 'src');

function readSkillDir(version) {
  const dir = path.join(EXAMPLE, 'skills', 'patchCodingAgent', version === 1 ? 'v1' : 'v2');
  return [{ path: 'SKILL.md', content: fs.readFileSync(path.join(dir, 'SKILL.md')) }];
}

function applyPatch(workspace, source) {
  for (const name of fs.readdirSync(source)) {
    fs.copyFileSync(path.join(source, name), path.join(workspace, 'src', name));
  }
}

async function main() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-e2e-'));
  const cfg = {
    workspaceBase: path.join(base, 'client'),
    insightBaseUrl: 'http://127.0.0.1:9',
    deviceCredential: 'fake-device-credential',
    clientId: 'client_fake',
  };
  const deps = {
    assetsDir: EXAMPLE,
    fetchArtifact: async (_cfg, payload) => readSkillDir(payload.skillVersion),
    runAgent: async (_cfg, input) => {
      const step = input.runId === 'run_round1' ? 'round1' : 'round2';
      applyPatch(input.workspace, step === 'round1' ? ROUND1_FIX : REFERENCE_FIX);
      assert.ok(fs.existsSync(path.join(input.workspace, '.opencode', 'skills', 'patchCodingAgent', 'SKILL.md')), 'Skill 文件应写入工作区');
      return { traceId: `ses_fake_${step}`, exitCode: 0 };
    },
  };
  try {
    const baseline = await runDemoStep({
      cfg,
      deps,
      payload: { sessionId: 'demo_e2e', scenario: 'coding', step: 'baseline', runId: 'run_baseline', assetsVersion: 'coding-v1' },
    });
    assert.equal(baseline.acceptance.passed, false);
    assert.equal(baseline.acceptance.failedCount, 4, '初始应有 4 个业务症状');
    assert.equal(baseline.taskId, null);

    const round1 = await runDemoStep({
      cfg,
      deps,
      payload: { sessionId: 'demo_e2e', scenario: 'coding', step: 'round1', runId: 'run_round1', skillName: 'patchCodingAgent', skillVersion: 1, assetsVersion: 'coding-v1' },
    });
    assert.equal(round1.taskId, 'ses_fake_round1');
    assert.equal(round1.acceptance.symptomIds.length, 2, 'v1 后应剩 2 个业务症状');
    assert.deepEqual(round1.acceptance.regressions, ['S0_TOTAL_INVARIANTS'], 'v1 应引入 1 个回归');

    const round2 = await runDemoStep({
      cfg,
      deps,
      payload: { sessionId: 'demo_e2e', scenario: 'coding', step: 'round2', runId: 'run_round2', skillName: 'patchCodingAgent', skillVersion: 2, assetsVersion: 'coding-v1' },
    });
    assert.equal(round2.acceptance.passed, true, 'v2 后验收应通过');
    assert.equal(round2.acceptance.failedCount, 0);
    assert.deepEqual(round2.acceptance.regressions, []);
    assert.equal(round2.workspaceInit, 'resumed', '第 2 轮应接着第 1 轮的工作区');

    const verify = await runDemoStep({
      cfg,
      deps,
      payload: { sessionId: 'demo_e2e', scenario: 'coding', step: 'verify', runId: 'run_verify', assetsVersion: 'coding-v1' },
    });
    assert.equal(verify.acceptance.passed, true);

    const cached = await runDemoStep({
      cfg,
      deps: { ...deps, runAgent: async () => { throw new Error('不应重复执行 Agent'); } },
      payload: { sessionId: 'demo_e2e', scenario: 'coding', step: 'round1', runId: 'run_round1', skillName: 'patchCodingAgent', skillVersion: 1, assetsVersion: 'coding-v1' },
    });
    assert.equal(cached.acceptance.regressions.length, 1, '重复命令应返回缓存结果');

    console.log(JSON.stringify({
      ok: true,
      baseline: { failedCount: baseline.acceptance.failedCount, symptomIds: baseline.acceptance.symptomIds },
      round1: { taskId: round1.taskId, failedCount: round1.acceptance.failedCount, regressions: round1.acceptance.regressions },
      round2: { taskId: round2.taskId, passed: round2.acceptance.passed },
      verify: { passed: verify.acceptance.passed },
    }, null, 2));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error.stack || error.message);
  process.exit(1);
});
