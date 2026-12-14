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
import { PATCH } from '@/app/api/experiments/[id]/route';
import { requireCoreExperimentContext, withCoreExperiments } from '@/lib/storage-core/experiments';
import { startIsolatedControlCore } from './helpers/isolated-control-core';

const owner = 'rename-owner';
const otherUser = 'other-user';
let core: Awaited<ReturnType<typeof startIsolatedControlCore>>;

test.before(async () => { core = await startIsolatedControlCore([owner, otherUser]); });
test.after(async () => { await core?.dispose(); });

function experimentRpc(action: string, payload: Record<string, unknown>) {
  return withCoreExperiments(core.request(owner), () => requireCoreExperimentContext().rpc(action, payload));
}

function patchRequest(id: string, user: string, body: Record<string, unknown>): Request {
  return new Request(`http://localhost/api/experiments/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', authorization: `Bearer ${core.tokens[user]}` },
    body: JSON.stringify({ user, ...body }),
  });
}

test('重命名拒绝空名称、超长名称、非字符串名称及混合更新', async () => {
  const id = 'exp-rename';
  await experimentRpc('create', { experiment: { id, name: '原名称' } });
  for (const body of [{ name: '   ' }, { name: 'x'.repeat(121) }, { name: null }, { name: 123 }, { name: '新名称', watchMode: false }]) {
    const response = await PATCH(
      patchRequest(id, owner, body),
      { params: Promise.resolve({ id }) },
    );
    assert.equal(response.status, 400);
  }
});

test('普通与 Skill 实验只允许所属用户重命名', async () => {
  for (const scope of ['', 'skill-workbench']) {
    const id = `rename-${scope || 'global'}`;
    await experimentRpc('create', { experiment: { id, name: '原名称', scope } });
    const context = { params: Promise.resolve({ id }) };
    const denied = await PATCH(patchRequest(id, otherUser, { name: '无权修改' }), context);
    assert.equal(denied.status, 404);

    const response = await PATCH(patchRequest(id, owner, { name: '  新名称  ' }), context);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { success: true, name: '新名称' });
    const stored = await experimentRpc('read', { experiment_id: id }) as { experiment: { name: string } };
    assert.equal(stored.experiment.name, '新名称');
  }

  const deletedId = 'rename-deleted';
  await experimentRpc('create', { experiment: { id: deletedId, name: '已删除' } });
  await experimentRpc('remove', { experiment_id: deletedId });
  const deletedResponse = await PATCH(
    patchRequest(deletedId, owner, { name: '不应改名' }),
    { params: Promise.resolve({ id: deletedId }) },
  );
  assert.equal(deletedResponse.status, 404);
});
