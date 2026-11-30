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
import pg from 'pg';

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
      if (req.url !== '/v1/chat/completions' || !['test', 'selected'].includes(input.model)) {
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
          id: 'experiment-fixture', object: 'chat.completion.chunk', model: input.model,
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
      models: {
        test: { name: 'Test', limit: { context: 8192, output: 512 } },
        selected: { name: 'Selected', limit: { context: 8192, output: 512 } },
      },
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
    EVALUATION_CUSTOM_EVALUATOR_MOCK: '0', EVALUATION_EXPERIMENT_FEEDBACK_MOCK: '0', EVALUATION_CONFIGURATION_MOCK: '0',
    EVALUATION_BATCH_MOCK: '0', EVALUATION_WORKBENCH_MOCK: '0', OPTIMIZATION_WORKSPACE_MOCK: '0',
    OBS_ARTIFACT_DIRECTORY: await mkdtemp(join(tmpdir(), 'agent-insight-experiments-st-')),
  };
  const trajectoryPrompts = [];
  let rejectNextPairedTrajectory = false;
  let heldTrajectoryRequest;
  const trajectoryProvider = createHttpServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (req.url !== '/v1/chat/completions' || body.model !== 'trajectory-fixture') {
      res.writeHead(404).end();
      return;
    }
    const prompt = body.messages.at(-1).content;
    trajectoryPrompts.push(prompt);
    const evidence = JSON.parse(prompt.split('\n').at(-1));
    if (evidence.caseInput === 'Hold trajectory judgement') {
      heldTrajectoryRequest = res;
      return;
    }
    const rejectPaired = evidence.referenceTrajectory && rejectNextPairedTrajectory;
    if (rejectPaired) rejectNextPairedTrajectory = false;
    const value = prompt.includes('Published rubric fixture v2') ? { score: 0, reason: 'Recorded custom rubric result' }
      : evidence.caseInput === 'Malformed fixture' || rejectPaired
      ? { invalid: true }
      : { dimensionScores: { completeness: evidence.referenceTrajectory ? 0.8 : null, toolChoice: 0.6, redundancy: 0.5 },
        resultEvaluationScore: 0, reasonText: 'Recorded fixture result', deviationSteps: [], rootCauseStep: null };
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }] }));
  });
  await new Promise(resolve => trajectoryProvider.listen(0, '127.0.0.1', resolve));
  t.after(() => { trajectoryProvider.closeAllConnections(); return new Promise(resolve => trajectoryProvider.close(resolve)); });
  const trajectoryProviderOrigin = 'http://127.0.0.1:' + trajectoryProvider.address().port;
  env.PLATFORM_MODEL_ALLOWED_ORIGINS = trajectoryProviderOrigin;
  env.EVALUATION_TRAJECTORY_MOCK = '0';
  env.EVALUATION_EXPERIMENT_TRAJECTORY_MOCK = '0';

  const runtimeBinary = process.env.EXPERIMENT_TEST_OPENCODE_BINARY;
  const runtime = runtimeBinary ? await startModelFixture(t, env.OBS_ARTIFACT_DIRECTORY) : undefined;
  const deviceToken = randomUUID();
  const deviceId = 'acceptance-device';
  if (runtime) {
    env.EVALUATION_OPENCODE_BINARY = runtimeBinary;
    env.EVALUATION_OPENCODE_CONFIG = runtime.configPath;
    env.EVALUATION_OPENCODE_MODEL = 'fixture/test';
    env.EVALUATION_DEVICE_ID = deviceId;
    env.EVALUATION_DEVICE_TOKEN = deviceToken;
  } else {
    for (const property of ['BINARY', 'CONFIG', 'MODEL']) delete env['EVALUATION_OPENCODE_' + property];
    delete env.EVALUATION_DEVICE_ID;
    delete env.EVALUATION_DEVICE_TOKEN;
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
    return [response.status, response.status === 204 ? undefined : await response.json()];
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

  await t.test('publishes custom evaluators and reads their Skill snapshots across instances', async () => {
    const evaluators = base + '/evaluation/user-evaluators';
    const imports = evaluators + '/skill-imports';
    const skillText = '---\nname: support-orders\n---\n# Verify the order state\n';
    const form = new FormData();
    form.append('paths', 'support-orders/SKILL.md');
    form.append('files', new Blob([skillText]), 'SKILL.md');
    form.append('paths', 'support-orders/asset.bin');
    form.append('files', new Blob([new Uint8Array([0, 255])]), 'asset.bin');
    const response = await fetch(a + imports, { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: form });
    assert.equal(response.status, 201);
    const imported = await response.json();
    assert.equal(imported.name, 'support-orders');
    assert.equal((await ok(b, imports + '/' + imported.importToken + '/files?path=SKILL.md', 200)).file.content, skillText);
    const evaluator = {
      id: 'browser-order-evaluator', name: 'OrderResponse', description: '', category: 'res', status: 'draft',
      evaluatorType: 'LLM', llmConfig: { systemPrompt: 'Review the answer against the reference.', skills: [
        { kind: 'local', name: imported.name, importToken: imported.importToken },
      ] },
    };
    assert.equal((await ok(a, evaluators, 200)).revision, '0');
    assert.equal((await ok(a, evaluators, 200, { method: 'PUT', revision: '0', body: { evaluators: [evaluator] } })).revision, '1');
    assert.equal((await ok(b, evaluators, 409, { method: 'PUT', revision: '0', body: { evaluators: [] } })).code,
      'CUSTOM_EVALUATOR_REVISION_CONFLICT');
    const endpoint = evaluators + '/' + evaluator.id;
    const published = await ok(b, endpoint + '/publications', 201, {
      method: 'POST', revision: '1', body: { evaluator, baseVersion: 1, note: 'Published from second node' },
    });
    assert.equal(published.selected.evaluator.llmConfig.skills[0].kind, 'snapshot');
    assert.equal((await ok(a, endpoint + '/versions?version=v1', 200)).selected.evaluator.status, 'draft');
    assert.equal((await ok(a, endpoint + '/skills/support-orders/files?version=v2&path=asset.bin', 200)).file.isText, false);
    assert.equal((await ok(a, endpoint + '/skills/support-orders/files?version=v2&path=SKILL.md', 200)).file.content, skillText);
  });

  await t.test('persists authored evaluation configuration and reports unavailable model analysis honestly', async () => {
    const config = base + '/evaluation/config';
    const criteria = [{ content: 'Compare the actual shipment status with the reference.', weight: 1 }];
    await ok(a, config, 200, { method: 'POST', key: 'import-eval-config', body: { configs: [{
      datasetType: 'outcome', standardAnswer: 'Shipped.', keyActions: criteria,
    }] } });
    const [manual] = (await ok(b, config, 200)).items;
    assert.equal(manual.parseStatus, 'completed');
    assert.equal(manual.extractedKeyActions[0].content, criteria[0].content);
    const draft = { datasetType: 'routing', query: 'Which Skill handles order lookup?', skill: 'support-orders' };
    const creation = { method: 'POST', key: 'create-eval-config', body: draft };
    const saved = await ok(a, config + '/create', 202, creation);
    assert.equal(saved.parseStatus, 'completed');
    assert.deepEqual(await ok(b, config + '/create', 202, creation), saved);
    assert.equal((await ok(b, config + '/create', 409, {
      ...creation, body: { ...draft, query: 'Different query' },
    })).code, 'EVALUATION_CONFIG_OPERATION_CONFLICT');
    const automatic = await ok(a, config + '/create', 202, {
      method: 'POST', key: 'create-with-doc', body: { datasetType: 'outcome', skill: 'support-orders', documentContent: 'Check the answer against our workflow.' },
    });
    assert.equal(automatic.parseStatus, 'failed');
    assert.equal(automatic.error.code, 'EVALUATION_CONFIG_MODEL_REQUIRED');
    assert.ok(automatic.error.error_id);
    assert.deepEqual(await ok(b, base + '/evaluation/configs/' + automatic.id + '/status', 200), automatic);
    await ok(a, config + '/reparse', 202, { method: 'POST', key: 'reparse-test', body: { id: automatic.id } });
    const reparseErrorCode = runtime ? 'EVALUATION_CONFIG_OUTCOME_MODEL_INVALID' : 'EVALUATION_CONFIG_MODEL_REQUIRED';
    const statusPath = base + '/evaluation/configs/' + automatic.id + '/status';
    let reparseStatus;
    for (let i = 0; i < 40; i++) {
      reparseStatus = await ok(b, statusPath, 200);
      if (reparseStatus.parseStatus === 'failed') break;
      await delay(100);
    }
    assert.equal(reparseStatus?.parseStatus, 'failed');
    assert.equal(reparseStatus.error.code, reparseErrorCode);
    const backfill = await ok(a, config + '/backfill-routing', runtime ? 200 : 503, { method: 'POST', key: 'backfill-test', body: {} });
    if (runtime) {
      assert.equal(backfill.failed, 1);
      assert.equal(backfill.results[0].error.code, 'EVALUATION_CONFIG_ROUTING_MODEL_INVALID');
    } else {
      assert.equal(backfill.code, 'EVALUATION_CONFIG_MODEL_REQUIRED');
    }
  });

  await t.test('scores recorded Traces using persisted references and real evaluator results across instances', async () => {
    const batchPath = base + '/diagnosis/batch-tasks';
    const newBatch = { method: 'POST', key: 'native-recorded-batch', body: { taskName: 'Recorded order replies',
      config: { sourceMode: 'trace', evaluators: assets.evaluators },
    } };
    const created = await ok(a, batchPath, 201, newBatch);
    assert.deepEqual(await ok(b, batchPath, 201, newBatch), created);
    assert.equal((await ok(b, batchPath, 409, { ...newBatch, body: { ...newBatch.body, taskName: 'Another batch' } })).code,
      'EVALUATION_BATCH_CONFLICT');
    const sources = [];
    for (const label of ['equal', 'different', 'no-reference']) {
      const executionId = 'recorded-batch-' + label;
      const imported = await ok(a, base + '/observation/traces/imports', 201, { method: 'POST', body: {
        format: 'agent-insight.trace-bundle', version: 1, rootExecutionId: executionId,
        executions: [{ execution: { id: executionId, query: 'Where is the order?', timestamp: '2026-11-27T00:00:01Z' },
          session: { interactions: [{ role: 'assistant', name: 'Answer', content: 'Shipped' }] } }],
      } });
      const trace = await ok(b, base + '/observation/traces/' + imported.rootExecutionId, 200);
      sources.push({ traceId: trace.traceId, revision: trace.revision, ...(label !== 'no-reference' && { reference: label === 'equal' ? 'Shipped' : 'Canceled' }) });
    }
    const task = batchPath + '/' + created.id;
    assert.equal((await request(a, task, { authorized: false }))[0], 401);
    assert.equal((await ok(b, task.replace('/projects/experiments/', '/projects/foreign/'), 403)).code, 'PROJECT_FORBIDDEN');
    const submit = { method: 'POST', key: 'score-recorded-batch', body: { action: 'evaluate', traces: sources } };
    const [accepted, replay] = await Promise.all([ok(a, task, 202, submit), ok(b, task, 202, submit)]);
    assert.deepEqual(accepted, replay);
    async function readCompleted(origin) {
      for (let attempt = 0; attempt < 100; attempt++) {
        const result = await ok(origin, task, 200);
        if (!result.activeRun && result.rows.length) return result;
        await delay(100);
      }
      assert.fail('recorded batch did not complete');
    }
    const completed = await readCompleted(b);
    const outcomes = new Map(completed.rows.map(row => [row.id, row]));
    assert.equal(outcomes.get(sources[0].traceId).score, 100);
    assert.equal(outcomes.get(sources[1].traceId).status, 'pass');
    assert.equal(outcomes.get(sources[1].traceId).score, 0);
    const rejected = outcomes.get(sources[2].traceId);
    assert.equal(rejected.status, 'fail');
    assert.equal(rejected.error.code, 'EVALUATION_BATCH_REFERENCE_REQUIRED');
    assert.ok(rejected.error.errorId);
    assert.equal(rejected.score, undefined);
    assert.equal(completed.rows.some(row => Object.hasOwn(row, 'reference')), false);
    await ok(a, task, 202, { method: 'POST', key: 'rescore-recorded-batch', body: { action: 'evaluate',
      traces: [{ ...sources[2], reference: 'Shipped' }],
    } });
    const fixed = await readCompleted(a);
    assert.equal(fixed.rows.find(row => row.id === sources[2].traceId).score, 100);
    await ok(b, task, 202, { method: 'POST', key: 'retry-recorded-batch', body: { action: 'retry-evaluate', caseIds: [sources[1].traceId] } });
    assert.equal((await readCompleted(a)).rows.find(row => row.id === sources[1].traceId).score, 0);
    const renamed = await ok(b, task, 200, { method: 'PATCH', body: { taskName: 'Reviewed orders' } });
    assert.equal(renamed.taskName, 'Reviewed orders');
    const all = await ok(a, base + '/diagnosis/debug-tasks?kind=batch', 200);
    assert.equal(all.items.find(row => row.id === created.id).taskName, renamed.taskName);

    const store = new pg.Client({ connectionString: env.OBS_DATABASE_URL });
    await store.connect();
    try {
      const { rows: [scope] } = await store.query('SELECT project_id, workspace_id, owner_id FROM evaluation_recorded_batches WHERE batch_id=$1',
        [created.id]);
      async function simulateLease(leaseUntil) {
        const runId = randomUUID();
        const token = randomUUID();
        await store.query(`INSERT INTO evaluation_recorded_batch_runs
          (project_id, workspace_id, owner_id, batch_id, run_id, sources_json, state, queued_at, lease_token, lease_until)
          VALUES ($1,$2,$3,$4,$5,$6,'running',clock_timestamp(),$7,$8)`,
        [scope.project_id, scope.workspace_id, scope.owner_id, created.id, runId,
          JSON.stringify([{ ...sources[0], reference: 'Canceled' }]), token, leaseUntil.toISOString()]);
        return runId;
      }
      const lostRun = await simulateLease(new Date(Date.now() - 5_000));
      const recovered = await readCompleted(b);
      assert.equal(recovered.rows.find(row => row.id === sources[0].traceId).score, 0, 'expired run must be reclaimed and re-scored');
      assert.equal((await store.query('SELECT state FROM evaluation_recorded_batch_runs WHERE run_id=$1', [lostRun])).rows[0].state, 'completed');
      const active = await simulateLease(new Date(Date.now() + 60_000));
      const abort = { method: 'POST', key: 'abort-recorded-batch', body: { action: 'abort' } };
      assert.deepEqual(await ok(a, task, 202, abort), { id: active, state: 'cancelled' });
      assert.deepEqual(await ok(b, task, 202, abort), { id: active, state: 'cancelled' });
      const { rows: [cancelled] } = await store.query('SELECT state, lease_token FROM evaluation_recorded_batch_runs WHERE run_id=$1', [active]);
      assert.deepEqual(cancelled, { state: 'cancelled', lease_token: null });
      assert.deepEqual((await ok(b, task, 200)).rows, recovered.rows);
    } finally {
      await store.end();
    }
  });

  await t.test('runs pinned batch dataset cases and scores saved Agent output across instances', async () => {
    const source = await ok(a, datasetPath, 201, { method: 'POST', key: 'native-batch-dataset', body: {
      name: 'Batch order states', cases: [
        { id: 'manual', input: 'What is the batch manual order status?', expectedOutput: 'Shipped' },
        { id: 'automatic', input: 'What is the automatic batch order status?', expectedOutput: 'Cancelled' },
      ],
    } });
    const route = base + '/diagnosis/batch-tasks';
    const config = { sourceMode: 'dataset', executionTarget: 'opencode', autoEval: false, evaluators: assets.evaluators,
      dataset: { id: source.id, revision: source.revision, digest: source.digest } };
    const create = { method: 'POST', key: 'native-manual-batch', body: { taskName: 'Manual scoring', config } };
    if (!runtime) {
      assert.equal((await ok(a, route, 503, create)).code, 'EVALUATION_BATCH_RUNTIME_UNAVAILABLE');
      return;
    }
    async function completed(origin, endpoint, caseId, status) {
      for (let attempt = 0; attempt < 150; attempt++) {
        const result = await ok(origin, endpoint, 200);
        const row = result.rows.find(row => row.id === caseId);
        if (!result.activeRun && row.status === status) return row;
        if (!result.activeRun && row.status === 'fail') assert.fail(JSON.stringify(row.error));
        await delay(100);
      }
      assert.fail('Dataset batch did not reach ' + status);
    }
    const manual = route + '/' + (await ok(a, route, 201, create)).id;
    const automatic = route + '/' + (await ok(b, route, 201, { method: 'POST', key: 'native-auto-batch',
      body: { taskName: 'Automatic scoring', config: { ...config, autoEval: true } } })).id;
    assert.deepEqual((await ok(b, manual, 200)).rows.map(row => row.status), ['pending', 'pending']);
    await ok(b, datasetPath + '/' + source.id, 204, { method: 'DELETE' });
    assert.equal(route + '/' + (await ok(b, route, 201, create)).id, manual);
    const start = { method: 'POST', key: 'native-manual-start', body: { action: 'start', caseIds: ['manual'] } };
    assert.deepEqual(...await Promise.all([ok(a, manual, 202, start), ok(b, manual, 202, start)]));
    assert.equal((await completed(b, manual, 'manual', 'executed')).canEvaluate, true);
    const calls = runtime.requests.length;
    await ok(b, manual, 202, { method: 'POST', key: 'native-manual-score', body: { action: 'retry-evaluate', caseIds: ['manual'] } });
    const scored = await completed(a, manual, 'manual', 'pass');
    assert.equal(scored.score, 100);
    assert.equal(runtime.requests.length, calls, 'retry-evaluate uses the prior output instead of running the Agent');
    assert.equal(Object.hasOwn(scored, 'execution'), false);
    await ok(a, automatic, 202, { method: 'POST', key: 'native-auto-start', body: { action: 'start', caseIds: ['automatic'] } });
    assert.equal((await completed(b, automatic, 'automatic', 'pass')).score, 0);
    assert.equal(runtime.requests.length, calls + 1);
  });

  await t.test('evaluates real indexed trajectories, pinned reference and retry across two instances', async () => {
    const settings = base + '/evaluation/settings';
    const configured = await ok(b, settings, 200, { method: 'POST', body: {
      action: 'saveModel', config: { name: 'Trajectory test provider', provider: 'custom',
        model: 'trajectory-fixture', protocol: 'openai-compatible', baseUrl: trajectoryProviderOrigin + '/v1', testTimeoutMs: 10000 },
    } });
    assert.ok(configured.activeConfigId);
    async function importTrace(query, suffix) {
      const id = 'trajectory-fixture-' + suffix;
      const accepted = await ok(a, base + '/observation/traces/imports', 201, { method: 'POST', body: {
        format: 'agent-insight.trace-bundle', version: 1, rootExecutionId: id,
        executions: [{ execution: { id, query, agentName: 'order-agent', timestamp: new Date().toISOString() },
          session: { interactions: [{ role: 'assistant', name: 'Answer', content: 'Shipped' }] } }],
      } });
      return ok(b, base + '/observation/traces/' + accepted.rootExecutionId, 200);
    }
    const selected = await importTrace('Where is order A-1024?', 'valid');
    const malformed = await importTrace('Malformed fixture', 'malformed');
    const trajectoryPath = base + '/evaluation/trajectory';
    const evaluators = ['preset-agent-trace-quality', 'preset-agent-task-completion'];
    const submit = { method: 'POST', key: 'standalone-trajectory-native', body: {
      taskTitle: 'Standalone recorded judgement', evaluators, input: { mode: 'traces', taskIds: [selected.traceId, malformed.traceId] },
    } };
    const [accepted, replay] = await Promise.all([ok(a, trajectoryPath + '/run', 202, submit), ok(b, trajectoryPath + '/run', 202, submit)]);
    assert.deepEqual(accepted, replay);
    assert.equal((await request(b, trajectoryPath + '/runs', { authorized: false }))[0], 401);
    assert.equal((await request(b, trajectoryPath.replace('/projects/experiments/', '/projects/denied/') + '/runs'))[0], 403);
    async function terminal(origin, path, count) {
      for (let attempt = 0; attempt < 60; attempt++) {
        const { results } = await ok(origin, path, 200);
        if (results.length === count && results.every(row => row.status === 'done' || row.status === 'failed' || row.status === 'cancelled')) return results;
        await delay(120);
      }
      assert.fail('Trajectory results did not complete');
    }
    const standalone = await terminal(b, trajectoryPath + '/results?runId=' + accepted.evaluatorRunId, 2);
    const actual = standalone.find(row => row.traceId === selected.traceId);
    assert.equal(actual.trajectoryScore, 0.564, JSON.stringify(actual));
    assert.equal(actual.resultEvaluationScore, 0);
    assert.equal(actual.traceAgentName, 'order-agent');
    assert.equal(actual.traceOutput, 'Shipped');
    assert.equal(actual.status, 'done');
    const invalid = standalone.find(row => row.traceId === malformed.traceId);
    assert.equal(invalid.status, 'failed');
    assert.equal(invalid.diagnostic.errorCode, 'TRAJECTORY_INVALID_JUDGE_RESULT');
    assert.ok(invalid.diagnostic.errorId);
    assert.equal(invalid.trajectoryScore, undefined);
    assert.equal((await ok(a, trajectoryPath + '/results/' + actual.id, 200)).trajectoryScore, actual.trajectoryScore);

    const reference = await ok(b, datasetPath, 201, { method: 'POST', key: 'trajectory-dataset', body: {
      name: 'Pinned dataset', datasetKind: 'trajectory',
      cases: [{ id: 'order-reference', input: 'Where is order A-1024?', expectedOutput: 'Shipped',
        trajectory: 'Read fulfillment record', evaluationFocus: 'Check the stated delivery status' }],
    } });
    rejectNextPairedTrajectory = true;
    const created = await ok(a, path + '/eval-traces', 202, { method: 'POST', key: 'native-trajectory-experiment', body: {
      taskTitle: 'Recorded dataset experiment', evaluators, input: { mode: 'pairs',
        dataset: { id: reference.id, revision: reference.revision, digest: reference.digest },
        pairs: [{ caseId: 'order-reference', taskId: selected.traceId }] },
    } });
    const experiment = path + '/' + created.experimentId;
    const resultsPath = path + '/eval-results?runId=' + created.experimentId;
    const [failed] = await terminal(b, resultsPath, 1);
    assert.equal(failed.status, 'failed');
    const retry = { method: 'POST', key: 'native-trajectory-case-retry' };
    const retryPath = experiment + '/cases/' + failed.caseId + '/retry';
    assert.deepEqual(await ok(b, retryPath, 202, retry), await ok(a, retryPath, 202, retry));
    const [evaluated] = await terminal(a, resultsPath, 1);
    assert.equal(evaluated.trajectoryScore, 0.67);
    assert.equal(evaluated.resultEvaluationScore, 0);
    assert.ok(trajectoryPrompts.some(prompt => prompt.includes('Read fulfillment record') && prompt.includes('Check the stated delivery status')));
    const report = await ok(b, experiment + '/report', 200);
    assert.equal(report.experiment.plan.evidence[0].revision, selected.revision);
    assert.equal(report.results.find(row => row.evaluator.key === evaluators[1]).score, 0);
    const snap = await ok(a, datasetPath + '/' + report.experiment.plan.dataset.id + '?revision=' + report.experiment.plan.dataset.revision, 200);
    assert.equal(snap.cases[0].expectedOutput, 'Shipped');
    const blocked = await ok(b, retryPath, 409, { ...retry, key: retry.key + '-again' });
    assert.equal(blocked.code, 'TRAJECTORY_RETRY_NOT_ALLOWED');

    const catalogueUrl = base + '/evaluation/user-evaluators';
    const catalogue = await ok(a, catalogueUrl, 200);
    const rubric = {
      id: 'trajectory-rubric-fixture', name: 'TrajectoryRubric', category: 'traj', status: 'draft', description: '',
      evaluatorType: 'LLM', llmConfig: { systemPrompt: 'Published rubric fixture v2 {{ input }}', model: configured.activeConfigId },
    };
    const drafted = await ok(a, catalogueUrl, 200, {
      method: 'PUT', revision: catalogue.revision, body: { evaluators: [...catalogue.evaluators, rubric] },
    });
    const published = await ok(b, catalogueUrl + '/' + rubric.id + '/publications', 201, {
      method: 'POST', revision: drafted.revision, body: { evaluator: rubric, baseVersion: 1 },
    });
    assert.equal(published.selected.id, 'v2');
    const customDraft = { taskTitle: 'Published trajectory rubric', evaluators: [rubric.id], input: { mode: 'traces', taskIds: [selected.traceId] } };
    const independentCustom = await ok(a, trajectoryPath + '/run', 202, {
      method: 'POST', key: 'custom-trajectory-standalone', body: customDraft,
    });
    const experimentCustom = await ok(b, path + '/eval-traces', 202, {
      method: 'POST', key: 'custom-trajectory-experiment', body: customDraft,
    });
    const [customStandaloneRow] = await terminal(b, trajectoryPath + '/results?runId=' + independentCustom.evaluatorRunId, 1);
    assert.equal(customStandaloneRow.customEvaluationScore, 0);
    assert.deepEqual(customStandaloneRow.customEvaluations, [{ evaluatorId: rubric.id, evaluatorName: rubric.name,
      evaluatorVersion: 'v2', score: 0, reason: 'Recorded custom rubric result' }]);
    await terminal(a, path + '/eval-results?runId=' + experimentCustom.experimentId, 1);
    const customReport = await ok(a, path + '/' + experimentCustom.experimentId + '/report', 200);
    assert.deepEqual(customReport.experiment.plan.evaluators, [{ key: rubric.id, version: 'v2' }]);
    assert.equal(customReport.results[0].score, 0);

    const heldTrace = await importTrace('Hold trajectory judgement', 'held');
    const held = await ok(a, path + '/eval-traces', 202, { method: 'POST', key: 'native-trajectory-hold', body: {
      taskTitle: 'Cancelled across instances', evaluators, input: { mode: 'traces', taskIds: [heldTrace.traceId] },
    } });
    for (let attempt = 0; !heldTrajectoryRequest && attempt < 60; attempt++) await delay(100);
    assert.ok(heldTrajectoryRequest);
    const stop = await ok(b, base + '/evaluation/terminate-all', 200, { method: 'POST' });
    assert.equal(stop.cancelledEvalRows, 1);
    assert.equal(stop.abortedEvalRuns, 1);
    if (!heldTrajectoryRequest.destroyed) {
      heldTrajectoryRequest.setHeader('Content-Type', 'application/json');
      heldTrajectoryRequest.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
        dimensionScores: { completeness: null, toolChoice: 1, redundancy: 1 }, resultEvaluationScore: 1,
        reasonText: 'Late model response', deviationSteps: [], rootCauseStep: null,
      }) } }] }));
    }
    const [cancelled] = await terminal(a, path + '/eval-results?runId=' + held.experimentId, 1);
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.resultEvaluationScore, undefined);

    const empty = await ok(a, trajectoryPath + '/run', 201, { method: 'POST', key: 'native-watch-scope', body: {
      taskTitle: 'Owner-only watch', evaluators, input: { mode: 'empty', watchedAgent: 'order-agent' },
    } });
    const watcher = await ok(b, trajectoryPath + '/run', 200, { method: 'PATCH', body: {
      evaluatorRunId: empty.evaluatorRunId, autoWatch: true,
    } });
    assert.equal(watcher.watchedAgent, 'order-agent');
    await delay(30);
    const observed = await importTrace('Watch newly indexed evidence', 'watched');
    const [watched] = await terminal(b, trajectoryPath + '/results?runId=' + empty.evaluatorRunId, 1);
    assert.equal(watched.traceId, observed.traceId);
    assert.equal(watched.status, 'done');
    assert.equal(watched.trajectoryScore, 0.564, JSON.stringify(watched));
    assert.equal((await ok(a, trajectoryPath + '/run', 200, { method: 'PATCH', body: {
      evaluatorRunId: empty.evaluatorRunId, autoWatch: false,
    } })).autoWatch, false);
  });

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

  async function waitForRetry(id, caseId, accepted) {
    const route = path + '/' + id + '?caseId=' + encodeURIComponent(caseId);
    let result;
    for (let attempt = 0; attempt < 100; attempt++) {
      result = await ok(b, route, 200);
      const retry = result.cases[0].retry;
      if (retry?.id === accepted.id && ['completed', 'failed'].includes(retry.state)) return result;
      await delay(100);
    }
    assert.fail('Retry did not settle: ' + JSON.stringify(result) + first.log() + second.log());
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
    const draftPath = datasetPath + '/trace-drafts';
    const draftPreview = await ok(a, draftPath, 200, { method: 'POST', body: { traceId: trace.traceId } });
    assert.equal(draftPreview.source.revision, trace.revision);
    const backflowPath = datasetPath + '/backflow';
    const backflow = { method: 'POST', key: 'trace-backflow-from-history', body: {
      target: { mode: 'new', name: 'From an indexed Trace', fields: [{ key: 'response_text', label: 'Response', type: 'text' }] },
      cases: [{ source: draftPreview.source, values: {} }, { source: draftPreview.source, values: {} }],
      fieldMappings: [{ key: 'response_text', source: 'output' }],
    } };
    const [fromA, fromB] = await Promise.all([ok(a, backflowPath, 200, backflow), ok(b, backflowPath, 200, backflow)]);
    assert.deepEqual(fromA, fromB);
    assert.equal(fromA.inserted, 1);
    assert.equal(fromA.skippedDuplicates, 1);
    assert.equal((await ok(b, datasetPath + '/' + fromA.datasetId, 200)).cases[0].values.response_text, 'Shipped');
    assert.equal((await ok(b, backflowPath, 409, { ...backflow, body: { ...backflow.body,
      target: { ...backflow.body.target, name: 'Different dataset' },
    } })).code, 'EVALUATION_REQUEST_CONFLICT');
    const draft = { name: 'Score from Trace', plan: { ...assets, mode: 'score_only',
      evaluators: [...assets.evaluators, { key: 'preset-text-rouge', version: '1.0.0' }], evidence: [{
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
    const feedbackPath = path + '/' + saved.id;
    const renamed = await ok(b, feedbackPath, 200, { method: 'PATCH', body: { name: 'Order evidence, reviewed' } });
    assert.equal(renamed.name, 'Order evidence, reviewed');
    const renamedReport = await ok(a, feedbackPath + '/report', 200);
    assert.equal(renamedReport.experiment.name, renamed.name);
    assert.deepEqual(renamedReport.results, report.results);
    const commentsPath = feedbackPath + '/comments';
    const managed = await ok(a, feedbackPath, 200);
    const [managedScore] = managed.results;
    const scorePath = feedbackPath + '/results/' + encodeURIComponent(managedScore.id);
    const diagnosisPath = base + '/diagnosis/experiments/' + saved.id + '/cases/order/diagnoses';
    const cases = await ok(a, diagnosisPath, 200);
    assert.equal(cases.candidates[0].id, managedScore.id);
    assert.equal(cases.candidates[0].score, 100);
    assert.deepEqual(cases.runs, []);
    const choices = { resultIds: [managedScore.id] };
    const preview = await ok(b, diagnosisPath, 200, { method: 'POST', body: { ...choices, preview: true } });
    assert.equal(preview.snapshot.actualOutput, 'Shipped');
    assert.equal(preview.snapshot.referenceOutput, 'Shipped');
    assert.equal(preview.snapshot.traceId, trace.traceId);
    const diagnose = { method: 'POST', key: 'diagnose-order', body: { ...choices, expectedInputHash: preview.inputHash } };
    assert.equal((await ok(a, diagnosisPath, 409, { ...diagnose, body: { ...diagnose.body, expectedInputHash: '0'.repeat(64) } })).code,
      'CASE_DIAGNOSIS_INPUT_CHANGED');
    const completedDiagnosis = await ok(a, diagnosisPath, 202, diagnose);
    assert.equal(completedDiagnosis.state, 'completed');
    assert.deepEqual(await ok(b, diagnosisPath, 202, diagnose), completedDiagnosis);
    assert.equal((await ok(b, diagnosisPath, 200)).runs[0].id, completedDiagnosis.id);
    const caseReport = await ok(b, base + '/diagnosis/runs/' + completedDiagnosis.id, 200);
    assert.ok(caseReport.findings.some(finding => finding.code === 'TRACE_SPAN_COUNTS'));
    assert.ok(caseReport.findings.some(finding => finding.code === 'CASE_DIAGNOSIS_RECORDED_SCORE' && finding.explanation.includes('100')));
    assert.equal((await ok(b, diagnosisPath.replace('/projects/experiments/', '/projects/foreign/'), 403)).code, 'PROJECT_FORBIDDEN');

    const comment = await ok(a, commentsPath, 201, { method: 'POST', body: {
      caseId: 'order', body: 'Verified against the archived response.',
    } });
    assert.equal(comment.canDelete, true);
    assert.deepEqual((await ok(b, commentsPath + '?caseId=order', 200)).items, [comment]);
    assert.deepEqual((await ok(b, commentsPath, 200)).items, []);
    assert.equal((await ok(a, scorePath, 200, { method: 'PATCH', body: {
      humanScore: 87, humanReason: 'Reviewed the order result.',
    } })).humanScore, 87);
    const [retained] = (await ok(b, feedbackPath, 200)).results;
    assert.equal(retained.score, 100);
    assert.equal(retained.humanScore, 87);
    const copy = { method: 'POST', key: 'copy-original-experiment' };
    const copies = feedbackPath + '/copies';
    const [cloned, repeated] = await Promise.all([ok(a, copies, 202, copy), ok(b, copies, 202, copy)]);
    assert.deepEqual(cloned, repeated);
    assert.notEqual(cloned.id, saved.id);
    assert.notEqual(cloned.runId, issued.id);
    const copiedReport = await complete(cloned.id);
    assert.deepEqual(copiedReport.experiment.plan, report.experiment.plan);
    assert.match(copiedReport.experiment.name, /^Agent 评测 \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/u);
    assert.notEqual(copiedReport.experiment.name, renamed.name);
    assert.equal(copiedReport.job.id, cloned.runId);
    assert.equal(copiedReport.results[0].score, 100);
    assert.equal((await ok(b, path + '/' + cloned.id, 200)).results[0].humanScore, null);
    assert.deepEqual((await ok(b, path + '/' + cloned.id + '/comments?caseId=order', 200)).items, []);
    assert.deepEqual(await ok(b, copies, 202, copy), cloned);
    assert.equal((await ok(b, path + '/' + cloned.id + '/copies', 409, copy)).code, 'EXPERIMENT_OPERATION_CONFLICT');
    assert.equal((await ok(b, path + '/' + randomUUID() + '/copies', 404, { ...copy, key: 'copy-missing' })).code, 'EXPERIMENT_NOT_FOUND');
    assert.equal((await ok(b, copies.replace('/experiments/evaluation/', '/foreign/evaluation/'), 403, copy)).code, 'PROJECT_FORBIDDEN');
    await ok(b, copies, 401, { ...copy, authorized: false });
    assert.equal((await ok(b, copies, 400, { ...copy, key: 'copy-wrong-input', body: { environment: {} } })).code, 'EXPERIMENT_COPY_BODY_UNSUPPORTED');
    const sibling = managed.results.find(row => row.id !== managedScore.id);
    assert.ok(sibling);
    const siblingPath = feedbackPath + '/results/' + sibling.id;
    await ok(b, siblingPath, 200, { method: 'PATCH', body: { humanScore: 36, humanReason: 'Independent review.' } });
    const retryRoute = scorePath + '/retry';
    const retryWrite = { method: 'POST', key: 'rescore-order' };
    const [retryA, retryB] = await Promise.all([ok(a, retryRoute, 202, retryWrite), ok(b, retryRoute, 202, retryWrite)]);
    assert.deepEqual(retryA, retryB);
    const rerun = await waitForRetry(saved.id, 'order', retryA);
    assert.equal(rerun.cases[0].retry.state, 'completed', JSON.stringify(rerun));
    assert.equal(rerun.results.find(row => row.id === managedScore.id).score, 100);
    assert.equal(rerun.results.find(row => row.id === managedScore.id).humanScore, null);
    assert.equal(rerun.results.find(row => row.id === sibling.id).humanScore, 36);
    assert.deepEqual(await ok(b, retryRoute, 202, retryWrite), retryA);
    assert.equal((await ok(a, siblingPath + '/retry', 409, retryWrite)).code, 'EXPERIMENT_OPERATION_CONFLICT');
    assert.equal((await ok(a, feedbackPath + '/cases/order/retry', 409, { method: 'POST', key: 'already-scored' })).code,
      'EXPERIMENT_RETRY_NO_FAILED_RESULTS');
    assert.equal((await ok(b, retryRoute.replace('/projects/experiments/', '/projects/foreign/'), 403, retryWrite)).code, 'PROJECT_FORBIDDEN');
    await ok(b, scorePath, 200, { method: 'PATCH', body: { humanScore: null } });
    assert.equal((await ok(a, feedbackPath, 200)).results[0].humanScore, null);
    await ok(b, commentsPath + '/' + comment.id, 204, { method: 'DELETE' });
    assert.deepEqual((await ok(a, commentsPath + '?caseId=order', 200)).items, []);
  });

  await t.test('runs a real OpenCode process and scores its model response', { skip: !runtime }, async () => {
    const previousCalls = runtime.requests.length;
    const targets = await ok(a, base + '/evaluation/execution-targets', 200);
    assert.ok(targets.items.some(item => item.key === 'opencode'));
    const saved = await ok(b, path, 201, { method: 'POST', key: 'experiment-execute', body: {
      name: 'Execute and score', plan: { ...assets, mode: 'execute_then_score', executionTarget: 'opencode' },
    } });
    await ok(a, path + '/' + saved.id + '/runs', 202, { method: 'POST', key: 'start-execute' });
    const report = await complete(saved.id);
    assert.equal(report.results[0].score, 100);
    assert.equal(runtime.requests.length, previousCalls + 1, JSON.stringify(runtime.requests.slice(previousCalls).map(call =>
      call.messages.map(message => ({ role: message.role, content: JSON.stringify(message.content).slice(0, 180) })))));
    const call = runtime.requests[previousCalls];
    assert.match(JSON.stringify(call.messages), /Where is order A-1024\?/);
    assert.equal(call.tools?.length ?? 0, 0);
    const managed = await ok(a, path + '/' + saved.id, 200);
    const retryWrite = { method: 'POST', key: 'rerun-executed-case' };
    const unwritten = path + '/' + saved.id + '/results/' + managed.results[0].id + '/retry';
    assert.equal((await ok(a, unwritten, 409, { method: 'POST', key: 'rerun-runtime-result' })).code,
      'EXPERIMENT_RETRY_EVIDENCE_REQUIRED');
    const rerunPath = path + '/' + saved.id + '/cases/order/retry';
    const [firstRetry, secondRetry] = await Promise.all([ok(a, rerunPath, 202, retryWrite), ok(b, rerunPath, 202, retryWrite)]);
    assert.deepEqual(firstRetry, secondRetry);
    const rerun = await waitForRetry(saved.id, 'order', firstRetry);
    assert.equal(rerun.cases[0].retry.state, 'completed', JSON.stringify(rerun));
    assert.equal(rerun.results[0].score, 100);
    assert.equal(rerun.results[0].id, managed.results[0].id);
    assert.equal(runtime.requests.length, previousCalls + 2);
  });

  await t.test('cancelling on another instance interrupts execution and prevents result publication', { skip: !runtime }, async () => {
    const previousCalls = runtime.requests.length;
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
    for (let i = 0; i < 120 && !runtime.requests.slice(previousCalls).some(call => call.messages.some(message =>
      message.role === 'user' && message.content === input)); i++) await delay(100);
    assert.ok(runtime.requests.slice(previousCalls).some(call => call.messages.some(message => message.role === 'user' && message.content === input)));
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

  await t.test('independent jobs run a configured Agent and cancel active work across instances', { skip: !runtime }, async () => {
    const jobs = base + '/evaluation/jobs';
    const before = runtime.requests.length;
    const started = await ok(a, jobs, 202, { method: 'POST', key: 'independent-execute-job', body: {
      ...assets, mode: 'execute_then_score', executionTarget: 'opencode',
    } });
    let job;
    for (let n = 0; n < 120; n++) {
      job = await ok(b, jobs + '/' + started.id, 200);
      if (!['queued', 'running'].includes(job.state)) break;
      await delay(100);
    }
    assert.equal(job?.state, 'succeeded', JSON.stringify(job));
    assert.equal((await ok(a, jobs + '/' + started.id + '/results', 200)).items[0].score, 100);
    assert.equal(runtime.requests.length, before + 1);
    const waiting = await ok(a, datasetPath, 201, { method: 'POST', key: 'hold-independent-dataset', body: {
      name: 'Hold independent evaluation', cases: [{ id: 'hold', input: 'Hold this evaluation open.', expectedOutput: 'Shipped' }],
    } });
    const pending = await ok(b, jobs, 202, { method: 'POST', key: 'independent-cancel-job', body: {
      ...assets, dataset: { id: waiting.id, revision: waiting.revision, digest: waiting.digest },
      mode: 'execute_then_score', executionTarget: 'opencode',
    } });
    for (let n = 0; n < 120 && runtime.requests.length < before + 2; n++) await delay(100);
    assert.equal(runtime.requests.length, before + 2);
    assert.equal((await ok(a, jobs + '/' + pending.id + '/cancellation', 200, { method: 'PUT' })).state, 'cancelled');
    assert.equal((await ok(b, jobs + '/' + pending.id, 200)).state, 'cancelled');
    assert.deepEqual((await ok(a, jobs + '/' + pending.id + '/results', 200)).items, []);
  });

  await t.test('Grayscale executes and scores both pinned Skill versions through OpenCode', { skip: !runtime }, async () => {
    const name = 'parcel-grayscale';
    const versions = ['First pinned version.', 'Second pinned version.'];
    for (const [index, text] of versions.entries()) {
      const upload = new FormData();
      upload.append('paths', name + '/SKILL.md');
      upload.append('files', new Blob(['---\nname: parcel-grayscale\ndescription: Parcel tracking\n---\n# Shipped\n' + text]), 'SKILL.md');
      const response = await fetch(a + base + '/optimization/skills/upload', { method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Idempotency-Key': 'grayscale-skill-' + index },
        body: upload });
      assert.equal(response.status, 201);
      assert.equal((await response.json()).version, index + 1);
    }
    const before = runtime.requests.length;
    const gray = base + '/diagnosis/grayscale-tasks';
    const definition = await ok(a, gray, 201, { method: 'POST', key: 'grayscale-runtime-task', body: {
      taskName: 'Pinned Skill comparison', skillName: name, versionA: 1, versionB: 2, autoEval: true,
      evaluators: assets.evaluators, source: { kind: 'dataset', dataset: assets.dataset, executionTarget: 'opencode' },
    } });
    const detail = gray + '/' + definition.id;
    const command = { method: 'POST', key: 'grayscale-runtime-case', body: { action: 'start', caseIds: ['order'] } };
    const [firstRun, replay] = await Promise.all([ok(a, detail, 202, command), ok(b, detail, 202, command)]);
    assert.deepEqual(firstRun, replay);
    let result;
    for (let attempt = 0; attempt < 120; attempt++) {
      result = await ok(b, detail, 200);
      if (!result.activeRun) break;
      await delay(100);
    }
    const { a: control, b: treatment } = result.caseStatesJson.order;
    assert.equal(control.score, 100, JSON.stringify(result));
    assert.equal(treatment.score, 100, JSON.stringify(result));
    assert.equal(runtime.requests.length, before + 2);
    for (const [index, text] of versions.entries()) {
      const messages = runtime.requests[before + index].messages;
      assert.ok(JSON.stringify(messages).includes(text));
      assert.ok(!JSON.stringify(messages).includes(versions[1 - index]));
    }
    const rescore = await ok(b, detail, 202, { method: 'POST', key: 'grayscale-pinned-rescore',
      body: { action: 'retry-run', caseId: 'order', side: 'b', runIndex: treatment.runIndex } });
    assert.notEqual(rescore.id, firstRun.id);
    for (let attempt = 0; attempt < 120; attempt++) {
      result = await ok(a, detail, 200);
      if (!result.activeRun) break;
      await delay(100);
    }
    assert.deepEqual(result.caseStatesJson.order.a, control);
    assert.equal(result.caseStatesJson.order.b.score, 100);
    assert.equal(runtime.requests.length, before + 2, 'rescoring uses the saved output');
  });

  await t.test('dispatches to a separate device, archives its Trace and scores the indexed output', { skip: !runtime }, async t => {
    const devicePath = base + '/clients/' + deviceId + '/commands';
    assert.equal((await request(a, devicePath))[0], 401, 'project token cannot claim device commands');
    const wrongScope = await fetch(b + devicePath.replace(deviceId, 'other-device'), {
      headers: { authorization: 'Bearer ' + deviceToken },
    });
    assert.equal(wrongScope.status, 403);
    const denied = await fetch(a + datasetPath, { headers: { authorization: 'Bearer ' + deviceToken } });
    assert.equal(denied.status, 401, 'device token cannot read project datasets');

    const client = spawn(process.execPath, ['--import', 'tsx', 'apps/client/cli/execute-evaluations.ts'], {
      cwd: root,
      env: {
        ...process.env, DEVICE_CLIENT_URL: b, DEVICE_CLIENT_PROJECT_ID: 'experiments',
        DEVICE_CLIENT_ID: deviceId, DEVICE_CLIENT_TOKEN: deviceToken,
        DEVICE_CLIENT_STATE_DIRECTORY: await mkdtemp(join(tmpdir(), 'agent-insight-device-st-')),
        DEVICE_OPENCODE_BINARY: runtimeBinary, DEVICE_OPENCODE_CONFIG: runtime.configPath, DEVICE_OPENCODE_MODEL: 'fixture/test',
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let deviceLog = '';
    client.stderr.on('data', chunk => { deviceLog = (deviceLog + chunk).slice(-2048); });
    const closed = new Promise(resolve => client.once('close', resolve));
    t.after(async () => { client.kill('SIGTERM'); await closed; });
    const requestsBefore = runtime.requests.length;
    const saved = await ok(b, path, 201, { method: 'POST', key: 'device-experiment', body: {
      name: 'Device execution', plan: { ...assets, mode: 'execute_then_score', executionTarget: 'device' },
    } });
    const run = await ok(a, path + '/' + saved.id + '/runs', 202, { method: 'POST', key: 'device-start' });
    let report;
    try {
      report = await complete(saved.id);
    } catch (error) {
      throw new Error('Device experiment failed; device log: ' + deviceLog, { cause: error });
    }
    const [result] = report.results;
    assert.equal(result.score, 100);
    assert.match(result.traceId, /^[0-9a-f]{32}$/);
    assert.equal(runtime.requests.length, requestsBefore + 1);
    const trace = await ok(a, base + '/observation/traces/' + result.traceId, 200);
    assert.equal(trace.spans.length, 1);
    assert.equal(trace.spans[0].attributes.output, 'Shipped');
    assert.ok(BigInt(trace.spans[0].endTimeUnixNano) > BigInt(trace.spans[0].startTimeUnixNano));

    const store = new pg.Client({ connectionString: env.OBS_DATABASE_URL });
    await store.connect();
    try {
      const { rows: [command] } = await store.query(`SELECT state, attempt FROM device_command_deliveries
        WHERE project_id=$1 AND client_id=$2 AND message_id LIKE $3`, ['experiments', deviceId, result.traceId + '%']);
      assert.deepEqual(command, { state: 'processed', attempt: 1 });
      const { rows: [receipt] } = await store.query(`SELECT b.receipt_id, b.state, b.principal_id FROM observation_batches b
        JOIN observation_trace_batches t ON b.receipt_id=t.receipt_id WHERE t.project_id=$1 AND t.trace_id=$2`, ['experiments', result.traceId]);
      assert.equal(receipt.state, 'indexed');
      assert.equal(receipt.principal_id, 'observation-api', 'Trace belongs to the experiment owner');
      const raw = await fetch(b + base + '/observation/trace-batches/' + receipt.receipt_id + '/raw', {
        headers: { authorization: 'Bearer ' + token },
      });
      assert.equal(raw.status, 200);
      const packet = await raw.json();
      assert.equal(packet.resourceSpans[0].scopeSpans[0].spans[0].traceId, result.traceId);
      assert.equal(report.job.id, run.id);
    } finally {
      await store.end();
    }
  });

  await t.test('selects a registered device and its declared model and records the choice across instances', { skip: !runtime }, async t => {
    const installation = await ok(a, '/v1/platform/reliability/install-tokens', 201, {
      method: 'POST', body: { platform: 'linux' },
    });
    const { clientId, deviceCredential } = await ok(b, base + '/platform/reliability/clients/register', 201, {
      method: 'POST', authorized: false, body: { installToken: installation.installToken, client: { name: 'Experiment runner' },
        capabilities: { platforms: [{ id: 'opencode', models: ['fixture/selected'] }] } },
    });
    const { agents } = await ok(a, base + '/evaluation/execution-targets?view=agents', 200);
    const chosen = agents.flatMap(agent => agent.targets).find(target => target.clientId === clientId);
    assert.ok(chosen);
    assert.deepEqual(chosen.models, [{ id: 'fixture/selected', label: 'fixture/selected' }]);
    assert.equal(chosen.supportsGenericTrace, true);
    const devicePath = base + '/clients/' + clientId + '/commands';
    assert.equal((await request(b, devicePath))[0], 401);
    assert.equal((await fetch(b + devicePath.replace(clientId, 'another-device'), {
      headers: { authorization: 'Bearer ' + deviceCredential },
    })).status, 403);

    const deviceSelection = { clientId, platform: chosen.platform, agent: chosen.agent, model: 'fixture/selected' };
    const plan = { ...assets, mode: 'device_execute_then_score', executionTarget: chosen.targetKey, deviceSelection };
    const draft = { name: 'Selected device experiment', plan };
    await ok(b, path, 400, { method: 'POST', key: 'unlisted-device-model',
      body: { ...draft, plan: { ...plan, deviceSelection: { ...deviceSelection, model: 'fixture/test' } } } });
    const saved = await ok(b, path, 201, { method: 'POST', key: 'selected-device', body: draft });
    assert.deepEqual(saved.plan.deviceSelection, deviceSelection);
    const run = await ok(a, path + '/' + saved.id + '/runs', 202, { method: 'POST', key: 'selected-device-start' });

    const client = spawn(process.execPath, ['--import', 'tsx', 'apps/client/cli/execute-evaluations.ts'], {
      cwd: root, env: { ...process.env, DEVICE_CLIENT_URL: b, DEVICE_CLIENT_PROJECT_ID: 'experiments',
        DEVICE_CLIENT_ID: clientId, DEVICE_CLIENT_TOKEN: deviceCredential,
        DEVICE_CLIENT_STATE_DIRECTORY: await mkdtemp(join(tmpdir(), 'agent-insight-registered-device-st-')),
        DEVICE_OPENCODE_BINARY: runtimeBinary, DEVICE_OPENCODE_CONFIG: runtime.configPath, DEVICE_OPENCODE_MODEL: 'fixture/test',
      }, stdio: ['ignore', 'ignore', 'pipe'],
    });
    let deviceLog = '';
    client.stderr.on('data', chunk => { deviceLog = (deviceLog + chunk).slice(-2048); });
    const closed = new Promise(resolve => client.once('close', resolve));
    t.after(async () => { client.kill('SIGTERM'); await closed; });
    const previous = runtime.requests.length;
    const report = await complete(saved.id).catch(error => {
      throw new Error('Selected device experiment failed; device log: ' + deviceLog, { cause: error });
    });
    assert.equal(report.job.id, run.id);
    assert.deepEqual(report.experiment.plan.deviceSelection, deviceSelection);
    const [result] = report.results;
    assert.equal(result.score, 100);
    assert.equal(runtime.requests[previous].model, 'selected');
    const trace = await ok(a, base + '/observation/traces/' + result.traceId, 200);
    assert.equal(trace.spans[0].attributes['device.id'], clientId);
    assert.equal(trace.spans[0].attributes['gen_ai.request.model'], 'fixture/selected');
  });

  await t.test('runs Workbench recorded evaluation and scores newly indexed Watch Mode traces across instances', async () => {
    const skill = 'watch-order-skill';
    const skillContent = '---\nname: watch-order-skill\ndescription: Read shipping status\n---\n\n## Read shipping status\n\nUse the current order record.';
    const form = new FormData();
    form.append('paths', skill + '/SKILL.md');
    form.append('files', new Blob([skillContent]), 'SKILL.md');
    const uploadedResponse = await fetch(a + base + '/optimization/skills/upload', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: form, signal: AbortSignal.timeout(8000),
    });
    assert.equal(uploadedResponse.status, 201);
    const uploaded = await uploadedResponse.json();
    assert.equal(uploaded.version, 1);
    const sessionRoot = base + '/optimization/skill-workbench/sessions';
    const { session } = await ok(a, sessionRoot, 201, { method: 'POST', body: { title: 'Recorded Workbench' } });
    const sessionPath = sessionRoot + '/' + session.id;
    const bound = await ok(b, sessionPath + '/context', 200, { method: 'PUT', body: { version: uploaded.version, skillName: skill } });
    assert.equal(bound.session.files['SKILL.md'], skillContent);
    assert.ok((await ok(a, base + '/optimization/skill-sessions?kind=workbench', 200)).sessions.some(row => row.id === session.id));

    async function ingest(version, answer, input = 'Where is order A-1024?', traceId = randomUUID().replaceAll('-', '')) {
      const begin = BigInt(Date.now()) * 1_000_000n;
      const attribute = (key, stringValue) => ({ key, value: { stringValue } });
      const span = (spanId, name, offset, attributes, parentSpanId) => ({ traceId, spanId, parentSpanId, name, attributes,
        startTimeUnixNano: String(begin + offset), endTimeUnixNano: String(begin + offset + 1_000_000n) });
      const answerSpan = 'b2'.repeat(8);
      const { receiptId } = await ok(a, base + '/observation/traces', 202, { method: 'POST', body: { resourceSpans: [
        { scopeSpans: [{ spans: [
          span('b1'.repeat(8), 'Order status', 0n, [attribute('input', input), attribute('skill.name', skill),
            attribute('skill.version', String(version))]),
          span(answerSpan, 'Answer', 2_000_000n, [attribute('role', 'assistant'), attribute('content', answer)], 'b1'.repeat(8)),
        ] }] },
      ] } });
      for (let attempt = 0; attempt < 80; attempt++) {
        const receipt = await ok(b, base + '/observation/trace-batches/' + receiptId, 200);
        if (receipt.state === 'indexed') {
          const trace = await ok(b, base + '/observation/traces/' + traceId, 200);
          return { traceId, spanId: answerSpan, revision: trace.revision };
        }
        await delay(100);
      }
      assert.fail('Workbench Trace indexing did not finish');
    }
    const firstTrace = await ingest(1, 'Shipped');
    const oldStart = BigInt(Date.now() - 86400_000) * 1_000_000n;
    const historical = await ok(a, base + '/observation/traces', 202, { method: 'POST', body: { resourceSpans: [
      { scopeSpans: [{ spans: Array.from({ length: 51 }, (_, index) => ({
        traceId: (index + 1).toString(16).padStart(32, '0'), spanId: 'a1'.repeat(8), name: 'An older unrelated Trace',
        startTimeUnixNano: String(oldStart), endTimeUnixNano: String(oldStart + 1_000_000n), attributes: [],
      })) }] },
    ] } });
    for (let attempt = 0; attempt < 80; attempt++) {
      const row = await ok(b, base + '/observation/trace-batches/' + historical.receiptId, 200);
      if (row.state === 'indexed') break;
      await delay(100);
      if (attempt === 79) assert.fail('Historical Trace page was not indexed');
    }
    const workbenchPath = base + '/evaluation/skill-workbench/skills/' + skill + '/experiments';
    const requested = { method: 'POST', key: 'workbench-recorded', body: {
      name: 'Archived orders', version: uploaded.version, sessionId: session.id, preset: 'use-case', traceSource: 'existing',
      dataset: assets.dataset, evaluators: assets.evaluators, evidence: [{ ...firstTrace, caseId: 'order' }],
      watchMode: true, caseIds: ['order'],
    } };
    const [accepted, replay] = await Promise.all([ok(a, workbenchPath, 201, requested), ok(b, workbenchPath, 201, requested)]);
    assert.deepEqual(accepted, replay);
    const target = path + '/' + accepted.experiment.id;
    assert.deepEqual(await ok(b, target + '/runs', 202, { method: 'POST', key: 'workbench-run' }),
      await ok(a, target + '/runs', 202, { method: 'POST', key: 'workbench-run' }));

    async function scored(count) {
      for (let attempt = 0; attempt < 90; attempt++) {
        const report = await ok(b, target + '/report', 200);
        if (report.experiment.state === 'completed' && report.results.length === count) return report;
        await delay(140);
      }
      assert.fail('Workbench experiment scores did not arrive');
    }
    const initial = await scored(1);
    assert.equal(initial.results[0].score, 100);
    assert.equal(initial.experiment.plan.dataset.digest, dataset.digest);
    assert.equal((await ok(a, sessionPath, 200)).session.tasks.find(task => task.resultId === accepted.experiment.id).status, 'completed');
    const differentVersion = await ingest(2, 'Shipped');
    const unmatched = await ingest(1, 'Shipped', 'A different question');
    const watched = await ingest(1, 'Delayed', 'Where is order A-1024?', 'fe'.repeat(16));
    const next = await scored(2);
    assert.equal(next.results.find(row => row.traceId === watched.traceId).score, 0);
    assert.ok(!next.results.some(row => [differentVersion.traceId, unmatched.traceId].includes(row.traceId)));
    assert.equal((await ok(a, target, 200)).watchMode, true);
    assert.deepEqual(await ok(b, target, 200, { method: 'PATCH', body: { watchMode: false } }), { watchMode: false });
    await ingest(1, 'Shipped');
    await delay(3400);
    assert.equal((await ok(a, target + '/report', 200)).results.length, 2);
    assert.equal((await ok(b, target, 200)).watchMode, false);
    assert.equal((await request(a, target, { authorized: false }))[0], 401);

    if (runtime) {
      const comparisonContent = skillContent.replace('Use the current order record.', 'Use the revised order record.');
      const compared = await ok(a, base + '/optimization/skills/' + skill + '/versions', 201, {
        method: 'POST', body: { content: comparisonContent, changeLog: 'Alternative order status Skill' },
      });
      assert.equal(compared.version, 2);
      const comparison = await ok(a, workbenchPath, 201, { method: 'POST', key: 'workbench-real-ab', body: {
        name: 'Compare pinned order Skill versions', version: uploaded.version, sessionId: session.id,
        preset: 'skill-ab', traceSource: 'existing', compareVersion: compared.version,
        traces: [{ traceId: firstTrace.traceId, revision: firstTrace.revision }],
        executionTarget: 'opencode', evaluators: assets.evaluators,
      } });
      assert.deepEqual(comparison.selectedCaseIds, [firstTrace.traceId]);
      assert.equal(comparison.experiment.caseCount, 1);
      const comparisonPath = path + '/' + comparison.experiment.id;
      const workbenchCalls = runtime.requests.length;
      await ok(b, comparisonPath + '/runs', 202, { method: 'POST', key: 'workbench-real-ab-start' });
      let report;
      for (let attempt = 0; attempt < 100; attempt++) {
        report = await ok(a, comparisonPath + '/report', 200);
        if (['completed', 'failed'].includes(report.experiment.state)) break;
        await delay(140);
      }
      assert.equal(report.experiment.state, 'completed', JSON.stringify(report.results));
      assert.deepEqual(report.results.map(result => result.score), [100, 100]);
      const comparisonCases = await ok(b, comparisonPath, 200);
      assert.deepEqual(comparisonCases.cases.map(row => [row.comparisonSide, row.comparisonVersion, row.actualOutput]),
        [['a', 1, 'Shipped'], ['b', 2, 'Shipped']]);
      assert.deepEqual(runtime.requests.slice(workbenchCalls).map(({ messages }) =>
        messages.at(-1).content.includes('Use the revised order record.')), [false, true]);
      const generated = await ok(b, workbenchPath, 201, { method: 'POST', key: 'workbench-generate', body: {
        name: 'Generated orders', version: uploaded.version, sessionId: session.id, preset: 'use-case', traceSource: 'generate',
        dataset: assets.dataset, evaluators: assets.evaluators, caseIds: ['order'], executionTarget: 'opencode',
      } });
      const generatedPath = path + '/' + generated.experiment.id;
      await ok(a, generatedPath + '/runs', 202, { method: 'POST', key: 'workbench-generate-run' });
      for (let attempt = 0; attempt < 80; attempt++) {
        const score = await ok(b, generatedPath + '/report', 200);
        if (score.experiment.state === 'completed') {
          assert.equal(score.results[0].score, 100);
          assert.ok(runtime.requests.some(request => request.messages.some(message => message.content.includes(skillContent.split('\n').at(-1)))));
          return;
        }
        await delay(140);
      }
      assert.fail('Configured Workbench runtime did not generate a scored result');
    }
  });
});
