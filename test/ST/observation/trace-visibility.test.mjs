import { strict as assert } from 'node:assert';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const root = new URL('../../../', import.meta.url);
const origin = 'https://trace-visibility.example';
const base = '/v1/projects/default/observation';
const listPath = base + '/observation-data?scope=all&limit=20';
const statsPath = base + '/observation-data?summary=statistics&includeFilterOptions=true&scope=all';
const traceId = index => index.toString(16).padStart(32, '0');
const spanId = index => index.toString(16).padStart(16, '0');

const receiptProbe = `
import { AsyncLocalStorage } from 'node:async_hooks';
import { Server } from 'node:http';
const requests = new AsyncLocalStorage();
const emit = Server.prototype.emit;
Server.prototype.emit = function (event, ...args) {
  if (event !== 'request' || args[0].headers['x-trace-visibility-probe'] !== '1') return emit.call(this, event, ...args);
  const metrics = { receipts: 0 };
  const response = args[1];
  const writeHead = response.writeHead;
  response.writeHead = function (...fields) {
    response.setHeader('x-trace-visibility-receipts', String(metrics.receipts));
    return writeHead.call(this, ...fields);
  };
  return requests.run(metrics, () => emit.call(this, event, ...args));
};
const prototype = process.getBuiltinModule('node:sqlite').DatabaseSync.prototype;
const prepare = prototype.prepare;
prototype.prepare = function (sql) {
  const statement = prepare.call(this, sql);
  if (!sql.includes('FROM observation_trace_batches t JOIN observation_batches b')) return statement;
  const all = statement.all;
  statement.all = function (...params) {
    const metrics = requests.getStore();
    if (metrics) metrics.receipts++;
    return all.call(this, ...params);
  };
  return statement;
};
`;

async function listen(server) {
  const ready = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await ready;
  return server.address().port;
}

async function eventually(operation, predicate, diagnostic = () => '', timeout = 9_000) {
  const end = Date.now() + timeout;
  let last;
  do {
    last = await operation();
    if (predicate(last)) return last;
    await delay(60);
  } while (Date.now() < end);
  assert.fail('Expected state did not arrive ' + JSON.stringify(last) + '\n' + diagnostic());
}

async function platform(env, probe, processes) {
  const portServer = createServer();
  const port = await listen(portServer);
  await new Promise(resolve => portServer.close(resolve));
  const child = spawn(process.execPath, ['--import', 'tsx', '--import', probe, 'apps/server/src/bootstrap/http.ts'], {
    cwd: root, env: { ...env, API_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', data => { log = (log + data).slice(-7_000); });
  }
  const closed = new Promise(resolve => child.once('close', resolve));
  const instance = {
    host: 'http://127.0.0.1:' + port,
    log: () => log,
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 3_500).unref();
      try { await closed; } finally { clearTimeout(timer); }
    },
  };
  processes.push(instance);
  await eventually(async () => {
    if (child.exitCode !== null) assert.fail(log);
    try { return (await fetch(instance.host + '/ready', { signal: AbortSignal.timeout(500) })).status; }
    catch { return 0; }
  }, status => status === 200, instance.log);
  return instance;
}

test('visible Trace projection preserves account scope and fences stale read models', { timeout: 140_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'agent-insight-trace-visibility-'));
  const stack = 'trace-visibility-st-' + randomUUID().slice(0, 12);
  const compose = (...args) => execFileSync('docker', ['compose', '-p', stack, '-f', 'deploy/compose/observation-acceptance.yaml', ...args], {
    cwd: root, env: { ...process.env, TEST_ANALYTICAL_PORT: '' }, encoding: 'utf8', timeout: 85_000,
  });
  const processes = [];
  let proxy, resume;
  t.after(async () => {
    resume?.();
    try {
      await Promise.all(processes.map(item => item.stop()));
      if (proxy?.listening) {
        proxy.closeAllConnections();
        await new Promise(resolve => proxy.close(resolve));
      }
    } finally {
      try { compose('down', '-v', '--timeout', '3'); }
      finally { await rm(directory, { recursive: true, force: true }); }
    }
  });
  compose('up', '-d', '--wait', '--wait-timeout', '65', 'clickhouse');
  const clickhouse = 'http://' + compose('port', 'clickhouse', '8123').trim();
  const probe = join(directory, 'receipt-probe.mjs');
  await writeFile(probe, receiptProbe);
  let blockedWrites = 0;
  let blockProjection = false;
  let hideCheckpoint = false;
  let proxyFailure = '';
  let pauseProjectionRead;
  // ClickHouse's multipart queries carry SQL in the URL, which can exceed Node's default header limit.
  proxy = createHttpServer({ maxHeaderSize: 128 * 1024 }, async (request, response) => {
    response.setHeader('Connection', 'close');
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const target = new URL(request.url, clickhouse);
      const sql = target.searchParams.get('query') ?? body.toString('utf8');
      if (blockProjection && /\bINSERT\s+INTO\s+observation_trace_visibility\b/i.test(sql)) {
        blockedWrites++;
        response.writeHead(503).end('integration fixture delayed the visibility projection');
        return;
      }
      if (hideCheckpoint && /^SELECT\s[\s\S]*\bFROM observation_trace_visibility_checkpoints\b/i.test(sql.trim())) {
        response.writeHead(200).end('');
        return;
      }
      const pause = pauseProjectionRead && /\bobservation_trace_visibility\b/.test(sql)
        && /\bobservation_trace_summaries\b/.test(sql) && !/\bINSERT\s+INTO\b/i.test(sql) ? pauseProjectionRead : undefined;
      if (pause) pauseProjectionRead = undefined;
      const headers = { Connection: 'close' };
      if (request.headers['content-type']) headers['Content-Type'] = request.headers['content-type'];
      const result = await fetch(target, {
        method: request.method, headers, body: body.length ? body : undefined,
        signal: AbortSignal.timeout(12_000),
      });
      const bytes = Buffer.from(await result.arrayBuffer());
      if (!result.ok) proxyFailure = `${result.status} ${sql.split('\n')[0]}\n${bytes.toString()}`;
      if (pause) {
        pause.entered();
        await pause.release;
      }
      response.writeHead(result.status, { 'Content-Type': result.headers.get('content-type') ?? 'text/plain' }).end(bytes);
    } catch (error) {
      proxyFailure = String(error);
      response.writeHead(502).end(String(error));
    }
  });
  const proxyAddress = 'http://127.0.0.1:' + await listen(proxy);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(API_|WORKER_|STORAGE_|LOG_|OBSERVATION_|EVALUATION_|DIAGNOSIS_|PLATFORM_|OPTIMIZATION_|CLICKHOUSE_|SQLITE_|POSTGRESQL_|OPENGAUSS_)/.test(key)));
  Object.assign(env, {
    SQLITE_PATH: join(directory, 'test.sqlite'), CLICKHOUSE_URL: proxyAddress, PLATFORM_LOG_DIRECTORY: '',
    PLATFORM_BOOTSTRAP_TOKEN: randomUUID() + randomUUID(), PLATFORM_ARTIFACT_DIRECTORY: join(directory, 'artifacts'),
    WORKER_FALLBACK_MS: '250', API_HOST: '127.0.0.1',
    PLATFORM_LOCAL_ACCOUNT: '1', PLATFORM_PUBLIC_URL: origin,
    PLATFORM_LOCAL_ACCOUNT_ADMIN: 'owner', PLATFORM_LOCAL_ACCOUNT_PASSWORD: 'visibility-admin-password',
  });
  try {
    await promisify(execFile)(process.execPath, ['--import', 'tsx', 'apps/server/src/bootstrap/migrate-observation.ts'],
      { cwd: root, env, timeout: 45_000 });
  } catch (error) {
    throw new Error(`Migration failed\n${error.stdout}\n${proxyFailure}`, { cause: error });
  }
  const [first, second] = await Promise.all([platform(env, probe, processes), platform(env, probe, processes)]);
  const logs = () => [...processes.map(item => item.log()), proxyFailure].join('\n');

  async function request(instance, path, { cookie, method, body } = {}) {
    const headers = { Origin: origin, 'x-trace-visibility-probe': '1' };
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(instance.host + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(8_000),
    });
    const text = await response.text();
    return {
      status: response.status, body: text ? JSON.parse(text) : undefined,
      cookies: response.headers.getSetCookie(), receipts: Number(response.headers.get('x-trace-visibility-receipts') ?? NaN),
    };
  }
  function cookieOf(result, name = 'ai_account_session') {
    const cookie = result.cookies.find(value => value.startsWith(name + '='));
    assert.ok(cookie, JSON.stringify(result.body));
    return cookie.split(';')[0];
  }
  async function bodyOf(instance, path, options, status = 200) {
    const result = await request(instance, path, options);
    assert.equal(result.status, status, path + ' ' + JSON.stringify(result.body) + '\n' + logs());
    return result.body;
  }
  const login = (username, password) => request(first, '/v1/auth/apikey', { method: 'POST', body: { username, password } });
  const admin = cookieOf(await login('owner', env.PLATFORM_LOCAL_ACCOUNT_PASSWORD));
  async function member(username) {
    const created = await bodyOf(second, '/v1/access/admin/accounts', { cookie: admin, method: 'POST', body: { username } }, 201);
    const setup = await login(username, created.initialPassword);
    assert.equal(setup.body.state, 'password_setup', JSON.stringify(setup.body));
    const password = await request(second, '/v1/auth/password', {
      cookie: cookieOf(setup, 'ai_password_setup'), method: 'POST', body: { newPassword: 'valid-password-' + username },
    });
    assert.equal(password.status, 204, JSON.stringify(password.body));
    return cookieOf(password);
  }
  const alpha = await member('alpha');
  const beta = await member('beta');
  const mixed = traceId(1), withChild = traceId(2), unrelated = traceId(3);
  const child = spanId(4);
  const timestamp = BigInt(Date.now()) * 1_000_000n;
  function span(trace, id, name, parentSpanId, attributes = []) {
    return {
      traceId: trace, spanId: id, ...(parentSpanId ? { parentSpanId } : {}), name,
      startTimeUnixNano: String(timestamp), endTimeUnixNano: String(timestamp + 75_000_000n),
      attributes: [{ key: 'agent_insight.framework', value: { stringValue: 'visibility-test' } }, ...attributes],
    };
  }
  async function upload(cookie, spans) {
    const body = { resourceSpans: [{ scopeSpans: [{ spans }] }] };
    const accepted = await bodyOf(first, base + '/traces', { cookie, method: 'POST', body }, 202);
    return eventually(() => bodyOf(second, base + '/trace-batches/' + accepted.receiptId, { cookie }),
      receipt => receipt.state === 'indexed', logs);
  }
  function listed(instance, cookie, path = listPath) {
    return request(instance, path, { cookie }).then(result => {
      assert.equal(result.status, 200, JSON.stringify(result.body) + '\n' + logs());
      assert.ok(Number.isInteger(result.receipts));
      return result;
    });
  }
  async function views(instance) {
    return Promise.all([alpha, beta, admin].map(async cookie => ({
      list: await listed(instance, cookie),
      stats: await listed(instance, cookie, statsPath),
    })));
  }
  const withoutProbe = results => results.map(({ list, stats }) => [list.body, stats.body]);

  blockProjection = true;
  await upload(alpha, [
    span(mixed, spanId(1), 'alpha private trace root'),
    span(withChild, spanId(3), 'alpha only trace'),
    span(withChild, child, 'subagent to delete', spanId(3), [{ key: 'kind', value: { stringValue: 'agent' } }]),
    span(withChild, spanId(5), 'tool to delete', child, [{ key: 'kind', value: { stringValue: 'tool' } }]),
  ]);
  await upload(beta, [
    span(mixed, spanId(2), 'beta private trace root'),
    span(unrelated, spanId(6), 'beta only trace'),
  ]);
  await eventually(() => blockedWrites, count => count > 0, logs);
  const fallback = await views(second);
  assert.ok(fallback.every(({ list, stats }) => list.receipts > 0 && stats.receipts > 0));
  const secondPage = base + '/observation-data?scope=all&page=2&limit=1';
  const fallbackPage = await listed(second, beta, secondPage);
  assert.ok(fallbackPage.receipts > 0);
  assert.equal(fallbackPage.body.items.length, 1);
  const ownedIds = view => [...new Set(view.list.body.items.map(item => item.traceId))].sort();
  assert.deepEqual(fallback.map(ownedIds), [[mixed, withChild], [mixed, unrelated], [mixed, withChild, unrelated]]);
  const memberA = fallback[0].list.body.items.find(row => row.traceId === mixed);
  const memberB = fallback[1].list.body.items.find(row => row.traceId === mixed);
  assert.match(JSON.stringify(memberA), /alpha private trace root/);
  assert.doesNotMatch(JSON.stringify(memberA), /beta private trace root/);
  assert.match(JSON.stringify(memberB), /beta private trace root/);
  assert.doesNotMatch(JSON.stringify(memberB), /alpha private trace root/);
  const shared = await bodyOf(second, base + '/traces/' + mixed, { cookie: admin });
  assert.deepEqual(shared.spans.map(item => item.name).sort(), ['alpha private trace root', 'beta private trace root']);

  blockProjection = false;
  const projected = await eventually(() => views(second),
    results => results.every(({ list, stats }) => list.receipts === 0 && stats.receipts === 0), logs);
  assert.deepEqual(withoutProbe(projected), withoutProbe(fallback));
  const projectedPage = await listed(second, beta, secondPage);
  assert.equal(projectedPage.receipts, 0);
  assert.deepEqual(projectedPage.body, fallbackPage.body);
  hideCheckpoint = true;
  const checkpointUnavailable = await views(second);
  assert.ok(checkpointUnavailable.every(({ list, stats }) => list.receipts > 0 && stats.receipts > 0));
  assert.deepEqual(withoutProbe(checkpointUnavailable), withoutProbe(projected));
  hideCheckpoint = false;
  assert.equal((await request(second, base + '/traces/' + unrelated, { cookie: alpha })).status, 404);
  const corrected = await bodyOf(second, base + '/data', {
    cookie: alpha, method: 'PATCH', body: { executionId: mixed, query: 'alpha edited private input' },
  });
  assert.equal(corrected.record.input, 'alpha edited private input');
  const editedPath = listPath + '&query=' + encodeURIComponent('alpha edited private input');
  assert.equal((await listed(second, alpha, editedPath)).body.items[0].traceId, mixed);
  assert.deepEqual((await listed(second, beta, editedPath)).body.items, []);
  const tag = await bodyOf(second, base + '/tags', {
    cookie: alpha, method: 'POST', body: { name: 'alpha visibility tag', kind: 'version', color: '#123456', description: null },
  }, 201);
  await bodyOf(second, base + '/executions/' + mixed + '/tags', { cookie: alpha, method: 'POST', body: { tagIds: [tag.id] } });
  const tagged = await listed(first, alpha, listPath + '&tagIds=' + tag.id);
  assert.equal(tagged.receipts, 0);
  assert.deepEqual(tagged.body.items.map(item => item.traceId), [mixed]);

  blockProjection = true;
  const partial = await bodyOf(first, base + '/data', { cookie: alpha, method: 'DELETE', body: { executionId: withChild + ':' + child } });
  assert.deepEqual(partial, { success: true, count: 1 });
  const partialList = await listed(second, alpha);
  assert.ok(partialList.receipts > 0, 'pending partial deletion must use receipt verification');
  assert.ok(partialList.body.items.some(item => item.traceId === withChild));
  assert.ok(!partialList.body.items.some(item => item.executionId === withChild + ':' + child));
  assert.deepEqual((await bodyOf(second, base + '/traces/' + withChild, { cookie: alpha })).spans.map(item => item.spanId), [spanId(3)]);
  blockProjection = false;
  const clean = await eventually(() => listed(second, alpha), result => result.receipts === 0, logs);
  assert.deepEqual(clean.body, partialList.body);

  const entered = new Promise(resolve => {
    const release = new Promise(done => { resume = done; });
    pauseProjectionRead = { entered: resolve, release };
  });
  const inFlight = listed(second, beta);
  inFlight.catch(() => {});
  const captured = await Promise.race([entered.then(() => true), delay(5_000, false, { ref: false })]);
  assert.ok(captured, 'expected to intercept a fast ClickHouse summary query\n' + logs());
  blockProjection = true;
  const whole = await bodyOf(first, base + '/data', { cookie: beta, method: 'DELETE', body: { executionId: unrelated } });
  assert.deepEqual(whole, { success: true, count: 1 });
  resume();
  const raced = await inFlight;
  assert.ok(raced.receipts > 0, 'a stale in-flight read must fall back after deletion');
  assert.ok(!raced.body.items.some(item => item.traceId === unrelated));
  assert.equal((await request(first, base + '/traces/' + unrelated, { cookie: admin })).status, 404);

  await Promise.all([first.stop(), second.stop()]);
  const restarted = await platform(env, probe, processes);
  const afterRestart = await listed(restarted, beta);
  assert.ok(afterRestart.receipts > 0, 'a restart with unsynced deletion must keep the safe query');
  assert.deepEqual(afterRestart.body, raced.body);
  blockProjection = false;
  const caughtUp = await eventually(() => views(restarted),
    results => results.every(({ list, stats }) => list.receipts === 0 && stats.receipts === 0), logs);
  assert.deepEqual(caughtUp.map(ownedIds), [[mixed, withChild], [mixed], [mixed, withChild]]);
  assert.deepEqual(caughtUp[1].list.body, raced.body);
});
