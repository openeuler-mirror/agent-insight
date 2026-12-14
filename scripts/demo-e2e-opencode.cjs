#!/usr/bin/env node
'use strict';

/**
 * 用 OpenCode 替身跑通真实客户端执行链路：
 * runExperimentCase -> 事件通道 -> 工作区补丁 -> 验收。
 * 不调用真实模型，只验证宿主链路与结果格式。
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { runDemoStep } = require('./demo-executor.cjs');

const ROOT = path.resolve(__dirname, '..');
const EXAMPLE = path.join(ROOT, 'examples', 'coding-demo');
const FAKE = path.join(ROOT, 'test', 'e2e', 'fixtures', 'demo', 'fake-opencode.cjs');

function prepareFixtures(base) {
  const fixtures = path.join(base, 'fixtures');
  fs.mkdirSync(path.join(fixtures, 'round1'), { recursive: true });
  fs.mkdirSync(path.join(fixtures, 'reference'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'test', 'e2e', 'fixtures', 'demo', 'round1', 'src'), path.join(fixtures, 'round1', 'src'), { recursive: true });
  fs.cpSync(path.join(EXAMPLE, 'fixtures', 'reference', 'src'), path.join(fixtures, 'reference', 'src'), { recursive: true });
  return fixtures;
}

function prepareBinary(base) {
  const bin = path.join(base, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const wrapper = path.join(bin, 'opencode');
  fs.writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 });
  return bin;
}

function skillFiles(version) {
  const dir = path.join(EXAMPLE, 'skills', 'patchCodingAgent', version === 1 ? 'v1' : 'v2');
  return [{ path: 'SKILL.md', content: fs.readFileSync(path.join(dir, 'SKILL.md')) }];
}

async function main() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-e2e-opencode-'));
  const fixtures = prepareFixtures(base);
  const bin = prepareBinary(base);
  const originalEnv = { ...process.env };
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
  process.env.DEMO_FAKE_FIXTURES = fixtures;
  process.env.DEMO_OPENCODE_MODEL = 'fake/fake-model';
  process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
    provider: {
      fake: {
        options: { baseURL: 'http://127.0.0.1:9/v1', apiKey: 'test-key' },
        models: { 'fake-model': { name: 'Fake Model' } },
      },
    },
  });
  const cfg = {
    workspaceBase: path.join(base, 'client'),
    insightBaseUrl: 'http://127.0.0.1:9',
    deviceCredential: 'fake-device-credential',
    clientId: 'client_fake',
  };
  const deps = { assetsDir: EXAMPLE, fetchArtifact: async (_cfg, payload) => skillFiles(payload.skillVersion) };
  try {
    const baseline = await runDemoStep({
      cfg,
      deps,
      payload: { sessionId: 'demo_oc', scenario: 'coding', step: 'baseline', runId: 'run_baseline', assetsVersion: 'coding-v1' },
    });
    assert.equal(baseline.acceptance.failedCount, 4);

    const round1 = await runDemoStep({
      cfg,
      deps,
      payload: { sessionId: 'demo_oc', scenario: 'coding', step: 'round1', runId: 'run_round1', skillName: 'patchCodingAgent', skillVersion: 1, assetsVersion: 'coding-v1' },
    });
    assert.match(String(round1.taskId), /^ses_fake_/, '应从 OpenCode 事件通道拿到会话 ID');
    assert.equal(round1.acceptance.symptomIds.length, 2);
    assert.deepEqual(round1.acceptance.regressions, ['S0_TOTAL_INVARIANTS']);

    const round2 = await runDemoStep({
      cfg,
      deps,
      payload: { sessionId: 'demo_oc', scenario: 'coding', step: 'round2', runId: 'run_round2', skillName: 'patchCodingAgent', skillVersion: 2, assetsVersion: 'coding-v1' },
    });
    assert.equal(round2.acceptance.passed, true);
    assert.deepEqual(round2.acceptance.regressions, []);

    console.log(JSON.stringify({
      ok: true,
      round1: { taskId: round1.taskId, symptoms: round1.acceptance.symptomIds, regressions: round1.acceptance.regressions, timings: round1.timings },
      round2: { taskId: round2.taskId, passed: round2.acceptance.passed, timings: round2.timings },
    }, null, 2));
  } finally {
    process.env = originalEnv;
    fs.rmSync(base, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error.stack || error.message);
  process.exit(1);
});
