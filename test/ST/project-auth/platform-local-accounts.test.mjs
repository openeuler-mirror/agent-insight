import { strict as assert } from 'node:assert';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import 'tsx';

const root = new URL('../../../', import.meta.url);
const require = createRequire(import.meta.url);
const testOrigin = 'https://local-accounts.example';

async function launch(env, cleanups) {
  const socket = createServer();
  await new Promise((resolve, reject) => {
    socket.on('error', reject);
    socket.listen(0, '127.0.0.1', resolve);
  });
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  const child = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/bootstrap/http.ts'], {
    cwd: root, env: { ...env, API_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', bytes => { output = (output + bytes).slice(-5000); });
  }
  const closed = new Promise(resolve => child.once('close', resolve));
  cleanups.push(async () => {
    if (child.exitCode !== null) return;
    child.kill('SIGTERM');
    const cutoff = new AbortController();
    try {
      if (await Promise.race([closed.then(() => false), delay(3000, true, { signal: cutoff.signal })])) {
        child.kill('SIGKILL');
        await closed;
      }
    } finally {
      cutoff.abort();
    }
  });
  const origin = 'http://127.0.0.1:' + port;
  for (let attempt = 0; attempt < 60 && child.exitCode === null; attempt++) {
    try {
      if ((await fetch(origin + '/health', { signal: AbortSignal.timeout(500) })).ok) return origin;
    } catch {
      // Startup can still be binding the socket.
    }
    await delay(100);
  }
  throw new Error('The platform did not become healthy\n' + output);
}

test('local accounts and evaluation configuration persist across platform instances', { timeout: 240_000 }, async t => {
  const stack = 'local-accounts-st-' + randomUUID().slice(0, 12);
  const compose = (...args) => execFileSync('docker', ['compose', '-p', stack, '-f',
    'deploy/compose/observation-acceptance.yaml', '--profile', 'postgresql', ...args], {
    cwd: root, env: { ...process.env, TEST_TRANSACTION_PORT: '', TEST_ANALYTICAL_PORT: '' }, encoding: 'utf-8', timeout: 70_000,
  });
  const cleanups = [];
  t.after(async () => {
    try {
      for (const cleanup of cleanups.reverse()) await cleanup();
    } finally {
      compose('down', '-v', '--timeout', '3');
    }
  });
  compose('up', '-d', '--wait', '--wait-timeout', '60', 'postgresql', 'clickhouse');
  const url = 'postgresql://omm@' + compose('port', 'postgresql', '5432').trim() + '/postgres';
  const pool = new Pool({ connectionString: url });
  cleanups.push(() => pool.end());
  const projectId = 'default';
  const settings = { projectId, administrator: 'owner', password: 'first-admin-password' };
  const artifactDirectory = await mkdtemp(join(tmpdir(), 'agent-insight-account-st-'));
  cleanups.push(() => rm(artifactDirectory, { recursive: true, force: true }));
  const operatorToken = randomUUID();
  let modelCalls = 0;
  let modelStarted;
  let finishModel;
  const modelStartedSignal = new Promise(resolve => { modelStarted = resolve; });
  const modelGate = new Promise(resolve => { finishModel = resolve; });
  let firstLossCall;
  let releaseLossCall;
  const firstLossSignal = new Promise(resolve => { firstLossCall = resolve; });
  const lossGate = new Promise(resolve => { releaseLossCall = resolve; });
  let lossCalls = 0;
  const modelServer = createHttpServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const prompt = payload.messages[0].content;
    if (payload.stream) {
      assert.equal(payload.model, 'routing-model');
      assert.equal(payload.max_tokens, 30);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'Captured real ' } }] }) + '\n\n');
      await delay(20);
      res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: 'provider output' } }],
        usage: { prompt_tokens: 13, completion_tokens: 6, total_tokens: 19 } }) + '\n\ndata: [DONE]\n\n');
      return;
    }
    modelCalls++;
    modelStarted();
    await modelGate;
    if (prompt.includes('reparse-timeout-query')) {
      await new Promise(resolve => res.once('close', resolve));
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    let content = JSON.stringify({ intent: 'Find a delivery', anchors: ['order lookup', 'Order lookup', 'status'] });
    if (prompt.includes('Extract the expected Skill workflow')) content = JSON.stringify({ steps: [
      { id: 'check', name: 'Check Retry Queue.', type: 'action' },
      { id: 'replay', name: 'Replay Delivery.', type: 'action' },
    ] });
    if (prompt.includes('broken-query')) content = 'invalid provider output';
    if (prompt.includes('rootCauses')) content = JSON.stringify({
      standardAnswer: 'Check the queue and retry the delivery.',
      rootCauses: [{ content: 'A retry remains unscheduled', weight: 2 }],
    });
    if (prompt.includes('reparse-loss-query')) {
      if (++lossCalls === 1) {
        firstLossCall();
        await lossGate;
        content = JSON.stringify({ intent: 'Stale result', anchors: ['stale'] });
      } else content = JSON.stringify({ intent: 'Recovered by a new owner', anchors: ['recovered'] });
    }
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }));
  });
  await new Promise(resolve => modelServer.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => { modelServer.closeAllConnections(); return new Promise(resolve => modelServer.close(resolve)); });
  const modelOrigin = 'http://127.0.0.1:' + modelServer.address().port;
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/^(API_|WORKER_|STORAGE_|LOG_|OBSERVATION_|EVALUATION_|DIAGNOSIS_|PLATFORM_|OPTIMIZATION_)/.test(name)));
  Object.assign(env, {
    POSTGRESQL_URL: url,
    CLICKHOUSE_URL: 'http://' + compose('port', 'clickhouse', '8123').trim(),
    CLICKHOUSE_DATABASE: 'default', PROJECT_ID: projectId, PLATFORM_BOOTSTRAP_TOKEN: operatorToken, API_HOST: '127.0.0.1', WORKER_LEASE_MS: '1000',
    PLATFORM_ARTIFACT_DIRECTORY: artifactDirectory, PLATFORM_LOCAL_ACCOUNT: '1', PLATFORM_PUBLIC_URL: testOrigin,
    PLATFORM_LOCAL_ACCOUNT_ADMIN: settings.administrator, PLATFORM_LOCAL_ACCOUNT_PASSWORD: settings.password,
    PLATFORM_INSTALL_DOWNLOAD_MOCK: '1',
  });
  execFileSync(process.execPath, ['--import', 'tsx', 'apps/server/src/bootstrap/migrate-observation.ts'],
    { cwd: root, env, timeout: 30_000 });
  const hosts = await Promise.all([
    launch(env, cleanups),
    launch({ ...env, PLATFORM_USERNAME_INSTALL_ENABLED: 'false' }, cleanups),
  ]);
  const { createPostgresWireRunner } = require('../../../packages/core/foundation/storage/adapters/transactional/postgresql/session.ts');
  const { createPostgresAccountSessions } = require('../../../packages/core/project-auth/adapters/credentials/postgres-account-sessions.ts');
  const runner = createPostgresWireRunner(url);
  cleanups.push(() => runner.close());
  async function request(index, path, { method, cookie, body, bearer, key, origin = testOrigin } = {}) {
    const form = body instanceof FormData;
    const res = await fetch(hosts[index] + path, { method,
      headers: { Origin: origin, ...(cookie ? { Cookie: cookie } : {}), ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}),
        ...(key ? { 'Idempotency-Key': key } : {}), ...(body && !form ? { 'Content-Type': 'application/json' } : {}) },
      body: form ? body : body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : undefined, cookies: res.headers.getSetCookie() };
  }
  const getCookie = (res, name) => res.cookies.find(value => value.startsWith(name + '=')).split(';')[0];
  const parseCookie = cookie => decodeURIComponent(cookie.split('=')[1]);
  const login = (index, username, password, origin) =>
    request(index, '/v1/auth/apikey', { method: 'POST', body: { username, password }, origin });
  assert.equal((await request(0, '/v1/auth/login-mode')).body.mode, 'standalone');
  assert.equal((await login(0, 'owner', settings.password, 'https://wrong.example')).status, 403);
  const admins = await Promise.all([login(0, 'owner', settings.password), login(1, 'OWNER', settings.password)]);
  assert.deepEqual(admins.map(res => res.status), [200, 200]);
  assert.match(admins[0].cookies.find(value => value.startsWith('ai_account_session=')), /Secure; HttpOnly; SameSite=Strict/);
  const admin = getCookie(admins[0], 'ai_account_session');
  const token = parseCookie(admin);
  const identity = project => '/v1/projects/' + project + '/access/identity';
  const established = await request(1, identity(projectId), { cookie: admin });
  assert.equal(established.status, 200);
  assert.equal(established.body.principalId, 'account:owner');
  assert.equal((await request(1, identity('other-project'), { cookie: admin })).status, 403);
  assert.equal((await request(1, identity(projectId), { bearer: operatorToken })).body.principalId, 'observation-api');
  const httpOrigin = 'http://192.0.2.40:4311';
  const httpEnvironment = { ...env, PLATFORM_PUBLIC_URL: httpOrigin };
  for (const invalidOrigin of ['ftp://example.test', 'http://example.test/path', 'http://user@example.test']) {
    await assert.rejects(() => launch({ ...httpEnvironment, PLATFORM_PUBLIC_URL: invalidOrigin }, cleanups),
      /Configure a valid account origin/);
  }

  const httpCleanups = [];
  try {
    const direct = await launch({ ...env, PLATFORM_PUBLIC_URL: '', WEB_PORT: '4311' }, httpCleanups);
    const directLogin = (origin, headers = {}) => fetch(direct + '/v1/auth/apikey', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ username: 'owner', password: settings.password }),
    });
    const forwarded = { 'X-Forwarded-Host': '192.0.2.40:4311' };
    assert.equal((await directLogin(direct)).status, 200);
    assert.equal((await directLogin(httpOrigin, forwarded)).status, 200);
    assert.equal((await directLogin('http://192.0.2.40:3000', forwarded)).status, 403);
    assert.equal((await directLogin(httpOrigin, { ...forwarded, 'Sec-Fetch-Site': 'cross-site' })).status, 403);
    assert.equal((await directLogin('http://evil.example', { 'X-Forwarded-Host': 'evil.example' })).status, 403);
    const host = await launch(httpEnvironment, httpCleanups);
    const mode = await fetch(host + '/v1/auth/login-mode');
    assert.deepEqual(await mode.json(), { mode: 'standalone' });
    const credentials = JSON.stringify({ username: 'owner', password: settings.password });
    const localLogin = (origin, site = 'same-origin') => fetch(host + '/v1/auth/apikey', {
      method: 'POST',
      headers: { Origin: origin, 'Sec-Fetch-Site': site, 'Content-Type': 'application/json' },
      body: credentials,
    });
    assert.equal((await localLogin('http://localhost:4311')).status, 403);
    assert.equal((await localLogin(httpOrigin, 'cross-site')).status, 403);
    const loggedIn = await localLogin(httpOrigin);
    assert.equal(loggedIn.status, 200);
    assert.deepEqual(await loggedIn.json(), { state: 'authenticated' });
    const cookies = loggedIn.headers.getSetCookie();
    assert.equal(cookies.length, 3);
    for (const cookie of cookies) {
      assert.match(cookie, /HttpOnly; SameSite=Strict/);
      assert.doesNotMatch(cookie, /; Secure(?:;|$)/);
    }
    const cookie = getCookie({ cookies }, 'ai_account_session');
    const localIdentity = await fetch(host + identity(projectId), { headers: { Cookie: cookie } });
    assert.equal(localIdentity.status, 200);
    assert.equal((await localIdentity.json()).principalId, 'account:owner');
  } finally {
    for (const cleanup of httpCleanups) await cleanup();
  }
  const management = '/v1/access/admin/accounts';
  const before = await request(1, management, { cookie: admin });
  assert.deepEqual(before.body.accounts.map(a => [a.username, a.isAdmin]), [['owner', true]]);
  const created = await request(1, management, { method: 'POST', cookie: admin, body: { username: 'Test.User' } });
  assert.equal(created.status, 201);
  assert.equal(created.body.adminGranted, false);
  const setup = await login(0, 'test.user', created.body.initialPassword);
  assert.equal(setup.body.state, 'password_setup');
  const setupCookie = getCookie(setup, 'ai_password_setup');
  assert.equal((await request(1, identity(projectId), { cookie: 'ai_account_session=' + parseCookie(setupCookie) })).status, 401);
  const password = '/v1/auth/password';
  assert.equal((await request(1, password, { cookie: setupCookie })).body.mode, 'setup');
  const changed = await Promise.all([0, 1].map(index => request(index, password, {
    method: 'POST', cookie: setupCookie, body: { newPassword: 'corrected-password' },
  })));
  assert.deepEqual(changed.map(res => res.status).sort(), [204, 401]);
  const user = getCookie(changed.find(res => res.status === 204), 'ai_account_session');
  assert.equal((await request(1, password, { cookie: user })).body.mode, 'change');
  assert.equal((await request(1, management, { cookie: user })).status, 403);
  const membership = '/v1/projects/' + projectId + '/access';
  const check = (index, cookie, action, resourceId = projectId) =>
    request(index, membership + '/access-checks', { method: 'POST', cookie, body: { action, resourceId } });
  assert.deepEqual((await check(0, user, 'project:read')).body, { allowed: true });
  assert.deepEqual((await check(1, user, 'members:list')).body, { allowed: false });
  assert.deepEqual((await check(1, admin, 'project:manage')).body, { allowed: true });
  assert.deepEqual((await check(1, admin, 'unknown')).body, { allowed: false });
  assert.deepEqual((await check(1, admin, 'project:read', 'other-project')).body, { allowed: false });
  assert.equal((await request(1, membership + '/members', { cookie: user })).status, 403);
  const page = await request(1, membership + '/members?limit=1', { cookie: admin });
  assert.equal((await request(0, membership + '/members', { bearer: operatorToken })).status, 200);
  assert.deepEqual(page.body.items, [{ principalId: 'account:owner', role: 'admin' }]);
  assert.ok(page.body.nextCursor);
  const nextPage = await request(0, membership + '/members?limit=1&cursor=' + encodeURIComponent(page.body.nextCursor), { cookie: admin });
  assert.deepEqual(nextPage.body, { items: [{ principalId: 'account:test.user', role: 'member' }] });
  assert.equal((await request(1, membership + '/members?cursor=%3F', { cookie: admin })).status, 400);
  await t.test('native routing backfill persists each result and deduplicates repeated requests', async () => {
    const path = '/v1/projects/' + projectId + '/evaluation';
    const post = (index, route, cookie, key, body) => request(index, path + route, { method: 'POST', cookie, key, body });
    assert.equal((await post(0, '/config/backfill-routing', user, 'denied-key', { allUsers: true })).status, 403);
    const saved = await request(0, '/v1/projects/' + projectId + '/platform/model-config', {
      method: 'POST', cookie: admin, body: { action: 'saveModel', config: {
        name: 'Routing acceptance model', provider: 'custom', model: 'routing-model', protocol: 'openai-compatible',
        baseUrl: modelOrigin + '/v1', testTimeoutMs: 10_000,
      } },
    });
    assert.equal(saved.status, 200);
    const [created, broken] = await Promise.all([
      post(0, '/config/create', user, 'create-routing', { datasetType: 'routing', query: 'Where is my order?', skill: 'orders' }),
      post(1, '/config/create', user, 'create-broken', { datasetType: 'routing', query: 'broken-query', skill: 'orders' }),
    ]);
    assert.equal(created.status, 202);
    assert.equal(broken.status, 202);
    const body = { allUsers: true, concurrency: 2 };
    const pending = post(0, '/config/backfill-routing', admin, 'all-users-key', body);
    try {
      await Promise.race([modelStartedSignal, pending.then(result => { throw new Error(JSON.stringify(result.body)); })]);
      const inProgress = await post(1, '/config/backfill-routing', admin, 'all-users-key', body);
      assert.equal(inProgress.status, 409);
      assert.equal(inProgress.body.code, 'EVALUATION_CONFIG_BACKFILL_IN_PROGRESS');
      assert.equal(inProgress.body.retryable, true);
    } finally {
      finishModel();
    }
    const backfill = await pending;
    assert.equal(backfill.status, 200, JSON.stringify(backfill.body));
    assert.equal(backfill.body.updated, 1, JSON.stringify({ ...backfill.body, modelCalls }));
    assert.equal(backfill.body.failed, 1);
    assert.ok(backfill.body.results.find(item => item.status === 'failed').error.error_id);
    assert.deepEqual(backfill.body.results.find(item => item.status === 'updated').anchors, ['order lookup', 'status']);
    const persisted = await request(1, path + '/configs/' + created.body.id + '/status', { cookie: user });
    assert.equal(persisted.body.routingIntent, 'Find a delivery');
    assert.deepEqual((await post(1, '/config/backfill-routing', admin, 'all-users-key', body)).body, backfill.body);
    assert.equal((await post(1, '/config/backfill-routing', admin, 'all-users-key', { ...body, limit: 1 })).status, 409);
    assert.equal(modelCalls, 2);
  });
  await t.test('configuration reparse resumes a lost worker and reports malformed model answers', async () => {
    const path = '/v1/projects/' + projectId + '/evaluation';
    const post = (index, route, key, body) => request(index, path + route, { method: 'POST', cookie: admin, key, body });
    async function untilFinished(id, timeoutMs = 17_000, intervalMs = 100) {
      const deadline = Date.now() + timeoutMs;
      do {
        const progress = await request(1, path + '/configs/' + id + '/status', { cookie: admin });
        if (progress.body.parseStatus !== 'parsing') return progress.body;
        await delay(intervalMs);
      } while (Date.now() < deadline);
      throw new Error('Configuration parsing did not reach its terminal status.');
    }
    const skillPath = '/v1/projects/' + projectId + '/optimization/skills';
    const content = '---\nname: orders\ndescription: Evaluate order recovery\n---\n\n1. Check Retry Queue.\n2. Replay Delivery.';
    const packageForm = new FormData();
    packageForm.append('paths', 'orders/SKILL.md');
    packageForm.append('files', new File([content], 'SKILL.md'));
    const uploaded = await request(0, skillPath + '/upload', { method: 'POST', cookie: admin, key: 'orders-upload', body: packageForm });
    assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
    const flow = await request(1, skillPath + '/orders/versions/' + uploaded.body.version + '/parse-flow',
      { method: 'POST', cookie: admin, body: {} });
    assert.equal(flow.status, 200, JSON.stringify(flow.body));
    const [recoverable, malformed, outcome] = await Promise.all([
      post(0, '/config/create', 'create-recoverable', { datasetType: 'routing', query: 'reparse-loss-query', skill: 'orders' }),
      post(1, '/config/create', 'create-malformed', { datasetType: 'routing', query: 'broken-query', skill: 'orders' }),
      post(1, '/config/create', 'create-outcome', {
        datasetType: 'outcome', skill: 'orders', documentContent: 'A delayed delivery requires checking the queue and retrying.',
      }),
    ]);
    const id = recoverable.body.id;
    const accepted = await post(0, '/config/reparse', 'reparse-recoverable', { id });
    assert.equal(accepted.status, 202, JSON.stringify(accepted.body));
    try {
      await Promise.race([firstLossSignal, delay(6000, undefined, { ref: false }).then(() => { throw new Error('Initial model execution did not start.'); })]);
      assert.equal((await request(1, path + '/configs/' + id + '/status', { cookie: admin })).body.parseStatus, 'parsing');
      await pool.query("UPDATE evaluation_configuration_parses SET lease_until=clock_timestamp()-interval '1 second' WHERE operation_key=$1", ['reparse-recoverable']);
      const recovered = await untilFinished(id);
      assert.equal(recovered.parseStatus, 'completed');
      assert.equal(recovered.routingIntent, 'Recovered by a new owner');
      assert.equal(lossCalls, 2);
    } finally {
      releaseLossCall();
    }
    assert.equal((await post(1, '/config/reparse', 'reparse-recoverable', { id })).status, 202);
    assert.equal((await post(1, '/config/reparse', 'reparse-recoverable', { id: malformed.body.id })).status, 409);
    assert.equal((await post(1, '/config/reparse', 'reparse-malformed', { id: malformed.body.id })).status, 202);
    const failed = await untilFinished(malformed.body.id);
    assert.equal(failed.parseStatus, 'failed');
    assert.equal(failed.error.code, 'EVALUATION_CONFIG_ROUTING_MODEL_INVALID');
    assert.ok(failed.error.error_id && failed.error.request_id);
    assert.equal((await post(0, '/config/reparse', 'reparse-outcome', { id: outcome.body.id })).status, 202);
    const parsedOutcome = await untilFinished(outcome.body.id);
    assert.equal(parsedOutcome.parseStatus, 'completed');
    assert.equal(parsedOutcome.standardAnswer, 'Check the queue and retry the delivery.');
    assert.equal(parsedOutcome.rootCauses[0].content, 'A retry remains unscheduled');
    assert.deepEqual(parsedOutcome.extractedKeyActions.map(action => action.content), ['Check Retry Queue.', 'Replay Delivery.']);
    assert.equal((await untilFinished(id)).routingIntent, 'Recovered by a new owner');
    const slow = await post(0, '/config/create', 'create-timeout', {
      datasetType: 'routing', query: 'reparse-timeout-query', skill: 'orders',
    });
    assert.equal((await post(1, '/config/reparse', 'reparse-timeout', { id: slow.body.id })).status, 202);
    // Model generation has a 120 s deadline independent of the connection probe timeout.
    const timedOut = await untilFinished(slow.body.id, 145_000, 1000);
    assert.equal(timedOut.parseStatus, 'failed');
    assert.equal(timedOut.error.code, 'MODEL_COMPLETION_TIMEOUT');
    assert.ok(timedOut.error.error_id && timedOut.error.request_id);
  });
  await t.test('task model forwarding uses the pinned native provider and archives actual model calls', async () => {
    const base = '/v1/projects/' + projectId;
    const route = base + '/platform/task-proxy/captured-task';
    const bearer = parseCookie(admin);
    const input = { query: 'Track a shipment.', label: 'Task model capture regression' };
    const fire = (host, path, body, credentials = {}) =>
      request(host, route + path, { method: 'POST', body, ...credentials });
    assert.equal((await fire(0, '/start', input, { cookie: admin })).status, 401);
    const started = await fire(0, '/start', input, { bearer });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    assert.deepEqual((await fire(1, '/start', input, { bearer })).body, started.body);
    assert.equal((await fire(1, '/start', { ...input, label: 'changed' }, { bearer })).status, 409);
    assert.equal((await fire(1, '/end', {}, { bearer: parseCookie(user) })).status, 404);
    const forwarded = await fetch(hosts[1] + route + '/v1/chat/completions', {
      method: 'POST', headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'ignored-client-override', stream: true, max_tokens: 30,
        messages: [{ role: 'user', content: 'Provide proof of delivery.' }] }),
    });
    assert.equal(forwarded.status, 200);
    const bytes = await forwarded.text();
    assert.match(bytes, /Captured real/);
    assert.match(bytes, /provider output/);
    assert.match(bytes, /\[DONE\]/);
    const archived = await fire(0, '/end', {}, { bearer });
    assert.equal(archived.status, 200, JSON.stringify(archived.body));
    assert.equal(archived.body.summary.tokens, 19);
    assert.deepEqual(archived.body.upload_result, { mode: 'native', archived: true, modelCalls: 1,
      traceId: archived.body.upload_result.traceId, receiptId: archived.body.upload_result.receiptId });
    assert.deepEqual((await fire(1, '/end', {}, { bearer })).body, archived.body);
    const observation = base + '/observation/trace-batches/' + archived.body.upload_result.receiptId;
    let receipt;
    for (let n = 0; n < 80; n++) {
      receipt = await request(1, observation, { bearer });
      if (receipt.body.state !== 'accepted') break;
      await delay(100);
    }
    assert.equal(receipt.body.state, 'indexed', JSON.stringify(receipt.body));
    const raw = await fetch(hosts[1] + observation + '/raw', { headers: { Authorization: 'Bearer ' + bearer } });
    const spans = (await raw.json()).resourceSpans[0].scopeSpans[0].spans;
    assert.equal(spans.length, 2);
    assert.equal(spans[0].traceId, archived.body.upload_result.traceId);
    assert.ok(spans[1].attributes.some(item => item.value.stringValue === 'Captured real provider output'));
  });
  const misconfigured = createPostgresAccountSessions(runner, { ...settings, administrator: 'test.user' });
  await assert.rejects(() => misconfigured.authenticate(parseCookie(user), projectId), /differs from persisted configuration/);
  const batch = await request(0, management + '/batch', {
    method: 'POST', cookie: admin, body: { usernames: ['batch-user', '?', 'test.user', 'batch-user'] },
  });
  assert.equal(batch.status, 200);
  assert.deepEqual(batch.body.created.map(item => item.username), ['batch-user']);
  assert.deepEqual(batch.body.skipped.map(item => item.reason), ['invalid', 'exists', 'exists']);
  await t.test('Trace reads apply account ownership across both platform instances', async () => {
    const otherSetup = await login(1, 'batch-user', batch.body.created[0].initialPassword);
    const otherPassword = await request(0, password, { method: 'POST', cookie: getCookie(otherSetup, 'ai_password_setup'),
      body: { newPassword: 'correct-batch-password' } });
    assert.equal(otherPassword.status, 204);
    const other = getCookie(otherPassword, 'ai_account_session');

    const base = '/v1/projects/' + projectId + '/observation';
    const [first, second, mixed] = [1, 2, 3].map(id => id.toString(16).repeat(32));
    const start = BigInt(Date.now()) * 1_000_000n;
    const span = (traceId, number, name) => ({
      traceId, spanId: number.toString(16).repeat(16), name,
      startTimeUnixNano: String(start), endTimeUnixNano: String(start + 100_000_000n),
      attributes: [
        { key: 'agent_insight.framework', value: { stringValue: 'account-isolation' } },
        { key: 'gen_ai.conversation.id', value: { stringValue: 'shared-isolation-task' } },
      ],
    });
    const memberData = { resourceSpans: [{ scopeSpans: [{ spans: [
      span(first, 1, 'isolation-first-trace'), span(mixed, 2, 'isolation-first-mixed-span'),
    ] }] }] };
    const otherData = { resourceSpans: [{ scopeSpans: [{ spans: [
      span(second, 3, 'isolation-second-trace'), span(mixed, 4, 'isolation-second-mixed-span'),
    ] }] }] };
    const write = (index, cookie, body) => request(index, base + '/traces', { method: 'POST', cookie, body });
    async function checkIndexed(index, cookie, input) {
      const written = await write(index, cookie, input);
      assert.equal(written.status, 202, JSON.stringify(written.body));
      const route = base + '/trace-batches/' + written.body.receiptId;
      for (let n = 0; n < 80; n++) {
        const receipt = await request(1 - index, route, { cookie });
        assert.equal(receipt.status, 200, JSON.stringify(receipt.body));
        if (receipt.body.state === 'indexed') return route;
        assert.equal(receipt.body.state, 'accepted', JSON.stringify(receipt.body));
        await delay(100);
      }
      assert.fail('Trace receipt did not finish indexing: ' + route);
    }
    const [firstReceipt, secondReceipt] = await Promise.all([
      checkIndexed(0, user, memberData), checkIndexed(1, other, otherData),
    ]);
    const rasEvents = base + '/ingest/ras-events';
    for (const [testAccount, name] of [[user, 'first'], [other, 'second']]) {
      const ras = await request(0, rasEvents, { method: 'POST', bearer: parseCookie(testAccount),
        body: { type: 'anomaly', taskId: 'shared-isolation-task', deliveryId: 'fault-' + name,
          anomalyKind: 'repeat_tool_call', summary: name + " account's tool evidence",
          payload: { trace_anchor: { span_id: (name === 'first' ? '2' : '4').repeat(16) } } } });
      assert.equal(ras.status, 200, JSON.stringify(ras.body));
    }
    const cases = [
      [user, [first, mixed], ['isolation-first-mixed-span']],
      [other, [second, mixed], ['isolation-second-mixed-span']],
      [admin, [first, second, mixed], ['isolation-first-mixed-span', 'isolation-second-mixed-span']],
    ];
    for (const [index, data] of cases.entries()) {
      const [cookie, allowedTraces, mixedSpanNames] = data;
      const host = index % 2;
      const reliability = await request(1 - host, base + '/executions/' + mixed + '/reliability', { cookie });
      assert.equal(reliability.status, 200, JSON.stringify(reliability.body));
      assert.deepEqual(reliability.body.markers.map(marker => marker.anchor.spanId).sort(),
        index === 2 ? ['2'.repeat(16), '4'.repeat(16)] : [(index === 0 ? '2' : '4').repeat(16)]);
      const listed = await request(host, base + '/traces', { cookie });
      assert.equal(listed.status, 200, JSON.stringify(listed.body));
      assert.deepEqual(listed.body.items.map(item => item.traceId).filter(id => [first, second, mixed].includes(id)), allowedTraces);
      const find = await request(1 - host, base + '/observation-data?query=isolation-', { cookie });
      assert.equal(find.status, 200, JSON.stringify(find.body));
      assert.deepEqual(find.body.items.map(item => item.traceId).sort(), allowedTraces);
      const dashboard = await request(host, base + '/dashboard/stats?platform=account-isolation', { cookie });
      assert.equal(dashboard.status, 200, JSON.stringify(dashboard.body));
      assert.equal(dashboard.body.health.todayCalls, allowedTraces.length);
      for (const suffix of ['', '/export']) {
        const shared = await request(1 - host, base + '/traces/' + mixed + suffix, { cookie });
        assert.equal(shared.status, 200, JSON.stringify(shared.body));
        assert.deepEqual(shared.body.spans.map(item => item.name).sort(), mixedSpanNames);
      }
    }
    for (const [cookie, foreignId, foreignReceipt] of [[user, second, secondReceipt], [other, first, firstReceipt]]) {
      for (const route of [base + '/traces/' + foreignId, base + '/traces/' + foreignId + '/export', foreignReceipt, foreignReceipt + '/raw']) {
        const denied = await request(1, route, { cookie });
        assert.equal(denied.status, 404, JSON.stringify(denied.body));
        assert.equal(denied.body.code, route.startsWith(base + '/traces/') ? 'TRACE_NOT_FOUND' : 'TRACE_RECEIPT_NOT_FOUND');
        assert.ok(denied.body.error_id);
      }
    }
    assert.deepEqual((await request(1, firstReceipt + '/raw', { cookie: user })).body, memberData);
    assert.deepEqual((await request(0, secondReceipt + '/raw', { cookie: other })).body, otherData);
    assert.deepEqual((await request(1, firstReceipt + '/raw', { cookie: admin })).body, memberData);
    assert.deepEqual((await request(0, secondReceipt + '/raw', { cookie: admin })).body, otherData);
    assert.equal((await request(1, base.replace(projectId, 'other-project') + '/traces/' + mixed, { cookie: admin })).status, 403);

    const path = base + '/traces/' + mixed;
    const ownRevision = (await request(0, path, { cookie: user })).body.revision;
    const totalRevision = (await request(1, path, { cookie: admin })).body.revision;
    assert.notEqual(ownRevision, totalRevision);
    const snapshotInput = { method: 'POST', cookie: user, key: 'member-only-trace', body: { revision: ownRevision } };
    const snapshot = await request(0, path + '/snapshots', snapshotInput);
    assert.equal(snapshot.status, 201, JSON.stringify(snapshot.body));
    assert.equal(snapshot.body.revision, ownRevision);
    assert.deepEqual((await request(1, path + '/snapshots', snapshotInput)).body, snapshot.body);
  });
  assert.equal((await request(1, management + '/test.user/reset-password', {
    method: 'POST', cookie: admin, body: { password: 'new-temporary-password' },
  })).status, 204);
  assert.equal((await request(0, password, { cookie: user })).status, 401);
  const reset = await login(0, 'test.user', 'new-temporary-password');
  assert.equal(reset.body.state, 'password_setup');
  assert.equal((await request(0, management + '/test.user', { method: 'DELETE', cookie: admin })).status, 204);
  assert.equal((await request(1, password, { cookie: getCookie(reset, 'ai_password_setup') })).status, 401);
  assert.equal((await request(1, management + '/owner', { method: 'DELETE', cookie: admin })).status, 409);
  assert.equal((await login(1, 'test.user', 'new-temporary-password')).status, 401);
  const after = await request(0, management, { cookie: admin });
  assert.equal(after.body.accounts.find(a => a.username === 'test.user').disabled, true);
  const members = await request(1, membership + '/members', { cookie: admin });
  assert.deepEqual(members.body.items, [
    { principalId: 'account:batch-user', role: 'member' }, { principalId: 'account:owner', role: 'admin' },
  ]);
  const maximumUsername = 'x'.repeat(128);
  const longName = await request(1, management, { method: 'POST', cookie: admin, body: { username: maximumUsername } });
  const longSetup = await login(0, maximumUsername, longName.body.initialPassword);
  const longFinished = await request(1, password, { method: 'POST', cookie: getCookie(longSetup, 'ai_password_setup'),
    body: { newPassword: 'correct-long-password' } });
  const longCookie = getCookie(longFinished, 'ai_account_session');
  const longIdentity = await request(0, identity(projectId), { cookie: longCookie });
  assert.ok(longIdentity.body.principalId.length <= 128);
  assert.deepEqual((await check(0, longCookie, 'project:read')).body, { allowed: true });
  const longOwnConfig = await request(1, '/v1/projects/' + projectId + '/evaluation/config/create',
    { method: 'POST', cookie: longCookie, key: 'long-name-key', body: { datasetType: 'routing', query: 'Find deployment', skill: 'lookup' } });
  assert.equal(longOwnConfig.status, 202);
  const rows = await pool.query('SELECT encoded_digest FROM platform_local_sessions');
  assert.ok(rows.rowCount > 0);
  assert.ok(rows.rows.every(row => row.encoded_digest.length === 43 && row.encoded_digest !== token));

  await t.test('username installation requires an explicit deployment opt-in', async () => {
    const username = 'username-install-fixture';
    const installer = '/v1/platform/installers/standard?platform=linux&frameworks=opencode';
    const usernameInstaller = installer + '&username=' + encodeURIComponent(username);
    const readAccount = () => pool.query(
      'SELECT username FROM platform_local_accounts WHERE project_id = $1 AND username = $2',
      [projectId, username],
    );

    for (const index of [0, 1]) {
      const rejected = await fetch(hosts[index] + usernameInstaller);
      assert.equal(rejected.status, 503);
      assert.equal((await rejected.json()).code, 'INSTALL_ACCOUNT_UNAVAILABLE');
      assert.equal((await readAccount()).rowCount, 0);

      const signedIn = await request(index, installer, { method: 'POST', cookie: admin });
      assert.equal(signedIn.status, 200);
      assert.ok(signedIn.body.apiKey?.startsWith('aic1_'));
      assert.ok(signedIn.body.deviceInstallKey?.startsWith('aii1_'));
    }

    const enabledHost = await launch({ ...env, PLATFORM_USERNAME_INSTALL_ENABLED: 'true' }, cleanups);
    const installed = await fetch(enabledHost + usernameInstaller);
    assert.equal(installed.status, 200);
    assert.match(installed.headers.get('content-disposition'), /attachment/);
    assert.ok((await installed.text()).includes('AGENT_INSIGHT_API_KEY:'));
    assert.deepEqual((await readAccount()).rows, [{ username }]);
  });
});
