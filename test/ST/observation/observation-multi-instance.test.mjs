import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { mkdtemp, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { createServer as createSocketServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import 'tsx';
import { gzipSync } from 'node:zlib';
import protobuf from 'protobufjs';
import otlpSchema from '../../../packages/core/observation/adapters/otlp-schema.json' with { type: 'json' };

const otlp = protobuf.Root.fromJSON(otlpSchema);

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const require = createRequire(import.meta.url);
const basePath = '/v1/projects/default/observation';
const token = 'observation-' + randomUUID();
const leaseMs = 1800;
const transactionEngine = process.env.TEST_TRANSACTIONAL ?? 'opengauss';
const gaussPackageUrl = 'https://download.opengauss.org/archive_test/6.0.5/6.0.5B001-4k/arm/openGauss-Lite-6.0.5-openEuler20.03-aarch64.tar.gz';
const gaussPackageSha256 = '089fbd9b6b42e464a4a160a5c25aefe4c960b39e6a5cbdb9d4ebbc776e662e66';

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server.address().port;
}

async function unboundPort() {
  const server = createSocketServer();
  const port = await listen(server);
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

async function eventually(label, check, timeout = 25_000) {
  const expires = Date.now() + timeout;
  let last;
  while (Date.now() < expires) {
    try {
      const result = await check();
      if (result) return result;
    } catch (error) {
      last = error;
    }
    await delay(120);
  }
  throw new Error(label + ' did not become true', { cause: last });
}

async function bodyOf(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function json(response, status) {
  const body = await response.json();
  assert.equal(response.status, status, JSON.stringify(body));
  return body;
}

function errorContract(body) {
  assert.equal(typeof body.message, 'string');
  assert.equal(typeof body.retryable, 'boolean');
  for (const key of ['code', 'error_id', 'request_id']) {
    assert.match(body[key], /^\S+$/);
  }
  assert.ok(!('stack' in body) && !('cause' in body));
}

function request(base, path, { body, key, origin } = {}) {
  const headers = new Headers({ authorization: 'Bearer ' + token });
  if (body) headers.set('content-type', 'application/json');
  if (key) headers.set('idempotency-key', key);
  if (origin) headers.set('x-observation-source', origin);
  return fetch(base + basePath + path, {
    method: body ? 'POST' : 'GET', body, headers, signal: AbortSignal.timeout(12_000),
  });
}

function span(traceId, spanId, parentSpanId) {
  const startNs = BigInt(Date.now()) * 1_000_000n;
  return {
    traceId, spanId, parentSpanId, name: 'acceptance span ' + spanId,
    kind: 1, startTimeUnixNano: String(startNs), endTimeUnixNano: String(startNs + 1000n),
  };
}

function packet(spans) {
  return Buffer.from(JSON.stringify({
    resourceSpans: [{
      resource: { attributes: [{ key: 'service.name', value: { stringValue: 'acceptance' } }] },
      scopeSpans: [{ scope: { name: 'acceptance' }, spans }],
    }],
  }));
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function accept(base, key, body) {
  const receipt = await json(await request(base, '/traces', { body, key }), 202);
  assert.match(receipt.receiptId, /^\S+$/);
  assert.equal(receipt.sha256.replace(/^sha256:/, ''), sha256(body));
  return receipt;
}

async function receiptAt(base, id) {
  return json(await request(base, '/trace-batches/' + id), 200);
}

async function waitIndexed(base, receipt) {
  return eventually('receipt ' + receipt.receiptId + ' indexed', async () => {
    const current = await receiptAt(base, receipt.receiptId);
    assert.notEqual(current.state, 'failed');
    return current.state === 'indexed' && current;
  });
}

async function assertRaw(base, receipt, bytes) {
  const response = await request(base, '/trace-batches/' + receipt.receiptId + '/raw');
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
}

async function startProxy(t, handler) {
  const server = createServer(async (req, res) => {
    try {
      await handler(req, res);
    } catch (error) {
      res.destroy(error);
    }
  });
  const port = await listen(server);
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  return 'http://127.0.0.1:' + port;
}

async function gaussArchive(dir) {
  const override = process.env.TEST_OPENGAUSS_ARCHIVE;
  const path = override ? resolve(override) : join(dir, 'opengauss-lite.tgz');
  if (!override) {
    execFileSync('curl', ['-fLsS', '--retry', '2', '--max-time', '160', gaussPackageUrl, '-o', path],
      { timeout: 180_000 });
  }
  assert.equal(sha256(await readFile(path)), gaussPackageSha256, 'installed package checksum');
  return path;
}

function dockerProject(fixtureEnv) {
  const name = 'observation-st-' + randomUUID().slice(0, 12);
  return (...args) => execFileSync('docker', [
    'compose', '--project-name', name, '-f', 'deploy/compose/observation-acceptance.yaml',
    ...(transactionEngine === 'postgresql' ? ['--profile', 'postgresql'] : []), ...args,
  ], { cwd: repo, env: { ...process.env, ...fixtureEnv }, encoding: 'utf8', timeout: 210_000 });
}

async function launch(t, id, env, logDir, extra = {}) {
  const port = await unboundPort();
  const path = join(logDir, id + '.log');
  const file = openSync(path, 'a', 0o600);
  const processEnv = { ...process.env, ...env, ...extra, API_INSTANCE_ID: id, API_PORT: String(port) };
  let child;
  try {
    child = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/bootstrap/http.ts'], {
      cwd: repo, env: processEnv, detached: true, stdio: ['ignore', file, file],
    });
  } finally {
    closeSync(file);
  }
  const signal = signalName => {
    if (!child.pid) return;
    try {
      process.kill(-child.pid, signalName);
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  };
  t.after(() => signal('SIGKILL'));
  const base = 'http://127.0.0.1:' + port;
  await eventually('API ' + id + ' health', async () => {
    if (child.exitCode !== null) throw new Error(await readFile(path, 'utf8'));
    return (await fetch(base + '/health', { signal: AbortSignal.timeout(1000) })).ok;
  });
  return { base, path, signal };
}

function assertErrorLog(log, error, instanceId) {
  assert.ok(!log.includes(token), 'bearer token is absent from logs');
  const line = log.split('\n').find(entry => entry.includes(error.error_id));
  assert.ok(line, 'error_id locates a log line');
  assert.ok(line.includes(error.code), 'log contains the matching error code');
  assert.ok(line.includes(error.request_id), 'log contains the matching request_id');
  assert.ok(line.includes(instanceId), 'log contains the handling instance');
}

test('Trace ingest and recovery across two API instances and real ' + transactionEngine + ' and ClickHouse',
  { timeout: 450_000 }, async t => {
    assert.ok(['opengauss', 'postgresql'].includes(transactionEngine));
    const dir = await mkdtemp(join(tmpdir(), 'agent-insight-observation-st-'));
    t.diagnostic('Evidence: ' + dir);
    const [transactionPort, analyticalPort] = await Promise.all([unboundPort(), unboundPort()]);
    const fixtureEnv = {
      TEST_TRANSACTION_PORT: String(transactionPort),
      TEST_ANALYTICAL_PORT: String(analyticalPort),
    };
    if (transactionEngine === 'opengauss') fixtureEnv.TEST_OPENGAUSS_ARCHIVE = await gaussArchive(dir);
    const compose = dockerProject(fixtureEnv);
    t.after(() => compose('down', '-v', '--timeout', '3'));
    compose('up', '-d', '--wait', '--wait-timeout', '135', transactionEngine, 'clickhouse');
    const clickHouse = 'http://127.0.0.1:' + analyticalPort;
    const env = {
      STORAGE_TRANSACTIONAL_ADAPTER: transactionEngine,
      [transactionEngine === 'opengauss' ? 'OPENGAUSS_URL' : 'POSTGRESQL_URL']: transactionEngine === 'opengauss'
        ? 'postgres://obs_test:AcceptanceOnly9-@127.0.0.1:' + transactionPort + '/observation'
        : 'postgres://omm@127.0.0.1:' + transactionPort + '/postgres',
      CLICKHOUSE_URL: clickHouse,
      CLICKHOUSE_DATABASE: 'default',
      CLICKHOUSE_USER: '',
      CLICKHOUSE_PASSWORD: '',
      PLATFORM_ARTIFACT_DIRECTORY: join(dir, 'artifacts'),
      PLATFORM_BOOTSTRAP_TOKEN: token,
      PROJECT_ID: undefined,
      WORKER_LEASE_MS: String(leaseMs),
      PLATFORM_LOG_DIRECTORY: '',
      LOG_LEVEL: 'warn',
      API_HOST: '127.0.0.1',
    };
    const unmigrated = await launch(t, 'unmigrated', env, dir);
    assert.equal((await fetch(unmigrated.base + '/health')).status, 200);
    const beforeMigration = await json(await fetch(unmigrated.base + '/ready'), 503);
    errorContract(beforeMigration);
    assert.equal(beforeMigration.code, 'PLATFORM_STORAGE_NOT_READY');
    unmigrated.signal('SIGTERM');
    execFileSync('npm', ['run', 'observation:migrate'], {
      cwd: repo, env: { ...process.env, ...env }, timeout: 40_000,
    });
    const apiA = await launch(t, 'instance-a', env, dir);
    const apiB = await launch(t, 'instance-b', env, dir, { PROJECT_ID: 'default' });
    assert.equal((await json(await fetch(apiA.base + '/ready'), 200)).status, 'ready');
    assert.equal((await json(await fetch(apiB.base + '/ready'), 200)).status, 'ready');

    await t.test('unchanged migrations can be replayed and the exclusive schema lock pauses business writes',
      { skip: transactionEngine !== 'postgresql' }, async () => {
        const { schemaMigrationLock } = require('../../../packages/core/foundation/storage/adapters/transactional/postgresql/schema-guard.ts');
        const db = new pg.Client({ connectionString: (env.POSTGRESQL_URL || env.OPENGAUSS_URL), connectionTimeoutMillis: 2500 });
        await db.connect();
        let pending;
        try {
          const historySql = 'SELECT version, checksum, xmin::text AS inserted_by FROM agent_insight_schema_migrations ORDER BY version';
          const before = (await db.query(historySql)).rows;
          assert.ok(before.length > 0);
          execFileSync('npm', ['run', 'observation:migrate'], {
            cwd: repo, env: { ...process.env, ...env }, timeout: 40_000,
          });
          assert.deepEqual((await db.query(historySql)).rows, before);

          await db.query('SELECT pg_advisory_lock($1::bigint)', [schemaMigrationLock]);
          let finished = false;
          const bytes = packet([span(randomUUID().replaceAll('-', ''), 'e'.repeat(16))]);
          pending = accept(apiB.base, 'pause-write-during-migration', bytes).finally(() => { finished = true; });
          pending.catch(() => undefined);
          await eventually('business transaction waits for the migration lock', async () =>
            (await db.query(`SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted
               AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`)).rowCount > 0, 4_000);
          await delay(200);
          assert.equal(finished, false);
          assert.equal((await db.query('SELECT 1 FROM observation_batches WHERE receipt_key=$1',
            ['pause-write-during-migration'])).rowCount, 0);
          await db.query('SELECT pg_advisory_unlock($1::bigint)', [schemaMigrationLock]);
          await waitIndexed(apiB.base, await pending);
        } finally {
          await db.end();
          await pending?.catch(() => undefined);
        }
      });

    await t.test('the same credential binds identity to the authorized project on both instances', async () => {
      const headers = { authorization: 'Bearer ' + token };
      const identity = '/v1/projects/default/access/identity';
      const expected = { projectId: 'default', workspaceId: 'default', principalId: 'observation-api' };
      assert.deepEqual(await json(await fetch(apiA.base + identity, { headers }), 200), expected);
      assert.deepEqual(await json(await fetch(apiB.base + identity, { headers }), 200), expected);
      const missing = await json(await fetch(apiB.base + identity), 401);
      assert.equal(missing.code, 'AUTH_REQUIRED');
      const refused = await json(await fetch(apiB.base + '/v1/projects/other/access/identity', { headers }), 403);
      assert.equal(refused.code, 'PROJECT_FORBIDDEN');
      errorContract(refused);
    });

    await t.test('gzipped Protobuf Trace preserves original bytes and native nanos across instances', async () => {
      const id = randomUUID().replaceAll('-', '');
      const wireSpan = span(id, 'b5c0000000000003');
      const message = otlp.lookupType('opentelemetry.proto.collector.trace.v1.ExportTraceServiceRequest');
      const binary = message.encode(message.fromObject({ resourceSpans: [{ scopeSpans: [{
        spans: [{ ...wireSpan, traceId: Buffer.from(id, 'hex'), spanId: Buffer.from(wireSpan.spanId, 'hex'),
          attributes: [{ key: 'large', value: { intValue: '9007199254740993' } }] }],
      }] }] })).finish();
      const raw = gzipSync(binary);
      const upload = await fetch(apiA.base + basePath + '/traces', {
        method: 'POST', headers: { 'content-type': 'application/x-protobuf', 'content-encoding': 'gzip',
          'authorization': 'Bearer ' + token, 'idempotency-key': 'gzipped-binary' }, body: raw,
      });
      const receipt = await json(upload, 202);
      assert.equal(receipt.sha256, sha256(raw));
      await waitIndexed(apiB.base, receipt);
      await assertRaw(apiB.base, receipt, raw);
      const detail = await json(await request(apiB.base, '/traces/' + id), 200);
      assert.equal(detail.spans[0].startTimeUnixNano, wireSpan.startTimeUnixNano);
      assert.equal(detail.spans[0].attributes.large, '9007199254740993');
    });

    await t.test('Trace evidence captures the selected revision and replays the original reference after a later update', async () => {
      const trace = 'b5c00000000000000000000000000001';
      const root = 'b5c0000000000001';
      const first = await accept(apiA.base, 'snapshot-root', packet([span(trace, root)]));
      await waitIndexed(apiA.base, first);
      const initial = await json(await request(apiA.base, '/traces/' + trace), 200);
      const path = '/traces/' + trace + '/snapshots';
      const take = (base, key, revision) => request(base, path, { key, body: JSON.stringify({ revision }) });
      const [evidence, concurrent] = await Promise.all([
        take(apiA.base, 'evidence-1', initial.revision).then(response => json(response, 201)),
        take(apiB.base, 'evidence-1', initial.revision).then(response => json(response, 201)),
      ]);
      assert.deepEqual(evidence, concurrent);
      assert.equal(evidence.traceId, trace);
      assert.equal(evidence.revision, initial.revision);
      assert.match(evidence.artifact.digest, /^sha256:[0-9a-f]{64}$/);
      const initialExport = await request(apiA.base, '/traces/' + trace + '/export');
      assert.equal(initialExport.status, 200);
      assert.equal(evidence.artifact.digest, 'sha256:' + sha256(Buffer.from(await initialExport.arrayBuffer())));

      const child = await accept(apiA.base, 'snapshot-child', packet([span(trace, 'b5c0000000000002', root)]));
      await waitIndexed(apiB.base, child);
      const updated = await json(await request(apiB.base, '/traces/' + trace), 200);
      assert.notEqual(updated.revision, initial.revision);
      assert.deepEqual(await json(await take(apiB.base, 'evidence-1', initial.revision), 201), evidence);
      const stale = await json(await take(apiB.base, 'evidence-2', initial.revision), 409);
      assert.equal(stale.code, 'TRACE_REVISION_CHANGED');
      const changed = await json(await take(apiB.base, 'evidence-1', updated.revision), 409);
      assert.equal(changed.code, 'TRACE_SNAPSHOT_CONFLICT');
    });

    await t.test('lost response, exact retry, split spans, and file bytes through either API', async () => {
      let upstreamReceipt;
      const lostResponse = await startProxy(t, async (req, res) => {
        const body = await bodyOf(req);
        const upstream = await fetch(apiA.base + req.url, { method: 'POST', headers: req.headers, body });
        upstreamReceipt = await json(upstream, 202);
        res.destroy();
      });
      const id = '1'.repeat(32);
      const root = span(id, 'a'.repeat(16));
      const child = span(id, 'b'.repeat(16), root.spanId);
      const rootBytes = packet([root]);
      await assert.rejects(request(lostResponse, '/traces', { body: rootBytes, key: 'split-root' }));
      assert.ok(upstreamReceipt, 'A returned a durable receipt before response was dropped');
      const retried = await accept(apiB.base, 'split-root', rootBytes);
      assert.equal(retried.receiptId, upstreamReceipt.receiptId);
      const collision = await json(await request(apiB.base, '/traces', { body: packet([child]), key: 'split-root' }), 409);
      errorContract(collision);
      const childReceipt = await accept(apiB.base, 'split-child', packet([child]));
      await waitIndexed(apiA.base, retried);
      await waitIndexed(apiB.base, childReceipt);
      await assertRaw(apiB.base, retried, rootBytes);
      const first = await json(await request(apiA.base, '/traces/' + id), 200);
      assert.deepEqual(await json(await request(apiB.base, '/traces/' + id), 200), first);
      assert.deepEqual(first.spans.map(s => [s.spanId, s.parentSpanId || null]).sort(), [
        [root.spanId, null], [child.spanId, root.spanId],
      ]);
      const denied = await fetch(apiB.base + basePath.replace('default', 'other') + '/traces/' + id,
        { headers: { authorization: 'Bearer ' + token } });
      assert.ok([403, 404].includes(denied.status));
      errorContract(await denied.json());
      const deniedRaw = await fetch(apiB.base + basePath.replace('default', 'other') +
        '/trace-batches/' + retried.receiptId + '/raw', { headers: { authorization: 'Bearer ' + token } });
      assert.ok([403, 404].includes(deniedRaw.status));
      errorContract(await deniedRaw.json());
    });

    await t.test('safe error response joins protected log by error and request IDs', async () => {
      const privateText = 'fixture-raw-prompt-' + randomUUID();
      const raw = Buffer.from('{"raw":"' + privateText);
      const error = await json(await request(apiA.base, '/traces/imports', { body: raw }), 400);
      errorContract(error);
      const log = await eventually('request error logged', async () => {
        const contents = await readFile(apiA.path, 'utf8');
        return contents.includes(error.error_id) && contents;
      });
      assertErrorLog(log, error, 'instance-a');
      assert.ok(!log.includes(privateText), 'raw request is absent from logs');
      assert.ok(!log.includes('Trace batch accepted'), 'default warn mode omits info records');
    });

    await t.test('Trace bundle imports on A and can be read on B', async () => {
      const timestamp = new Date().toISOString();
      const rootExecutionId = 'acceptance-file-root';
      const raw = Buffer.from(JSON.stringify({
        format: 'agent-insight.trace-bundle', version: 1, rootExecutionId,
        executions: [
          { execution: { id: rootExecutionId, timestamp, query: 'acceptance file root' }, session: null },
          { execution: { id: 'acceptance-file-child', parentExecutionId: rootExecutionId, timestamp }, session: null },
        ],
      }));
      const imported = await json(await request(apiA.base, '/traces/imports', { body: raw }), 201);
      assert.equal(imported.executionCount, 2);
      assert.equal(imported.subagentCount, 1);
      const detail = await json(await request(apiB.base, '/traces/' + imported.rootExecutionId), 200);
      assert.equal(detail.spans.length, 2);
      const root = detail.spans.find(item => !item.parentSpanId);
      assert.ok(root);
      const child = detail.spans.find(item => item.parentSpanId === root.spanId);
      assert.ok(child);
      const listed = await json(await request(apiB.base, '/traces'), 200);
      assert.ok(listed.items.some(item => item.traceId === imported.rootExecutionId));
    });

    await t.test('exports an indexed Trace and restores its exact Span snapshot through another instance', async () => {
      const traceId = 'e'.repeat(32);
      const root = span(traceId, 'e'.repeat(16));
      const tool = {
        ...span(traceId, 'f'.repeat(16), root.spanId),
        attributes: [{ key: 'tokens', value: { intValue: '9007199254740993' } }],
      };
      const receipt = await accept(apiA.base, 'export-roundtrip', packet([root, tool]));
      await waitIndexed(apiB.base, receipt);
      const detail = await json(await request(apiA.base, '/traces/' + traceId), 200);
      const exportPath = '/traces/' + traceId + '/export';
      const response = await request(apiB.base, exportPath);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-disposition'), 'attachment; filename="trace-' + traceId + '.json"');
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const bundle = Buffer.from(await response.arrayBuffer());
      assert.deepEqual(JSON.parse(bundle), { format: 'agent-insight.trace-bundle', version: 2, traceId, spans: detail.spans });
      assert.deepEqual(Buffer.from(await (await request(apiA.base, exportPath)).arrayBuffer()), bundle);

      const restored = await json(await request(apiA.base, '/traces/imports', { body: bundle }), 201);
      assert.notEqual(restored.rootExecutionId, traceId);
      assert.equal(restored.spanCount, 2);
      assert.deepEqual(await json(await request(apiB.base, '/traces/imports', { body: bundle }), 201), restored);
      const copied = await json(await request(apiB.base, '/traces/' + restored.rootExecutionId), 200);
      assert.deepEqual(copied.spans, detail.spans.map(value => ({ ...value, traceId: restored.rootExecutionId })));

      const wrongProject = await fetch(apiB.base + basePath.replace('default', 'other') + exportPath,
        { headers: { authorization: 'Bearer ' + token } });
      assert.ok([403, 404].includes(wrongProject.status));
      errorContract(await wrongProject.json());
      errorContract(await json(await request(apiB.base, '/traces/' + 'f'.repeat(32) + '/export'), 404));
    });

    await t.test('failure on the second statement rolls back the first receipt write', async () => {
      const db = new pg.Client({ connectionString: (env.POSTGRESQL_URL || env.OPENGAUSS_URL), connectionTimeoutMillis: 2500 });
      await db.connect();
      const id = '5'.repeat(32);
      const bytes = packet([span(id, 'd'.repeat(16))]);
      try {
        await db.query(
          "ALTER TABLE observation_trace_batches ADD CONSTRAINT test_reject_trace CHECK (trace_id <> '" + id + "')",
        );
        try {
          const rejected = await json(await request(apiA.base, '/traces', { body: bytes, key: 'atomic-rollback' }), 503);
          errorContract(rejected);
          const queryResult = await db.query('SELECT COUNT(*) AS count FROM observation_batches WHERE receipt_key = $1',
            ['atomic-rollback']);
          assert.equal(Number(queryResult.rows[0].count), 0);
        } finally {
          await db.query('ALTER TABLE observation_trace_batches DROP CONSTRAINT test_reject_trace');
        }
        const receipt = await accept(apiB.base, 'atomic-rollback', bytes);
        await waitIndexed(apiB.base, receipt);
      } finally {
        await db.end();
      }
    });

    await t.test('a held row lock does not block acceptance of another receipt', async () => {
      const { Client } = await import('pg');
      const originalId = '6'.repeat(32);
      const original = await accept(apiA.base, 'hold-one-receipt', packet([span(originalId, 'a'.repeat(16))]));
      await waitIndexed(apiA.base, original);
      const db = new Client({ connectionString: (env.POSTGRESQL_URL || env.OPENGAUSS_URL) });
      await db.connect();
      try {
        await db.query('BEGIN');
        await db.query('SELECT receipt_id FROM observation_batches WHERE receipt_id=$1 FOR UPDATE', [original.receiptId]);
        const anotherId = '7'.repeat(32);
        const another = await accept(apiB.base, 'independent-receipt', packet([span(anotherId, 'b'.repeat(16))]));
        await waitIndexed(apiB.base, another);
      } finally {
        await db.query('ROLLBACK').finally(() => db.end());
      }
    });

    await t.test('ClickHouse unavailable, durable acceptance, and takeover after killing A', async () => {
      apiB.signal('SIGSTOP');
      compose('stop', '-t', '2', 'clickhouse');
      await eventually('ClickHouse outage observed by readiness', async () => {
        const reply = await fetch(apiA.base + '/ready');
        return reply.status === 503 && (await reply.json()).code === 'PLATFORM_ANALYTICAL_NOT_READY';
      });
      assert.equal((await fetch(apiA.base + '/health')).status, 200);
      const id = '2'.repeat(32);
      const root = span(id, 'f'.repeat(16));
      root.attributes = [{ key: 'toolCallCount', value: { intValue: '6' } }, { key: 'llmCallCount', value: { intValue: '4' } }];
      const child = span(id, 'c'.repeat(16), root.spanId);
      child.attributes = [{ key: 'gen_ai.operation.name', value: { stringValue: 'invoke_agent' } }];
      const model = span(id, 'b'.repeat(16), child.spanId);
      model.attributes = [{ key: 'gen_ai.operation.name', value: { stringValue: 'chat' } }];
      const tool = span(id, 'a'.repeat(16), model.spanId);
      tool.attributes = [{ key: 'gen_ai.operation.name', value: { stringValue: 'execute_tool' } }];
      const bytes = packet([root, child, model, tool]);
      const receipt = await accept(apiA.base, 'analytics-outage', bytes);
      assert.equal((await receiptAt(apiA.base, receipt.receiptId)).state, 'accepted');
      await assertRaw(apiA.base, receipt, bytes);
      const pending = await json(await request(apiA.base, '/traces/' + id), 409);
      assert.equal(pending.code, 'TRACE_INDEXING');
      const erroredReceipt = await eventually('worker recorded retryable ClickHouse error', async () => {
        const stored = await receiptAt(apiA.base, receipt.receiptId);
        assert.equal(stored.state, 'accepted');
        return stored.errorId && stored;
      });
      const logLine = (await readFile(apiA.path, 'utf8')).split('\n').find(line => line.includes(erroredReceipt.errorId));
      assert.ok(logLine?.includes('TRACE_ANALYTICAL_UNAVAILABLE') && logLine.includes(receipt.receiptId));
      apiA.signal('SIGKILL');
      compose('up', '-d', '--wait', '--wait-timeout', '40', 'clickhouse');
      apiB.signal('SIGCONT');
      await eventually('ClickHouse recovery restores readiness', async () => (await fetch(apiB.base + '/ready')).ok);
      await waitIndexed(apiB.base, receipt);
      await assertRaw(apiB.base, receipt, bytes);
      const detail = await json(await request(apiB.base, '/traces/' + id), 200);
      assert.equal(detail.spans.length, 4);
      const summaries = await json(await request(apiB.base, '/observation-data?scope=all&traceId=' + id), 200);
      assert.deepEqual(summaries.items.map(row => [row.executionId, row.spanCount, row.toolCallCount, row.llmCalls])
        .sort(([a], [b]) => a.localeCompare(b)), [[id, 4, 6, 4], [id + ':' + child.spanId, 3, 1, 1]]);
    });

    await t.test('old worker cannot publish after a newer worker takes its expired lease', async () => {
      const id = '3'.repeat(32);
      let finishInsert;
      const firstInsertHeld = new Promise(resolve => { finishInsert = resolve; });
      let acknowledge;
      const release = new Promise(resolve => { acknowledge = resolve; });
      let held = false;
      const delayedAnalytics = await startProxy(t, async (req, res) => {
        const body = await bodyOf(req);
        const target = new URL(req.url, clickHouse);
        const headers = new Headers(req.headers);
        headers.delete('host');
        const query = target.searchParams.get('query') || body.toString('utf8', 0, 250);
        const upstream = await fetch(target, {
          method: req.method, headers,
          body: ['GET', 'HEAD'].includes(req.method) ? undefined : body,
        });
        const original = Buffer.from(await upstream.arrayBuffer());
        if (!held && upstream.ok && /^\s*INSERT INTO observation_spans\b/i.test(query) &&
          body.includes('"trace_id":"' + id + '"')) {
          held = true;
          finishInsert();
          await release;
        }
        res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'text/plain' });
        res.end(original);
      });
      apiB.signal('SIGSTOP');
      const delayed = await launch(t, 'stalled-a', env, dir, { CLICKHOUSE_URL: delayedAnalytics });
      try {
        const root = span(id, '1'.padStart(16, '0'));
        const children = Array.from({ length: 1000 }, (_, index) =>
          span(id, (index + 2).toString(16).padStart(16, '0'), root.spanId));
        const receipt = await accept(delayed.base, 'stale-fence', packet([root, ...children]));
        await Promise.race([firstInsertHeld, delay(12_000, undefined, { ref: false }).then(() => {
          assert.fail('first ClickHouse insert did not reach the real engine');
        })]);
        assert.equal((await receiptAt(delayed.base, receipt.receiptId)).state, 'accepted');
        assert.equal((await request(delayed.base, '/traces/' + id)).status, 409);
        delayed.signal('SIGSTOP');
        await delay(leaseMs * 2);
        apiB.signal('SIGCONT');
        await waitIndexed(apiB.base, receipt);
        acknowledge();
        delayed.signal('SIGCONT');
        await eventually('old lease rejected', async () => (await readFile(delayed.path, 'utf8')).includes('TRACE_STALE_LEASE'));
        const detail = await json(await request(apiB.base, '/traces/' + id), 200);
        assert.equal(new Set(detail.spans.map(s => s.spanId)).size, 1001);
        assert.equal(detail.spans.length, 1001);
      } finally {
        acknowledge();
        delayed.signal('SIGCONT');
        apiB.signal('SIGCONT');
      }
    });

    await t.test('transaction outage refuses acknowledgement and the same submission succeeds after restart', async () => {
      const { Client } = await import('pg');
      const blocker = new Client({ connectionString: (env.POSTGRESQL_URL || env.OPENGAUSS_URL) });
      const monitor = new Client({ connectionString: (env.POSTGRESQL_URL || env.OPENGAUSS_URL) });
      blocker.on('error', () => {});
      monitor.on('error', () => {});
      await Promise.all([blocker.connect(), monitor.connect()]);
      const id = '4'.repeat(32);
      const bytes = packet([span(id, 'd'.repeat(16))]);
      let failed;
      try {
        await blocker.query('BEGIN');
        await blocker.query('LOCK TABLE observation_batches IN ACCESS EXCLUSIVE MODE');
        const inFlight = request(apiB.base, '/traces', { body: bytes, key: 'tx-outage' });
        void inFlight.catch(() => {});
        await eventually('accept is active on the database connection when the engine stops', async () => {
          const active = await monitor.query("SELECT count(*) AS count FROM pg_stat_activity WHERE state='active' AND query LIKE 'INSERT INTO observation_batches%'");
          return Number(active.rows[0].count) > 0;
        }, 6_000);
        // Graceful shutdown can release the blocking session while the pending writer can still commit.
        compose('kill', '-s', 'SIGKILL', transactionEngine);
        failed = await json(await inFlight, 503);
      } finally {
        await Promise.all([blocker.end(), monitor.end()]);
      }
      errorContract(failed);
      assert.equal(failed.retryable, true);
      await eventually('transaction outage observed by readiness', async () => {
        const reply = await fetch(apiB.base + '/ready');
        return reply.status === 503 && (await reply.json()).code === 'PLATFORM_TRANSACTIONAL_NOT_READY';
      });
      compose('up', '-d', '--wait', '--wait-timeout', '45', transactionEngine);
      await eventually('transaction recovery restores readiness', async () => (await fetch(apiB.base + '/ready')).ok);
      const receipt = await eventually('transaction engine available to B', () => accept(apiB.base, 'tx-outage', bytes));
      await waitIndexed(apiB.base, receipt);
      await assertRaw(apiB.base, receipt, bytes);
    });
  });
