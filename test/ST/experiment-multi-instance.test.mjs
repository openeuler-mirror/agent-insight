import { strict as assert } from 'node:assert';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

async function start(t, env) {
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  const process = spawn('node', ['--import', 'tsx', 'apps/server/src/bootstrap/http.ts'], {
    cwd: root, env: { ...env, OBS_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  process.stdout.on('data', data => { output = (output + data).slice(-5000); });
  process.stderr.on('data', data => { output = (output + data).slice(-5000); });
  const closed = new Promise(resolve => process.once('close', resolve));
  t.after(async () => {
    if (process.exitCode !== null) return;
    process.kill('SIGTERM');
    const cutoff = new AbortController();
    try {
      if (await Promise.race([closed.then(() => false), delay(3000, true, { signal: cutoff.signal })])) {
        process.kill('SIGKILL');
        await closed;
      }
    } finally {
      cutoff.abort();
    }
  });
  for (let attempt = 0; attempt < 40; attempt++) {
    if (process.exitCode !== null) break;
    try {
      if ((await fetch(origin + '/health', { signal: AbortSignal.timeout(1000) })).ok) return { origin, log: () => output };
    } catch {
      // The process can still be binding its socket.
    }
    await delay(100);
  }
  throw new Error('The platform did not become healthy\n' + output);
}

async function startModelFixture(t, directory) {
  const requests = [];
  let releaseHold;
  const holdClosed = new Promise(resolve => { releaseHold = resolve; });
  const server = createHttpServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const input = JSON.parse(Buffer.concat(chunks).toString());
      if (req.url !== '/v1/chat/completions' || input.model !== 'test') {
        res.writeHead(404).end();
        return;
      }
      requests.push(input);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (input.messages.some(message => message.role === 'user' && message.content === 'Hold this evaluation open.')) {
        res.on('close', releaseHold);
        res.write(': waiting for cancellation\n\n');
        return;
      }
      for (const [delta, finish_reason] of [[{ role: 'assistant', content: 'Shipped' }, null], [{}, 'stop']]) {
        res.write('data: ' + JSON.stringify({
          id: 'experiment-fixture', object: 'chat.completion.chunk', model: 'test',
          choices: [{ index: 0, delta, finish_reason }],
        }) + '\n\n');
      }
      res.end('data: [DONE]\n\n');
    } catch {
      res.writeHead(400).end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(() => resolve()));
  });
  const configPath = join(directory, 'runtime-fixture.json');
  await writeFile(configPath, JSON.stringify({ providers: {
    fixture: {
      package: '@opencode/ai/providers/openai-compatible',
      settings: { baseURL: 'http://127.0.0.1:' + server.address().port + '/v1', apiKey: 'fixture-only' },
      models: { test: { name: 'Test', limit: { context: 8192, output: 512 } } },
    },
  } }), { mode: 0o600 });
  return { configPath, requests, holdClosed };
}

test('experiment execution and scores are reproducible across two platform instances', { timeout: 180_000 }, async t => {
  const engine = process.env.OBS_TEST_TRANSACTIONAL ?? 'postgresql';
  assert.ok(['postgresql', 'opengauss'].includes(engine));
  if (engine === 'opengauss') assert.ok(process.env.OBS_TEST_OPENGAUSS_ARCHIVE, 'Provide the local openGauss Lite package');
  const project = 'experiments-st-' + randomUUID().slice(0, 12);
  const composeEnv = { ...process.env, OBS_TEST_TRANSACTION_PORT: '', OBS_TEST_ANALYTICAL_PORT: '' };
  function compose(...args) {
    return execFileSync('docker', ['compose', '-p', project, '-f', 'deploy/compose/observation-acceptance.yaml',
      ...engine === 'postgresql' ? ['--profile', 'postgresql'] : [], ...args],
      { cwd: root, env: composeEnv, encoding: 'utf-8', timeout: 90_000 });
  }
  t.after(() => compose('down', '-v', '--timeout', '3'));
  compose('up', '-d', '--wait', '--wait-timeout', '75', engine, 'clickhouse');
  const database = compose('port', engine, '5432').trim();
  const analytical = compose('port', 'clickhouse', '8123').trim();
  const token = randomUUID();
  const env = {
    ...process.env,
    OBS_DATABASE_URL: engine === 'postgresql' ? 'postgresql://omm@' + database + '/postgres' : 'postgresql://obs_test:AcceptanceOnly9-@' + database + '/observation',
    OBS_CLICKHOUSE_URL: 'http://' + analytical, OBS_CLICKHOUSE_DATABASE: 'default', OBS_CLICKHOUSE_USER: '', OBS_CLICKHOUSE_PASSWORD: '',
    OBS_PROJECT_ID: 'experiments', OBS_TOKEN: token, OBS_HOST: '127.0.0.1', OBS_LOG_DIRECTORY: '', OBS_LEASE_MS: '6000',
    OBS_ARTIFACT_DIRECTORY: await mkdtemp(join(tmpdir(), 'agent-insight-experiments-st-')),
  };
  const runtimeBinary = process.env.EXPERIMENT_TEST_OPENCODE_BINARY;
  const runtime = runtimeBinary ? await startModelFixture(t, env.OBS_ARTIFACT_DIRECTORY) : undefined;
  if (runtime) {
    env.EVALUATION_OPENCODE_BINARY = runtimeBinary;
    env.EVALUATION_OPENCODE_CONFIG = runtime.configPath;
    env.EVALUATION_OPENCODE_MODEL = 'fixture/test';
  } else {
    for (const property of ['BINARY', 'CONFIG', 'MODEL']) delete env['EVALUATION_OPENCODE_' + property];
  }
  execFileSync(process.execPath, ['--import', 'tsx', 'apps/server/src/bootstrap/migrate-observation.ts'], { cwd: root, env, timeout: 30_000 });
  const [first, second] = await Promise.all([start(t, env), start(t, env)]);
  const { origin: a } = first;
  const { origin: b } = second;
  const base = '/v1/projects/experiments';
  const path = base + '/evaluation/experiments';
  async function request(origin, route, { method, key, revision, body, authorized = true } = {}) {
    const headers = {};
    if (authorized) headers.Authorization = 'Bearer ' + token;
    if (key) headers['Idempotency-Key'] = key;
    if (revision) headers['If-Match'] = '"' + revision + '"';
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(origin + route, { method, headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(8000) });
    return [response.status, await response.json()];
  }

  async function ok(origin, route, status, options) {
    const [actual, result] = await request(origin, route, options);
    assert.equal(actual, status, [JSON.stringify(result), first.log(), second.log()].join('\n'));
    return result;
  }
  const datasetPath = base + '/evaluation/datasets';
  const dataset = await ok(a, datasetPath, 201, { method: 'POST', key: 'dataset', body: {
    name: 'Orders', cases: [{ id: 'order', input: 'Where is order A-1024?', expectedOutput: 'Shipped' }],
  } });
  const assets = { dataset: { id: dataset.id, revision: dataset.revision, digest: dataset.digest },
    evaluators: [{ key: 'preset-text-exact-match', version: '1.0.0' }] };

  async function complete(id) {
    const reportPath = path + '/' + id + '/report';
    for (let i = 0; i < 160; i++) {
      const report = await ok(b, reportPath, 200);
      if (report.job?.state === 'completed') {
        assert.deepEqual(await ok(a, reportPath, 200), report);
        return report;
      }
      assert.notEqual(report.job?.state, 'failed', [JSON.stringify(report.job), first.log(), second.log()].join('\n'));
      await delay(100);
    }
    throw new Error('The experiment did not complete');
  }

  await t.test('scores the selected Trace output against the pinned dataset revision', async () => {
    const imported = await ok(a, base + '/observation/traces/imports', 201, { method: 'POST', body: {
      format: 'agent-insight.trace-bundle', version: 1, rootExecutionId: 'experiment-root',
      executions: [{ execution: { id: 'experiment-root', query: 'Order A-1024', timestamp: '2026-11-27T00:00:01Z' },
        session: { interactions: [{ role: 'assistant', name: 'Answer', content: 'Shipped' }] } }],
    } });
    const trace = await ok(b, base + '/observation/traces/' + imported.rootExecutionId, 200);
    const span = trace.spans.find(item => item.name === 'Answer');
    assert.ok(span);
    const draft = { name: 'Score from Trace', plan: { ...assets, mode: 'score_only', evidence: [{
      caseId: 'order', traceId: trace.traceId, revision: trace.revision, spanId: span.spanId,
    }] } };
    const start = { method: 'POST', key: 'experiment-trace', body: draft };
    const [saved, replay] = await Promise.all([ok(a, path, 201, start), ok(b, path, 201, start)]);
    assert.equal(saved.state, 'draft');
    assert.deepEqual(replay, saved);
    assert.equal(saved.plan.cases, undefined);
    const collision = await ok(b, path, 409, { ...start, body: { ...draft, name: 'Changed' } });
    assert.equal(collision.code, 'EXPERIMENT_OPERATION_CONFLICT');
    await ok(b, datasetPath + '/' + dataset.id, 200, { method: 'PATCH', key: 'dataset-replace', revision: '1', body: {
      name: 'Orders', cases: [{ id: 'order', input: 'Where is order A-1024?', expectedOutput: 'Delivered' }],
    } });
    const runPath = path + '/' + saved.id + '/runs';
    const run = { method: 'POST', key: 'start-trace' };
    const [issued, duplicate] = await Promise.all([ok(a, runPath, 202, run), ok(b, runPath, 202, run)]);
    assert.deepEqual(issued, duplicate);
    const report = await complete(saved.id);
    assert.equal(report.job.id, issued.id);
    assert.equal(report.job.completedCases, 1);
    assert.equal(report.results[0].score, 100);
    assert.equal(report.results[0].evaluator.version, '1.0.0');
    assert.equal(report.experiment.plan.dataset.revision, '1');
    const refused = await ok(b, path.replace('/experiments/evaluation/', '/foreign/evaluation/') + '/' + saved.id + '/report', 403);
    assert.equal(refused.code, 'PROJECT_FORBIDDEN');
    const list = await ok(b, path, 200);
    assert.ok(list.items.some(item => item.id === saved.id && item.state === 'completed'));
  });

  await t.test('runs a real OpenCode process and scores its model response', { skip: !runtime }, async () => {
    const targets = await ok(a, base + '/evaluation/execution-targets', 200);
    assert.ok(targets.items.some(item => item.key === 'opencode'));
    const saved = await ok(b, path, 201, { method: 'POST', key: 'experiment-execute', body: {
      name: 'Execute and score', plan: { ...assets, mode: 'execute_then_score', executionTarget: 'opencode' },
    } });
    await ok(a, path + '/' + saved.id + '/runs', 202, { method: 'POST', key: 'start-execute' });
    const report = await complete(saved.id);
    assert.equal(report.results[0].score, 100);
    assert.equal(runtime.requests.length, 1, JSON.stringify(runtime.requests.map(call =>
      call.messages.map(message => ({ role: message.role, content: JSON.stringify(message.content).slice(0, 180) })))));
    const [call] = runtime.requests;
    assert.match(JSON.stringify(call.messages), /Where is order A-1024\?/);
    assert.equal(call.tools?.length ?? 0, 0);
  });

  await t.test('cancelling on another instance interrupts execution and prevents result publication', { skip: !runtime }, async () => {
    const input = 'Hold this evaluation open.';
    const pending = await ok(a, datasetPath, 201, { method: 'POST', key: 'pending-dataset', body: {
      name: 'Pending case', cases: [{ id: 'hold', input, expectedOutput: 'Shipped' }],
    } });
    const saved = await ok(b, path, 201, { method: 'POST', key: 'cancel-experiment', body: {
      name: 'Cancel during runtime', plan: { ...assets, mode: 'execute_then_score', executionTarget: 'opencode',
        dataset: { id: pending.id, revision: pending.revision, digest: pending.digest } },
    } });
    const experimentPath = path + '/' + saved.id;
    await ok(a, experimentPath + '/runs', 202, { method: 'POST', key: 'start-cancel' });
    for (let i = 0; i < 120 && runtime.requests.length < 2; i++) await delay(100);
    assert.ok(runtime.requests[1]?.messages.some(message => message.role === 'user' && message.content === input));
    const cancelled = await ok(b, experimentPath + '/cancellation', 200, { method: 'PUT' });
    assert.equal(cancelled.job.state, 'cancelled');
    const cutoff = new AbortController();
    try {
      assert.equal(await Promise.race([runtime.holdClosed.then(() => true), delay(8000, false, { signal: cutoff.signal })]), true);
    } finally {
      cutoff.abort();
    }
    const report = await ok(a, experimentPath + '/report', 200);
    assert.equal(report.job.state, 'cancelled');
    assert.deepEqual(report.results, []);
  });
});
