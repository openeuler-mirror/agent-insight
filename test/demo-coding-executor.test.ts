/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = process.cwd();
const EXAMPLE = path.join(ROOT, 'examples', 'coding-demo');

async function executor() {
  return await import('../scripts/demo-executor.cjs') as unknown as {
    runDemoStep(input: unknown): Promise<{
      taskId: string | null;
      workspaceInit: string;
      acceptance: { passed: boolean; failedCount: number; symptomIds: string[]; regressions: string[] };
    }>;
  };
}

function skillFiles(version: number) {
  const dir = path.join(EXAMPLE, 'skills', 'patchCodingAgent', version === 1 ? 'v1' : 'v2');
  return [{ path: 'SKILL.md', content: fs.readFileSync(path.join(dir, 'SKILL.md')) }];
}

test('客户端执行器跑通复现、两轮修复与验收', async () => {
  const { runDemoStep } = await executor();
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-executor-test-'));
  const cfg = {
    workspaceBase: path.join(base, 'client'),
    insightBaseUrl: 'http://127.0.0.1:9',
    deviceCredential: 'fake',
    clientId: 'client_fake',
  };
  const round1Fix = path.join(ROOT, 'test', 'e2e', 'fixtures', 'demo', 'round1', 'src');
  const referenceFix = path.join(EXAMPLE, 'fixtures', 'reference', 'src');
  const deps = {
    assetsDir: EXAMPLE,
    fetchArtifact: async (_cfg: unknown, payload: { skillVersion: number }) => skillFiles(payload.skillVersion),
    runAgent: async (_cfg: unknown, input: { workspace: string; runId: string }) => {
      const source = input.runId === 'run_round1' ? round1Fix : referenceFix;
      for (const name of fs.readdirSync(source)) {
        fs.copyFileSync(path.join(source, name), path.join(input.workspace, 'src', name));
      }
      assert.ok(fs.existsSync(path.join(input.workspace, '.opencode', 'skills', 'patchCodingAgent', 'SKILL.md')));
      return { traceId: input.runId === 'run_round1' ? 'ses_round1' : 'ses_round2' };
    },
  };
  try {
    const baseline = await runDemoStep({
      cfg, deps,
      payload: { sessionId: 'demo_test', scenario: 'coding', step: 'baseline', runId: 'run_baseline', assetsVersion: 'coding-v1' },
    });
    assert.equal(baseline.acceptance.failedCount, 4);
    assert.equal(baseline.taskId, null);

    const round1 = await runDemoStep({
      cfg, deps,
      payload: { sessionId: 'demo_test', scenario: 'coding', step: 'round1', runId: 'run_round1', skillName: 'patchCodingAgent', skillVersion: 1, assetsVersion: 'coding-v1' },
    });
    assert.equal(round1.taskId, 'ses_round1');
    assert.equal(round1.acceptance.symptomIds.length, 2);
    assert.deepEqual(round1.acceptance.regressions, ['S0_TOTAL_INVARIANTS']);

    const round2 = await runDemoStep({
      cfg, deps,
      payload: { sessionId: 'demo_test', scenario: 'coding', step: 'round2', runId: 'run_round2', skillName: 'patchCodingAgent', skillVersion: 2, assetsVersion: 'coding-v1' },
    });
    assert.equal(round2.acceptance.passed, true);
    assert.equal(round2.workspaceInit, 'resumed');
    assert.deepEqual(round2.acceptance.regressions, []);

    const cached = await runDemoStep({
      cfg,
      deps: { ...deps, runAgent: async () => { throw new Error('不应重复执行'); } },
      payload: { sessionId: 'demo_test', scenario: 'coding', step: 'round1', runId: 'run_round1', skillName: 'patchCodingAgent', skillVersion: 1, assetsVersion: 'coding-v1' },
    });
    assert.equal(cached.taskId, 'ses_round1');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('非法 payload 在执行器侧被拒绝', async () => {
  const { runDemoStep } = await executor();
  await assert.rejects(
    () => runDemoStep({ cfg: {}, payload: { sessionId: 'bad', scenario: 'coding', step: 'baseline', runId: 'run_x' } }),
    (error: unknown) => (error as { code?: string }).code === 'DEMO_PAYLOAD_INVALID',
  );
  await assert.rejects(
    () => runDemoStep({ cfg: {}, payload: { sessionId: 'demo_x', scenario: 'coding', step: 'baseline', runId: 'run_x', command: 'ls' } }),
    (error: unknown) => (error as { code?: string }).code === 'DEMO_PAYLOAD_INVALID',
  );
});
