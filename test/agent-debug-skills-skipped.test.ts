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

import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';
import { startIsolatedControlCore } from './helpers/isolated-control-core';

test('Skills review skips missing prerequisites and preserves execution errors', async (t) => {
  const user = 'skills-review-user';
  const core = await startIsolatedControlCore([user], { worker: true });
  t.after(core.dispose);
  const { db } = await import('@/lib/storage/prisma');
  const loader = Module as unknown as { _load: (id: string, ...args: unknown[]) => unknown };
  const originalLoad = loader._load;
  const mockSdk = t.mock.method(loader, '_load', function (id: string, ...args: unknown[]) {
    if (id === '@opencode-ai/sdk') return { createOpencodeClient: () => assert.fail('No model is needed for these cases') };
    return originalLoad.call(loader, id, ...args);
  });
  const { handleCoreReport } = await import('@/lib/storage-core/report-handlers');
  const { parseSkillsAnalysisPayload } = await import('@/lib/engine/agent-debug/report-store');
  const url = 'http://localhost/api/observe/skills-analysis';

  for (const scenario of [
    { executionId: 'unlinked', skill: null, skipReason: 'no-skill-targets', oldError: '当前 trace 未关联可分析的 Skill' },
    { executionId: 'unregistered', skill: 'unregistered-skill', skipReason: 'missing-skill', oldError: 'Skills Hub 中未管理该 Skill：unregistered-skill，无法读取关键动作定义。' },
    { executionId: 'lookup-error', skill: 'lookup-error', skipReason: null, oldError: null },
  ]) {
    const { executionId, skill, skipReason, oldError } = scenario;
    const headers = core.request(user).headers;
    await core.importTrace(user, { id: executionId, skill: skill ?? undefined, framework: 'opencode' }, [
      { role: 'user', content: 'Review this execution' }, { role: 'assistant', content: 'Completed' },
    ]);
    if (!skipReason) {
      t.mock.method(db, 'findSkill', async () => { throw new Error('Skill lookup unavailable'); });
    }
    const completion = Promise.withResolvers<void>();
    const started = await handleCoreReport(new Request(url, { method: 'POST', headers, body: '{}' }), executionId, 'skills-analysis', {
      model: async () => ({ modelID: 'unneeded-model', baseURL: 'http://127.0.0.1:1', apiKey: 'unneeded' }),
      background: async action => {
        try { await action(); } finally { completion.resolve(); }
      },
    });
    assert.equal(started.status, 202, await started.clone().text());
    await completion.promise;
    const response = await handleCoreReport(new Request(url, { headers }), executionId, 'skills-analysis');
    assert.equal(response.status, 200, await response.clone().text());
    const result = await response.json();
    assert.equal(result.row.status, skipReason ? 'skipped' : 'failed');
    assert.equal(result.skillsAnalysis.status, result.row.status);
    assert.equal(result.skillsAnalysis.progress.events.at(-1).state, result.row.status);
    if (!skipReason) {
      assert.equal(result.skillsAnalysis.errorMessage, 'Skills 核验未完成，请重试。');
      continue;
    }
    assert.equal(result.skillsAnalysis.skipReason, skipReason);
    assert.equal(result.row.errorMessage, null);

    const restored = parseSkillsAnalysisPayload({ ...result.row, analysisJson: JSON.stringify({
      ...result.skillsAnalysis, status: 'failed', skipReason: undefined, errorMessage: oldError,
    }) });
    assert.equal(restored?.status, 'skipped');
    assert.equal(restored.errorMessage, null);
    assert.equal(restored.skipReason, skipReason);
    assert.equal(restored.progress, null);
  }
  mockSdk.mock.restore();
});
