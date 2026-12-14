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
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';

import { countSessionsForEndpoint, listSessionsForEndpoint } from '@/lib/infra/sessions';
import { withCoreInfraRequest } from '@/lib/storage-core/infra';
import { startIsolatedControlCore } from './helpers/isolated-control-core';

const ENDPOINT = 'http://test-infra-sessions.local:8000';
const OTHER = 'http://test-infra-sessions-other.local:8000';
const OWNER = 'infra-owner';
const BASE = 1_700_000_000_000;

let core: Awaited<ReturnType<typeof startIsolatedControlCore>>;
test.before(async () => { core = await startIsolatedControlCore([OWNER], { worker: true }); });
test.after(async () => { await core?.dispose(); });

async function withSessions(check: () => Promise<void>) {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const response = await withCoreInfraRequest(core.request(OWNER), async () => {
      try {
        await check();
        return new Response(null, { status: 204 });
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ANALYTICS_INDEXING') {
          return Response.json({ code: error.code }, { status: 503 });
        }
        throw error;
      }
    });
    if (response.status === 204) return;
    const body = await response.json();
    assert.equal(body.code, 'ANALYTICS_INDEXING', JSON.stringify(body));
    assert.ok(Date.now() < deadline, 'Storage Core analytics indexing timed out');
    await delay(100);
  }
}

// 用绝对时刻造 execution，窗口查询应只命中本 endpoint、且在 [from,to] 内的，按时间降序（最近优先）。
test('listSessionsForEndpoint：按 endpoint + 时间窗过滤并降序返回', async () => {
  await core.importTrace(OWNER, { id: 'se-1', endpoint: ENDPOINT, timestamp: new Date(BASE + 1000).toISOString(), latency: 1200, model: 'M', outputTokens: 50, agentName: 'A' });
  await core.importTrace(OWNER, { id: 'se-2', endpoint: ENDPOINT, timestamp: new Date(BASE + 3000).toISOString(), latency: 800, model: 'M', outputTokens: 30, agentName: 'B' });
  await core.importTrace(OWNER, { id: 'se-out', endpoint: ENDPOINT, timestamp: new Date(BASE + 99_000).toISOString(), latency: 100, model: 'M' });
  await core.importTrace(OWNER, { id: 'se-other', endpoint: OTHER, timestamp: new Date(BASE + 2000).toISOString(), latency: 100, model: 'M' });

  await withSessions(async () => {
    const rows = await listSessionsForEndpoint(ENDPOINT, BASE, BASE + 5000);
    assert.equal(rows.length, 2, '只命中本 endpoint 窗口内两条');
    assert.deepEqual(rows.map(r => r.id), ['se-2', 'se-1'], '按时间降序（最近优先）');
    assert.equal(rows[0].latencyMs, 800);
    assert.equal(rows[0].agentName, 'B');
    assert.equal(typeof rows[0].tsMs, 'number');

    assert.equal(await countSessionsForEndpoint(ENDPOINT, BASE, BASE + 5000), 2, 'count 与窗口一致');
  });
});

test('listSessionsForEndpoint：分页 offset/limit', async () => {
  const from = BASE + 200_000;
  for (let i = 0; i < 5; i++) {
    await core.importTrace(OWNER, { id: `pg-${i}`, endpoint: ENDPOINT, timestamp: new Date(from + i * 1000).toISOString(), model: 'M' });
  }
  await withSessions(async () => {
    assert.equal(await countSessionsForEndpoint(ENDPOINT, from, from + 10_000), 5);
    const p1 = await listSessionsForEndpoint(ENDPOINT, from, from + 10_000, { limit: 2, offset: 0 });
    const p2 = await listSessionsForEndpoint(ENDPOINT, from, from + 10_000, { limit: 2, offset: 2 });
    assert.deepEqual(p1.map(r => r.id), ['pg-4', 'pg-3'], '第一页=最近两条');
    assert.deepEqual(p2.map(r => r.id), ['pg-2', 'pg-1'], '第二页');
    assert.equal(p1.length, 2);
  });
});

test('listSessionsForEndpoint：无 endpoint / 空窗口返回空', async () => {
  assert.deepEqual(await listSessionsForEndpoint('', 0, 1), []);
  assert.equal(await countSessionsForEndpoint('', 0, 1), 0);
});
