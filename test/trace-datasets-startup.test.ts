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
import { GET } from '@/app/api/agent-datasets/generation-options/route';
import { getTraceDatasetManager, startTraceDatasetManager, TraceDatasetManager } from '@/server/trace-datasets/manager';

test('Web startup leaves trace dataset generation to Storage Core', async t => {
  const start = t.mock.method(TraceDatasetManager.prototype, 'start', async () => {});
  assert.equal(startTraceDatasetManager(), undefined);
  await assert.rejects(getTraceDatasetManager(), { code: 'FEATURE_UNAVAILABLE' });
  assert.equal(start.mock.callCount(), 0);
});

test('generation options fail closed while Storage Core is unavailable and recover on the next request', async t => {
  const originalOrigin = process.env.AGENT_INSIGHT_STORAGE_CORE_URL;
  const originalIdentity = process.env.AGENT_INSIGHT_STORAGE_CORE_IDENTITY_FILE;
  t.after(() => {
    if (originalOrigin === undefined) delete process.env.AGENT_INSIGHT_STORAGE_CORE_URL;
    else process.env.AGENT_INSIGHT_STORAGE_CORE_URL = originalOrigin;
    if (originalIdentity === undefined) delete process.env.AGENT_INSIGHT_STORAGE_CORE_IDENTITY_FILE;
    else process.env.AGENT_INSIGHT_STORAGE_CORE_IDENTITY_FILE = originalIdentity;
  });
  const origin = 'http://127.0.0.1:4319';
  process.env.AGENT_INSIGHT_STORAGE_CORE_URL = origin;
  delete process.env.AGENT_INSIGHT_STORAGE_CORE_IDENTITY_FILE;

  const authorization = `Bearer api_${'T'.repeat(43)}`;
  const options = { platforms: [], agents: [] };
  let ready = false;
  const backend = t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    const url = new URL(input);
    assert.equal(url.origin, origin);
    assert.equal(new Headers(init.headers).get('authorization'), authorization);
    if (url.pathname === '/v1/auth/me') {
      return Response.json({ principal_id: 'alice', username: 'alice', workspace_id: 'w', workspaces: [{ workspace_id: 'w' }] });
    }
    assert.equal(url.pathname, '/v1/compat/datasets/generation');
    assert.equal(url.searchParams.get('workspace_id'), 'w');
    assert.equal(JSON.parse(String(init.body)).action, 'catalog');
    return ready ? Response.json({ value: options }) : Response.json({ error: 'Core unavailable' }, { status: 503 });
  });
  const request = () => new Request('http://localhost/api/agent-datasets/generation-options', { headers: { authorization } });

  const unavailable = await Promise.all([GET(request()), GET(request())]);
  for (const response of unavailable) {
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal((await response.json()).error.code, 'RESOURCE_UNAVAILABLE');
  }
  ready = true;
  const recovered = await GET(request());
  assert.equal(recovered.status, 200);
  assert.deepEqual(await recovered.json(), options);
  assert.equal(backend.mock.callCount(), 6);
});
