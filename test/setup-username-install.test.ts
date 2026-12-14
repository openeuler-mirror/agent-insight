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

import { GET } from '@/app/api/ingest/setup/route';
import { createWebAccount, disableWebAccount, readWebAccount } from '@/lib/storage-core/web-accounts';
import { startIsolatedControlCore } from './helpers/isolated-control-core';

const suffix = `${Date.now()}-${process.pid}`;

let core: Awaited<ReturnType<typeof startIsolatedControlCore>>;
let adminKey: string;
let previousAdmins: string | undefined;

function setupRequest(query: string, platform: 'unix' | 'windows' = 'unix'): Request {
  return new Request(`http://localhost/api/ingest/setup?${query}`, {
    headers: { host: 'localhost:3000', 'x-platform': platform },
  });
}

function adminRequest(): Request {
  return new Request('http://localhost/api/admin/accounts', {
    headers: { 'x-witty-api-key': adminKey },
  });
}

test.before(async () => {
  previousAdmins = process.env.AGENT_INSIGHT_ADMIN_USERS;
  process.env.AGENT_INSIGHT_ADMIN_USERS = 'admin';
  core = await startIsolatedControlCore(['admin']);
  adminKey = (await createWebAccount('bootstrap', 'admin')).apiKey;
});

test.after(async () => {
  await core?.dispose();
  if (previousAdmins === undefined) delete process.env.AGENT_INSIGHT_ADMIN_USERS;
  else process.env.AGENT_INSIGHT_ADMIN_USERS = previousAdmins;
});

test('已有用户：脚本注入该用户的 API Key', async () => {
  const username = `existing-${suffix}`;
  const account = await createWebAccount('organization', username);

  const response = await GET(setupRequest(`username=${username}&yes=1&frameworks=opencode`));

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const script = await response.text();
  assert.ok(script.includes(account.apiKey));
});

test('新用户：自动建号，账号没有密码', async () => {
  const username = `new-${suffix}`;

  const response = await GET(setupRequest(`username=${username}&yes=1&frameworks=opencode`));

  assert.equal(response.status, 200);
  const account = await readWebAccount(username);
  assert.ok(account);
  assert.equal(account.passwordHash, null);
  const script = await response.text();
  assert.ok(script.includes(account.apiKey));
});

test('已禁用用户：403，不自动启用', async () => {
  const username = `disabled-${suffix}`;
  await createWebAccount('organization', username);
  await disableWebAccount(adminRequest(), username);

  const response = await GET(setupRequest(`username=${username}&yes=1&frameworks=opencode`));

  assert.equal(response.status, 403);
  assert.match(await response.text(), /Account disabled/);
});

test('admin 类账号：409', async () => {
  const response = await GET(setupRequest('username=admin&yes=1&frameworks=opencode'));

  assert.equal(response.status, 409);
  assert.match(await response.text(), /Admin account is not allowed/);
});

test('非 standalone 登录模式：503', async () => {
  const previousMode = process.env.ORGANIZATION_MODE;
  process.env.ORGANIZATION_MODE = 'true';
  try {
    const response = await GET(setupRequest(`username=mode-${suffix}&yes=1&frameworks=opencode`));
    assert.equal(response.status, 503);
    assert.match(await response.text(), /Account creation unavailable/);
  } finally {
    if (previousMode === undefined) delete process.env.ORGANIZATION_MODE;
    else process.env.ORGANIZATION_MODE = previousMode;
  }
});

test('同时传 key 和 username：以 key 为准，不创建 username 账号', async () => {
  const keyAccount = await createWebAccount('organization', `key-wins-${suffix}`);
  const ignored = `ignored-${suffix}`;

  const response = await GET(setupRequest(
    `key=${encodeURIComponent(keyAccount.apiKey)}&username=${ignored}&yes=1&frameworks=opencode`,
  ));

  assert.equal(response.status, 200);
  const script = await response.text();
  assert.ok(script.includes(keyAccount.apiKey));
  assert.equal(await readWebAccount(ignored), null);
});

test('不传 key 和 username：行为与改动前一致', async () => {
  const response = await GET(setupRequest('yes=1&frameworks=opencode'));

  assert.equal(response.status, 200);
  const script = await response.text();
  assert.match(script, /AGENT_INSIGHT_SETUP_API_KEY=""/);
});

test('Windows 返回注入 Key 的 PowerShell 脚本', async () => {
  const username = `windows-${suffix}`;
  const account = await createWebAccount('organization', username);

  const response = await GET(setupRequest(`username=${username}&yes=1&frameworks=opencode`, 'windows'));

  assert.equal(response.status, 200);
  const script = await response.text();
  assert.ok(script.includes(`$AGENT_INSIGHT_SETUP_API_KEY = "${account.apiKey}"`));
});

test('并发建号：两个请求都成功且拿到同一账号', async () => {
  const username = `concurrent-${suffix}`;

  const [first, second] = await Promise.all([
    GET(setupRequest(`username=${username}&yes=1&frameworks=opencode`)),
    GET(setupRequest(`username=${username}&yes=1&frameworks=opencode`)),
  ]);

  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  const account = await readWebAccount(username);
  assert.ok(account);
  assert.ok((await first.text()).includes(account.apiKey));
  assert.ok((await second.text()).includes(account.apiKey));
});
