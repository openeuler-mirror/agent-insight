import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { startIsolatedControlCore } from './helpers/isolated-control-core';

const suffix = `${Date.now()}-${process.pid}`;
const alice = `alice-${suffix}`;
const bob = `bob-${suffix}`;
const admin = 'admin';
const outsider = `outsider-${suffix}`;
let aliceKey: string;
let bobKey: string;
let core: Awaited<ReturnType<typeof startIsolatedControlCore>>;

let resolveUser: typeof import('@/lib/auth/auth').resolveUser;
let canAccessSkill: typeof import('@/lib/auth/auth').canAccessSkill;
let canManageSkill: typeof import('@/lib/auth/auth').canManageSkill;
let resolveTraceReadScope: typeof import('@/lib/auth/admin').resolveTraceReadScope;
let prisma: typeof import('@/lib/storage/prisma').prisma;
let privateSkillId = '';
let publicSkillId = '';
let systemSkillId = '';
let GET_VERSION: typeof import('@/app/api/skills/[id]/versions/[version]/route').GET;
let GET_VERSIONS: typeof import('@/app/api/skills/[id]/versions/route').GET;
let GET_SKILLS: typeof import('@/app/api/skills/route').GET;
let POST_PUBLISH: typeof import('@/app/api/skills/publish/route').POST;
let DELETE_TRACE: typeof import('@/app/api/observe/data/route').DELETE;
let GET_TRACE: typeof import('@/app/api/observe/data/route').GET;
let aliceSessionId = '';
let ownerlessSessionId = '';

function request(url: string, apiKey?: string, init: RequestInit = {}): NextRequest {
  const headers = new Headers(init.headers);
  if (apiKey) headers.set('authorization', `Bearer ${apiKey}`);
  return new NextRequest(
    url,
    { ...init, headers } as ConstructorParameters<typeof NextRequest>[1],
  );
}

test.before(async () => {
  core = await startIsolatedControlCore([
    { username: admin, principal: admin, workspace: 'shared', role: 'owner' },
    { username: alice, principal: alice, workspace: 'shared', role: 'member' },
    { username: bob, principal: bob, workspace: 'shared', role: 'member' },
    outsider,
  ], { worker: true });
  aliceKey = core.tokens[alice];
  bobKey = core.tokens[bob];
  const [authModule, adminModule, prismaModule, versionRoute, versionsRoute, skillsRoute, publishRoute, traceRoute] = await Promise.all([
    import('@/lib/auth/auth'),
    import('@/lib/auth/admin'),
    import('@/lib/storage/prisma'),
    import('@/app/api/skills/[id]/versions/[version]/route'),
    import('@/app/api/skills/[id]/versions/route'),
    import('@/app/api/skills/route'),
    import('@/app/api/skills/publish/route'),
    import('@/app/api/observe/data/route'),
  ]);
  resolveUser = authModule.resolveUser;
  canAccessSkill = authModule.canAccessSkill;
  canManageSkill = authModule.canManageSkill;
  resolveTraceReadScope = adminModule.resolveTraceReadScope;
  prisma = prismaModule.prisma;
  GET_VERSION = versionRoute.GET;
  GET_VERSIONS = versionsRoute.GET;
  GET_SKILLS = skillsRoute.GET;
  POST_PUBLISH = publishRoute.POST;
  DELETE_TRACE = traceRoute.DELETE;
  GET_TRACE = traceRoute.GET;

  const createSkill = (actor: string, user: string | null, name: string, visibility: string) => core.run(actor, async () => {
    const skill = await prisma.skill.create({ data: { name: `${name}-${suffix}`, user, visibility } });
    await prisma.skillVersion.create({ data: { skillId: skill.id, version: 0, content: `# ${name}`, assetPath: '', files: '[]' } });
    return skill.id;
  });
  privateSkillId = await createSkill(alice, alice, 'private', 'private');
  publicSkillId = await createSkill(bob, bob, 'public', 'public');
  systemSkillId = await createSkill(admin, null, 'system', 'private');
  aliceSessionId = await core.run(alice, async () => (await prisma.skillGeneratorSession.create({ data: { user: alice, title: 'alice session' } })).id);
  ownerlessSessionId = await core.run(alice, async () => (await prisma.skillGeneratorSession.create({ data: { user: null, title: 'historical session' } })).id);
});

test.after(async () => {
  await core?.dispose();
});

test('显式 user 不能单独认证', async () => {
  assert.deepEqual(
    await resolveUser(request(`http://localhost/api/skills?user=${alice}`), alice),
    { username: null, apiKey: null },
  );
});

test('API Key 与显式 user 不一致时拒绝认证', async () => {
  assert.deepEqual(
    await resolveUser(request(`http://localhost/api/skills?user=${bob}`, aliceKey), bob),
    { username: null, apiKey: null },
  );
});

test('API Key 与显式 user 一致时认证成功', async () => {
  assert.deepEqual(
    await resolveUser(request(`http://localhost/api/skills?user=${alice}`, aliceKey), alice),
    { username: alice, apiKey: aliceKey },
  );
});

test('匿名请求不能读取用户私有 Skill 版本', async () => {
  const response = await GET_VERSION(
    new NextRequest(`http://localhost/api/skills/${privateSkillId}/versions/0?user=${alice}`),
    { params: Promise.resolve({ id: privateSkillId, version: '0' }) },
  );
  assert.equal(response.status, 401);
});

test('其他用户也不能读取私有 Skill', async () => {
  await assert.rejects(core.run(bob, () => canAccessSkill(privateSkillId, bob)), { status: 403 });
  const response = await GET_VERSION(
    request(`http://localhost/api/skills/${privateSkillId}/versions/0?user=${alice}`, bobKey),
    { params: Promise.resolve({ id: privateSkillId, version: '0' }) },
  );
  assert.equal(response.status, 403);
});

test('其他工作区不能读取私有 Skill', async () => {
  const response = await GET_VERSION(
    request(`http://localhost/api/skills/${privateSkillId}/versions/0`, core.tokens[outsider]),
    { params: Promise.resolve({ id: privateSkillId, version: '0' }) },
  );
  assert.equal(response.status, 404);
});

test('所有者携带 API Key 可以读取私有 Skill', async () => {
  const response = await GET_VERSION(
    request(`http://localhost/api/skills/${privateSkillId}/versions/0?user=${alice}`, aliceKey),
    { params: Promise.resolve({ id: privateSkillId, version: '0' }) },
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).content, '# private');
});

test('公开 Skill 可以被工作区其他已登录成员读取', async () => {
  const params = { params: Promise.resolve({ id: publicSkillId, version: '0' }) };
  const url = `http://localhost/api/skills/${publicSkillId}/versions/0`;
  assert.equal((await GET_VERSION(request(url), params)).status, 401);
  const response = await GET_VERSION(request(url, aliceKey), params);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).content, '# public');
});

test('无归属存量 Skill 仅允许平台管理员管理', async () => {
  await assert.rejects(core.run(alice, () => canManageSkill(systemSkillId, alice)), { status: 403 });
  assert.equal((await core.run(admin, () => canManageSkill(systemSkillId, admin))).allowed, true);
});

test('Skill 发布拒绝使用其他用户或无属主的生成会话', async () => {
  const foreign = await POST_PUBLISH(request('http://localhost/api/skills/publish', bobKey, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: aliceSessionId, user: bob }),
  }));
  assert.equal(foreign.status, 403);

  const ownerless = await POST_PUBLISH(request('http://localhost/api/skills/publish', aliceKey, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: ownerlessSessionId, user: alice }),
  }));
  assert.equal(ownerless.status, 403);
});

test('Skill 列表即使收到 user 参数也不会返回目标用户的私有 Skill', async () => {
  const anonymous = await GET_SKILLS(
    new NextRequest(`http://localhost/api/skills?user=${alice}`),
  );
  assert.equal(anonymous.status, 401);

  const mismatched = await GET_SKILLS(
    request(`http://localhost/api/skills?user=${alice}`, bobKey),
  );
  assert.equal(mismatched.status, 200);
  const mismatchedIds = (await mismatched.json()).map((skill: { id: string }) => skill.id);
  assert.equal(mismatchedIds.includes(privateSkillId), false);
  assert.equal(mismatchedIds.includes(publicSkillId), true);
});

test('读取公开 Skill 版本时不会返回其他用户执行内容', async () => {
  await core.importTrace(alice, {
    id: `public-execution-${suffix}`,
    taskId: `public-task-${suffix}`,
    skill: `public-${suffix}`,
    skillVersion: 0,
    query: 'private input',
    finalResult: 'private output',
  });
  const response = await GET_VERSIONS(
    request(`http://localhost/api/skills/${publicSkillId}/versions`, bobKey),
    { params: Promise.resolve({ id: publicSkillId }) },
  );
  assert.equal(response.status, 200);
  const versions = await response.json();
  assert.equal(versions[0].usage.calls7d, 0);
  assert.equal(versions[0].usage.successRate, null);
});

test('Trace 读取范围不接受仅凭 user 参数伪造身份', async () => {
  assert.deepEqual(
    await resolveTraceReadScope(request(`http://localhost/api/observe/data?user=${alice}`)),
    { username: null, user: undefined, canViewAllTraces: false },
  );
});

test('Trace 写操作拒绝以其他用户身份删除记录', async () => {
  const id = `private-trace-${suffix}`;
  await core.importTrace(alice, { id });
  const denied = await DELETE_TRACE(request('http://localhost/api/observe/data', bobKey, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ upload_id: id }),
  }));
  assert.equal(denied.status, 403);

  const deleted = await DELETE_TRACE(request('http://localhost/api/observe/data', aliceKey, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ upload_id: id }),
  }));
  assert.equal(deleted.status, 200);
  assert.equal((await deleted.json()).count, 1);
  const missing = await GET_TRACE(request(`http://localhost/api/observe/data?executionId=${id}&paginated=1&listPart=records`, aliceKey));
  assert.equal(missing.status, 200);
  assert.deepEqual((await missing.json()).records, []);
});

test('实验和数据集入口在缺少有效 Key 时失败关闭', async () => {
  const [{ GET }, { GET: GET_DATASET }] = await Promise.all([
    import('@/app/api/experiments/route'),
    import('@/app/api/agent-datasets/route'),
  ]);
  const [experiments, datasets] = await Promise.all([
    GET(request(`http://localhost/api/experiments?user=${alice}`)),
    GET_DATASET(request(`http://localhost/api/agent-datasets?user=${alice}`)),
  ]);
  assert.equal(experiments.status, 401);
  assert.equal(datasets.status, 401);
});

test('浏览器 API 请求自动携带本地 API Key，外部 URL 不泄露 Key', async () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const originalFetch = globalThis.fetch;
  const headers: Headers[] = [];

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { location: { origin: 'https://agent-insight.example' } },
  });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (key: string) => key === 'api_key' ? aliceKey : null },
  });
  globalThis.fetch = async (_input, init) => {
    headers.push(new Headers(init?.headers));
    return Response.json({});
  };

  try {
    const { apiFetch } = await import('@/lib/client/api');
    await apiFetch('/api/skills?user=alice');
    await apiFetch('/api/auth/apikey', { method: 'POST' });
    await apiFetch('https://external.example/collect');
    assert.equal(headers[0].get('x-witty-api-key'), aliceKey);
    assert.equal(headers[1].has('x-witty-api-key'), false);
    assert.equal(headers[2].has('x-witty-api-key'), false);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else delete (globalThis as { window?: unknown }).window;
    if (originalLocalStorage) Object.defineProperty(globalThis, 'localStorage', originalLocalStorage);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});
