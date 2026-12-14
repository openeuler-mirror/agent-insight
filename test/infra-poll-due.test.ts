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
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { pollDue } from '@/lib/infra/poller';
import { ensureSource, latestSamples } from '@/lib/infra/store';
import { withCoreInfraRequest } from '@/lib/storage-core/infra';
import { startIsolatedControlCore } from './helpers/isolated-control-core';

const FIXTURE = readFileSync(join(import.meta.dirname, 'fixtures', 'vllm-metrics-sample.txt'), 'utf8');
const fakeFetch = (() => (async () => ({ ok: true, status: 200, text: async () => FIXTURE })) as unknown as typeof fetch)();

test('pollDue 按每源 scrapeIntervalMs 控制节奏', async context => {
  const owner = 'infra-poll-due';
  const core = await startIsolatedControlCore([owner], { worker: true });
  context.after(core.dispose);
  const endpoint = 'http://test-due.local:9997';
  const response = await withCoreInfraRequest(core.request(owner), async () => {
    const src = await ensureSource({ endpoint, scrapeUrl: `${endpoint}/metrics`, kind: 'pull', scrapeIntervalMs: 10000 });
    const t = 1_000_000_000;
    // 第一次：到点（last=0）→ 拉
    let r = await pollDue({ nowMs: t, fetchImpl: fakeFetch, endpoints: [endpoint] });
    assert.equal(r.polled, 1);
    assert.equal(r.skipped, 0);

    // 5s 后：未到 10s 间隔 → 跳过
    r = await pollDue({ nowMs: t + 5000, fetchImpl: fakeFetch, endpoints: [endpoint] });
    assert.equal(r.polled, 0);
    assert.equal(r.skipped, 1);

    // 11s 后：到点 → 再拉
    r = await pollDue({ nowMs: t + 11000, fetchImpl: fakeFetch, endpoints: [endpoint] });
    assert.equal(r.polled, 1);

    const samples = await latestSamples(src.id, 10);
    assert.equal(samples.length, 2, '应只在两次到点时落了 2 条');
    return new Response(null, { status: 204 });
  });
  assert.equal(response.status, 204, await response.text());
});
