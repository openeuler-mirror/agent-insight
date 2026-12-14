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
import test from 'node:test';

import { POST as appendExperimentCases } from '@/app/api/experiments/[id]/cases/route';
import { requireCoreExperimentContext, withCoreExperiments } from '@/lib/storage-core/experiments';
import { startIsolatedControlCore } from './helpers/isolated-control-core';

const owner = 'experiment-quantity';
let core: Awaited<ReturnType<typeof startIsolatedControlCore>>;

test.before(async () => { core = await startIsolatedControlCore([owner]); });
test.after(async () => { await core?.dispose(); });

async function createExperiment(): Promise<string> {
  return withCoreExperiments(core.request(owner), async () => {
    const { experiment } = await requireCoreExperimentContext().rpc('create', {
      experiment: { name: '实验数量边界测试', type: 'single' },
    }) as { experiment: { id: string } };
    return experiment.id;
  });
}

function caseCount(experimentId: string): Promise<number> {
  return withCoreExperiments(core.request(owner), async () => {
    const { experiment } = await requireCoreExperimentContext().rpc('read', {
      experiment_id: experimentId,
    }) as { experiment: { cases: unknown[] } };
    return experiment.cases.length;
  });
}

function appendRequest(experimentId: string, count: number): Promise<Response> {
  const cases = Array.from({ length: count }, (_, index) => ({
    input: `输入 ${index + 1}`,
    actualOutput: `输出 ${index + 1}`,
  }));
  return appendExperimentCases(
    new Request(`http://localhost/api/experiments/${experimentId}/cases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', authorization: `Bearer ${core.tokens[owner]}` },
      body: JSON.stringify({ user: owner, cases, autoRun: false }),
    }),
    { params: Promise.resolve({ id: experimentId }) },
  );
}

test('case 追加数量边界：200 条成功，201 条拒绝且不产生部分写入', async () => {
  const acceptedExperimentId = await createExperiment();
  const accepted = await appendRequest(acceptedExperimentId, 200);
  const acceptedBody = await accepted.json();

  assert.equal(accepted.status, 200, JSON.stringify(acceptedBody));
  assert.equal(acceptedBody.added, 200);
  assert.equal(acceptedBody.reused, 0);
  assert.equal(acceptedBody.evaluating, false);
  assert.equal(await caseCount(acceptedExperimentId), 200);

  const rejectedExperimentId = await createExperiment();
  const rejected = await appendRequest(rejectedExperimentId, 201);
  const rejectedBody = await rejected.json();

  assert.equal(rejected.status, 400);
  assert.match(rejectedBody.error, /一次最多追加 200 条 case/);
  assert.equal(await caseCount(rejectedExperimentId), 0);
});
