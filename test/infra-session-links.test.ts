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

import { groupSessionInfraTargets, getSessionLinks, setSessionLinks } from '@/lib/infra/sessions';
import { ensureCoreInfraSource, withCoreInfraRequest } from '@/lib/storage-core/infra';
import { startIsolatedControlCore } from './helpers/isolated-control-core';

// --- 纯函数：按 (endpoint, model) 归并窗口 ---
test('groupSessionInfraTargets：按 (endpoint,model) 归并，窗口取组内 min/max，丢弃无 endpoint', () => {
  const targets = groupSessionInfraTargets([
    { endpoint: 'http://a:8000', model: 'Qwen', startMs: 100, endMs: 200 },
    { endpoint: 'http://a:8000', model: 'Qwen', startMs: 300, endMs: 500 }, // 同组 → 合并窗口
    { endpoint: 'http://a:8000', model: 'Llama', startMs: 150, endMs: 250 }, // 同源不同模型 → 另一组
    { endpoint: 'http://b:8000', model: 'Qwen', startMs: 120, endMs: 130 }, // 另一源
    { endpoint: null, model: 'X', startMs: 0, endMs: 9 }, // 无 endpoint → 丢弃
  ]);
  assert.equal(targets.length, 3, '三个 (endpoint,model) 组');
  const aQwen = targets.find(t => t.endpoint === 'http://a:8000' && t.model === 'Qwen');
  assert.ok(aQwen);
  assert.equal(aQwen.startMs, 100, '窗口起=组内最早');
  assert.equal(aQwen.endMs, 500, '窗口止=组内最晚');
  assert.ok(targets.some(t => t.endpoint === 'http://a:8000' && t.model === 'Llama'));
  assert.ok(targets.some(t => t.endpoint === 'http://b:8000' && t.model === 'Qwen'));
});

test('groupSessionInfraTargets：空输入返回空', () => {
  assert.deepEqual(groupSessionInfraTargets([]), []);
});

// --- DB：人工覆盖集合的读写（按 rootExecutionId 覆盖） ---
test('get/setSessionLinks：按 root 覆盖式保存与读取', async (t) => {
  const core = await startIsolatedControlCore(['infra-owner'], { worker: true });
  t.after(core.dispose);
  const root = 'test-root-links';
  await core.importTrace('infra-owner', { id: root });
  const response = await withCoreInfraRequest(core.request('infra-owner'), async () => {
    const ids: string[] = [];
    for (const name of ['s1', 's2', 's3']) {
      const endpoint = `http://${name}.example.test:8000`;
      ids.push((await ensureCoreInfraSource({ endpoint, scrapeUrl: `${endpoint}/metrics` })).id);
    }
    assert.deepEqual(await getSessionLinks(root), [], '初始为空');

    await setSessionLinks(root, [{ sourceId: ids[0], model: 'Qwen' }, { sourceId: ids[1], model: null }]);
    let links = await getSessionLinks(root);
    assert.equal(links.length, 2);
    assert.ok(links.some(l => l.sourceId === ids[0] && l.model === 'Qwen'));
    assert.ok(links.some(l => l.sourceId === ids[1] && l.model === null));

    // 覆盖：再次 set 用新集合整体替换
    await setSessionLinks(root, [{ sourceId: ids[2], model: 'Llama' }]);
    links = await getSessionLinks(root);
    assert.equal(links.length, 1);
    assert.equal(links[0].sourceId, ids[2]);

    // 清空
    await setSessionLinks(root, []);
    assert.deepEqual(await getSessionLinks(root), []);
    return new Response(null, { status: 204 });
  });
  assert.equal(response.status, 204, await response.text());
});
