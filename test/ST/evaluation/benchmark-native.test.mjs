import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer, request as requestHttp } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import WebSocket, { WebSocketServer } from 'ws';
import { modelFixture } from '../../support/core-e2e/harness.mjs';
import { readCaseDiagnosisContext } from '../../../packages/core/diagnosis/interfaces/case-diagnosis-context.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const hash = value => 'sha256:' + createHash('sha256').update(value).digest('hex');

async function freePort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

function child(t, entry, env) {
  const process = spawn('node', ['--import', 'tsx', entry], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  process.stdout.on('data', bytes => { logs = (logs + bytes).slice(-8000); });
  process.stderr.on('data', bytes => { logs = (logs + bytes).slice(-8000); });
  const closed = new Promise(resolve => process.once('close', resolve));
  async function stop() {
    if (process.exitCode !== null || process.signalCode !== null) return;
    process.kill('SIGTERM');
    const cancel = new AbortController();
    try {
      if (await Promise.race([closed.then(() => false), delay(3500, true, { signal: cancel.signal })])) {
        process.kill('SIGKILL');
        await closed;
      }
    } finally { cancel.abort(); }
  }
  t.after(stop);
  return { process, stop, log: () => logs };
}

async function waitFor(label, fn, instances = [], attempts = 180) {
  for (let i = 0; i < attempts; i++) {
    if (instances.some(instance => instance.process.exitCode !== null)) break;
    const result = await fn();
    if (result) return result;
    await delay(150);
  }
  assert.fail(label + '\n' + instances.map(instance => instance.log()).join('\n'));
}

async function reconnectingDeviceProxy(t, origin, otherReplica) {
  const bridge = new WebSocketServer({ noServer: true });
  const seen = { connections: 0, commands: [], progress: [], results: [], uploads: [], uploadRequests: 0, legacy: 0,
    rejectedCrossReference: undefined };
  const server = createHttpServer((req, res) => {
    if (req.method === 'POST' && req.url === '/v1/projects/default/artifacts') {
      seen.uploadRequests++;
      assert.equal(req.headers['x-artifact-purpose'], 'benchmark.execution');
    } else {
      seen.legacy++;
      res.writeHead(405, { 'Content-Type': 'application/json' }).end('{"code":"DEVICE_HTTP_DISABLED_IN_TEST"}');
      return;
    }
    const attempt = seen.uploadRequests;
    const upstream = requestHttp(new URL(req.url, attempt === 2 ? otherReplica : origin), {
      method: req.method, headers: req.headers,
    }, response => {
      if (response.statusCode === 201) {
        const parts = [];
        response.on('data', bytes => parts.push(bytes));
        response.on('end', () => {
          seen.uploads.push(JSON.parse(Buffer.concat(parts).toString()));
          // Lose the response only after the API has persisted the artifact and its run binding.
          if (attempt === 1) { res.destroy(); return; }
          res.writeHead(response.statusCode, response.headers).end(Buffer.concat(parts));
        });
        return;
      }
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
    });
    upstream.on('error', () => res.destroy());
    req.pipe(upstream);
  });
  server.on('upgrade', (req, socket, head) => {
    const upstream = new WebSocket(new URL(req.url, origin.replace(/^http/, 'ws')), {
      headers: { Authorization: req.headers.authorization },
    });
    upstream.on('error', () => socket.destroy());
    upstream.on('close', () => socket.destroy());
    socket.on('close', () => upstream.terminate());
    upstream.once('open', () => bridge.handleUpgrade(req, socket, head, device => {
      seen.connections++;
      let crossReference;
      device.on('error', () => upstream.terminate());
      upstream.on('message', data => {
        const frame = JSON.parse(data.toString());
        if (frame.type === 'RECEIPT' && frame.requestId === crossReference?.requestId) {
          seen.rejectedCrossReference = frame.error;
          upstream.send(crossReference.original, { binary: false });
          crossReference = undefined;
          return;
        }
        if (frame.type === 'COMMAND') {
          seen.commands.push({ id: frame.command.messageId, attempt: frame.command.attempt, type: frame.command.type });
          if (seen.commands.length === 1) { device.terminate(); return; }
        }
        if (device.readyState === WebSocket.OPEN) device.send(data, { binary: false });
      });
      device.on('message', data => {
        const frame = JSON.parse(data.toString());
        if (frame.type === 'PROGRESS') seen.progress.push(frame.messageId);
        if (frame.type === 'RESULT') {
          seen.results.push(frame.messageId);
          if (seen.results.length === 1) { device.terminate(); return; }
          if (frame.messageId !== seen.results[0] && !seen.rejectedCrossReference) {
            const { artifactId, sha256 } = seen.uploads[0];
            const requestId = randomUUID();
            crossReference = { requestId, original: data };
            upstream.send(JSON.stringify({ ...frame, requestId, result: {
              ...frame.result, artifacts: [{ ...frame.result.artifacts[0], artifactId, sha256 }],
            } }));
            return;
          }
        }
        if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: false });
      });
    }));
  });
  const sockets = new Set();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    bridge.close();
    return new Promise(resolve => server.close(resolve));
  });
  return { origin: 'http://127.0.0.1:' + server.address().port, seen };
}

test('Benchmark executes on an enrolled device and scores its uploaded artifacts across platform instances', { timeout: 240_000 }, async t => {
  const db = 'benchmark-native-' + randomUUID().slice(0, 10);
  const composeEnv = { ...process.env, TEST_TRANSACTION_PORT: '', TEST_ANALYTICAL_PORT: '' };
  const compose = (...args) => execFileSync('docker', ['compose', '-p', db, '-f',
    'deploy/compose/observation-acceptance.yaml', '--profile', 'postgresql', ...args],
  { cwd: root, env: composeEnv, encoding: 'utf8', timeout: 90_000 });
  t.after(() => compose('down', '-v', '--timeout', '3'));
  compose('up', '-d', '--wait', '--wait-timeout', '75', 'postgresql', 'clickhouse');
  const suite = await mkdtemp(join(tmpdir(), 'agent-insight-benchmark-st-'));
  const manifest = join(suite, 'benchmark.json');
  const submissionName = 'answer.txt';
  await writeFile(manifest, JSON.stringify({
    id: 'delivery-benchmark', name: 'Delivery Benchmark', revision: '1', createdAt: '2026-01-01T00:00:00Z',
    adapterKey: 'delivery-agent', evaluatorKey: 'artifact-match', requiredArtifacts: [submissionName],
    cases: [
      { id: 'correct', externalCaseId: 'delivery-1', input: 'Shipping status A', executionPayload: { answer: 'Shipped' }, evaluationPayload: { expected: 'Shipped' } },
      { id: 'wrong', externalCaseId: 'delivery-2', input: 'Shipping status B', executionPayload: { answer: 'Delayed' }, evaluationPayload: { expected: 'Delivered' } },
    ],
  }), { mode: 0o600 });
  const deviceBinary = join(suite, 'device-runner.cjs');
  await writeFile(deviceBinary, `#!${process.execPath}
const fs = require('node:fs')
const job = JSON.parse(fs.readFileSync(0, 'utf8'))
if (job.callbackToken || !job.payload?.answer) process.exit(6)
fs.appendFileSync(require('node:path').join(__dirname, 'runner-executions'), job.runId + String.fromCharCode(10))
fs.writeFileSync('answer.txt', job.payload.answer)
console.log(JSON.stringify({artifacts:[{name:'answer.txt',mediaType:'text/plain'}]}))
`, { mode: 0o700 });
  const scoringBinary = join(suite, 'evaluate-artifact.cjs');
  await writeFile(scoringBinary, `#!${process.execPath}
const fs = require('node:fs')
const job = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
if (job.callback || !job.payload?.expected || job.artifacts.length !== 1) process.exit(7)
const matches = fs.readFileSync(job.artifacts[0].path, 'utf8') === job.payload.expected
console.log(JSON.stringify({score:matches ? 100 : 0, verdict:matches ? 'pass' : 'fail', summary:'Compared the uploaded file with the pinned answer'}))
`, { mode: 0o700 });

  const aPort = await freePort();
  const bPort = await freePort();
  const scorerPort = await freePort();
  const a = 'http://127.0.0.1:' + aPort;
  const b = 'http://127.0.0.1:' + bPort;
  const scorerUrl = 'http://127.0.0.1:' + scorerPort;
  const project = 'default';
  const projectToken = randomBytes(32).toString('base64url');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !key.includes('_MOCK') && !/^(?:API_|WORKER_|STORAGE_|LOG_|POSTGRESQL_|OPENGAUSS_|BENCHMARK_|EVALUATION_|DEVICE_|PLATFORM_)/.test(key)));
  Object.assign(env, {
    POSTGRESQL_URL: 'postgresql://omm@' + compose('port', 'postgresql', '5432').trim() + '/postgres',
    CLICKHOUSE_URL: 'http://' + compose('port', 'clickhouse', '8123').trim(),
    CLICKHOUSE_DATABASE: 'default', PROJECT_ID: project, PLATFORM_BOOTSTRAP_TOKEN: projectToken,
    PLATFORM_SETTINGS_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    API_HOST: '127.0.0.1', PLATFORM_ARTIFACT_DIRECTORY: join(suite, 'shared-artifacts'), WORKER_FALLBACK_MS: '500',
    EVALUATION_BENCHMARK_MANIFEST: manifest, EVALUATION_BENCHMARK_SIGNING_KEY: randomBytes(32).toString('base64url'),
    EVALUATION_BENCHMARK_DEVICE_LEASE_MS: '2500',
    EVALUATION_BENCHMARK_EVALUATOR_URL: scorerUrl, BENCHMARK_EVALUATOR_ADMISSION_TOKEN: randomBytes(32).toString('base64url'),
    BENCHMARK_PLATFORM_URL: a,
  });
  execFileSync('node', ['--import', 'tsx', 'apps/server/src/bootstrap/migrate-observation.ts'], { cwd: root, env, timeout: 40_000 });
  const scorer = child(t, 'apps/server/src/bootstrap/benchmark-evaluator.ts', {
    ...env, BENCHMARK_EVALUATOR_PORT: String(scorerPort), BENCHMARK_EVALUATOR_KEY: 'artifact-match',
    BENCHMARK_EVALUATOR_BINARY: scoringBinary, BENCHMARK_EVALUATOR_STATE_DIRECTORY: join(suite, 'scorer-state'),
  });
  const first = child(t, 'apps/server/src/bootstrap/http.ts', { ...env, API_PORT: String(aPort) });
  const second = child(t, 'apps/server/src/bootstrap/http.ts', { ...env, API_PORT: String(bPort) });
  const health = url => fetch(url + '/health', { signal: AbortSignal.timeout(1000) }).then(res => res.ok).catch(() => false);
  await waitFor('All processes become healthy', async () => (await Promise.all([a,b,scorerUrl].map(health))).every(Boolean), [first, second, scorer], 80);

  const projectPath = '/v1/projects/' + project;
  const evaluation = projectPath + '/evaluation';
  const benchmark = evaluation + '/benchmark';
  async function api(origin, path, status, input = {}) {
    const response = await fetch(origin + path, { method: input.method ?? 'GET', headers: {
      ...(input.token !== null && { Authorization: 'Bearer ' + (input.token ?? projectToken) }),
      ...(input.body !== undefined && { 'Content-Type': 'application/json' }),
      ...(input.key && { 'Idempotency-Key': input.key }),
    }, body: input.body === undefined ? undefined : JSON.stringify(input.body), signal: AbortSignal.timeout(10_000) });
    const text = await response.text();
    assert.equal(response.status, status, path + (response.status === status ? '' : '\n' + text + '\n' + [first, second, scorer].map(item => item.log()).join('\n')));
    return response.headers.get('content-type')?.includes('application/json') && text ? JSON.parse(text) : text;
  }

  const dataset = await api(a, evaluation + '/datasets/delivery-benchmark?revision=1', 200);
  assert.equal(dataset.datasetKind, 'benchmark');
  assert.equal(dataset.cases.length, 2);
  assert.equal(Object.hasOwn(dataset.cases[0], 'evaluationPayload'), false);
  const install = await api(a, '/v1/platform/reliability/install-tokens', 201, { method: 'POST', body: { platform: 'linux' } });
  const device = await api(b, projectPath + '/platform/reliability/clients/register', 201, { method: 'POST', token: null, body: {
    installToken: install.installToken, client: { name: 'Isolated runner' },
    capabilities: { platforms: [{ id: 'opencode', models: ['recorded-model'] }] },
  } });
  const targetPath = '/v1/platform/execution-targets?' + new URLSearchParams({ projectId: project, datasetId: dataset.id, revision: '1' });
  assert.equal((await api(a, targetPath, 200)).items.find(item => item.clientId === device.clientId).ready, false);
  const devicePath = benchmark + '/devices/' + device.clientId + '/commands';
  await api(b, devicePath, 404);
  await api(b, devicePath, 404, { token: device.deviceCredential });
  const proxy = await reconnectingDeviceProxy(t, b, a);
  const inventory = join(suite, 'platforms.json');
  await writeFile(inventory, JSON.stringify([{ id: 'opencode', models: ['recorded-model'] }]));
  const worker = child(t, 'apps/client/cli/execute-evaluations.ts', { ...env, DEVICE_CLIENT_URL: proxy.origin, DEVICE_CLIENT_PROJECT_ID: project,
    DEVICE_CLIENT_ID: device.clientId, DEVICE_CLIENT_TOKEN: device.deviceCredential, DEVICE_CLIENT_STATE_DIRECTORY: join(suite, 'device-state'),
    DEVICE_BENCHMARK_RUNNER: deviceBinary, DEVICE_CLIENT_PLATFORM_INVENTORY: inventory,
  });
  await waitFor('Benchmark executor becomes ready', async () => (await api(a, targetPath, 200)).items.find(item =>
    item.clientId === device.clientId && item.ready), [worker], 60);
  const datasetRef = { id: dataset.id, revision: dataset.revision, digest: dataset.digest };
  const selection = { clientId: device.clientId, platform: 'opencode', agent: 'opencode', model: 'recorded-model',
    timeoutSeconds: 30, concurrency: 1, caseIds: ['correct', 'wrong'] };
  const preparation = await api(b, evaluation + '/experiments/environment-preparations', 202, { method: 'POST', body: {
    ...selection, mode: 'generate', datasetId: dataset.id, datasetDigest: dataset.digest, datasetRevision: dataset.revision,
    requestId: 'native-benchmark-preparation',
  } });
  assert.equal(preparation.state, 'ready');
  const prepared = await api(a, evaluation + '/experiments/environment-preparations/' + preparation.taskId, 200);
  assert.equal(prepared.contextDigest, preparation.contextDigest);
  const create = { method: 'POST', key: 'native-benchmark-draft', body: { name: 'Actual artifact verification', plan: {
    ...selection, mode: 'benchmark', dataset: datasetRef, adapterKey: dataset.benchmark.adapterKey, evaluatorKey: dataset.benchmark.evaluatorKey,
    environment: { taskId: preparation.taskId, contextDigest: preparation.contextDigest },
  } } };
  const [job, duplicate] = await Promise.all([api(a, evaluation + '/experiments', 201, create), api(b, evaluation + '/experiments', 201, create)]);
  assert.equal(job.id, duplicate.id);
  const run = { method: 'POST', key: 'native-benchmark-run' };
  const uri = evaluation + '/experiments/' + job.id + '/runs';
  const runA = await api(a, uri, 202, run);
  assert.deepEqual(await api(b, uri, 202, run), runA);
  const reportPath = benchmark + '/experiments/' + job.id;
  const scored = await waitFor('Benchmark devices produce two evaluated cases', async () => {
    const current = await api(b, reportPath, 200);
    return current.progress.completed === 2 ? current : undefined;
  }, [first, second, scorer, worker]);
  const transport = proxy.seen;
  const [lost, replay, nextCommand] = transport.commands;
  assert.equal(lost.type, 'benchmark.execute');
  assert.deepEqual(replay, { ...lost, attempt: lost.attempt + 1 });
  assert.notEqual(nextCommand.id, lost.id);
  assert.equal(transport.connections, 3, 'The device reconnects after losing a COMMAND and after losing a RESULT');
  assert.equal(transport.legacy, 0, 'The device used HTTP only for artifact uploads');
  assert.deepEqual(new Set(transport.progress), new Set([lost.id, nextCommand.id]));
  assert.deepEqual(transport.results, [lost.id, lost.id, nextCommand.id]);
  assert.equal(transport.uploadRequests, 3);
  assert.deepEqual(transport.uploads[0], transport.uploads[1], 'The peer returns the original receipt after a lost HTTP response');
  assert.deepEqual(transport.rejectedCrossReference, { status: 422, code: 'BENCHMARK_ARTIFACT_MISMATCH' });
  assert.deepEqual([...new Set(transport.uploads.map(file => file.artifactId))].sort(),
    scored.cases.flatMap(row => row.submissions.map(file => file.artifactId)).sort());
  assert.deepEqual((await readFile(join(suite, 'runner-executions'), 'utf8')).trim().split('\n'), [lost.id, nextCommand.id]);
  t.diagnostic(JSON.stringify({ ...transport, executions: 2 }));
  assert.deepEqual(await api(a, reportPath, 200), scored);
  const cases = new Map(scored.cases.map(row => [row.caseId, row]));
  for (const [id, score, outcome, output] of [['correct', 100, 'pass', 'Shipped'], ['wrong', 0, 'fail', 'Delayed']]) {
    const row = cases.get(id);
    assert.equal(row.runStatus, 'evaluated', JSON.stringify(row.failure));
    assert.equal(row.score, score);
    assert.equal(row.outcome, outcome);
    assert.equal(row.submissions[0].sha256, hash(output));
    const artifact = benchmark + '/artifacts/' + row.submissions[0].artifactId + '/content';
    assert.equal(await api(a, artifact, 200), output);
    await api(b, artifact, 401, { token: null });
  }
  assert.equal(scored.metrics.averageScore.value, 50);
  const store = new pg.Client({ connectionString: env.POSTGRESQL_URL });
  await store.connect();
  const [newer, older] = [randomUUID(), randomUUID()];
  try {
    const plan = JSON.stringify({ mode: 'score_only', dataset: { id: randomUUID(), revision: '1', digest: hash('list dataset') },
      evaluators: [{ key: 'preset-text-exact-match', version: '1.0.0' }], evidence: [] });
    await store.query(`INSERT INTO evaluation_experiments (
      project_id, workspace_id, owner_id, experiment_id, name, plan_json, view_plan_json,
      create_key, request_digest, created_at, total_cases
    ) SELECT project_id, workspace_id, owner_id, candidate.id, 'Ordinary before or after Benchmark', $4, $4, candidate.id,
      $5, created_at + candidate.shift, 1 FROM benchmark_native_experiments
      CROSS JOIN (VALUES ($2::varchar, interval '1 second'), ($3::varchar, interval '-1 second')) candidate(id, shift)
      WHERE experiment_id=$1`, [job.id, newer, older, plan, hash(plan).slice(7)]);
    const first = await api(a, evaluation + '/experiments?limit=2&offset=0', 200);
    assert.equal(first.total, 3);
    assert.deepEqual(first.items.map(item => item.id), [newer, job.id]);
    assert.deepEqual(first.items[1].listSummary, { caseCount: 2, overallScore: 50, partial: false, agentName: 'opencode' });
    const next = await api(b, evaluation + '/experiments?limit=2&offset=2', 200);
    assert.equal(next.total, 3);
    assert.deepEqual(next.items.map(item => item.id), [older]);
  } finally { await store.end(); }
  assert.equal(scored.progress.coverageRate, 100);
  const diagnosis = projectPath + '/diagnosis/experiments/' + job.id + '/cases/wrong/diagnoses';
  const listed = await api(a, diagnosis, 200);
  assert.equal(listed.candidates[0].score, 0);
  const resultIds = [listed.candidates[0].id];
  const preview = await api(b, diagnosis, 200, { method: 'POST', body: { preview: true, resultIds } });
  assert.equal(preview.snapshot.actualOutput, 'Delayed');
  assert.ok(preview.snapshot.artifacts.length);
  const submit = { method: 'POST', key: 'benchmark-case-diagnosis', body: { resultIds, expectedInputHash: preview.inputHash } };
  assert.equal((await api(a, diagnosis, 503, submit)).code, 'DIAGNOSIS_MODEL_REQUIRED');
  const provider = await modelFixture();
  t.after(() => provider.close());
  await api(a, projectPath + '/platform/model-config', 200, { method: 'POST', body: {
    action: 'saveModel', config: { name: 'Artifact diagnosis', provider: 'custom', protocol: 'openai-compatible',
      model: 'fixture-model', baseUrl: provider.origin + '/v1', testTimeoutMs: 10000 },
  } });
  provider.setHandler(input => {
    if (!input.tools?.some(tool => tool.function.name === 'platform_read_context')) return 'OK';
    const call = (name, args) => ({ content: '', tool_calls: [{ id: randomUUID(), type: 'function',
      function: { name, arguments: JSON.stringify(args) } }] });
    const results = input.messages.filter(message => message.role === 'tool');
    if (!results.length) return call('platform_read_context', {});
    const context = JSON.parse(results[0].content);
    assert.equal(context.task.results[0].score, 0);
    const artifactId = context.files.find(file => file.name === submissionName).id;
    if (results.length === 1) return call('platform_read_artifact', { artifactId });
    const file = JSON.parse(results[1].content);
    assert.equal(file.content, 'Delayed');
    return call('platform_submit_report', { summary: 'Delivery mismatch', limitations: ['No execution Trace'],
      findings: [{ title: 'Incorrect status', analysis: 'Delivery status differs from the expected answer',
        suggestions: [], references: [{ artifactId, quote: file.content }] }] });
  });
  const waitForDiagnosis = id => waitFor('Artifact diagnosis is visible across instances', async () => {
    const run = await api(b, projectPath + '/diagnosis/runs/' + id, 200);
    if (['queued', 'running'].includes(run.state)) return;
    assert.equal(run.state, 'completed', JSON.stringify({ failure: run.failure, model: provider.evidence() }));
    return run;
  }, [first, second]);
  const diagnosed = await api(a, diagnosis, 202, submit);
  assert.equal((await api(b, diagnosis, 202, submit)).id, diagnosed.id);
  assert.equal((await api(b, diagnosis, 200)).runs[0].id, diagnosed.id);
  const findings = await waitForDiagnosis(diagnosed.id);
  assert.equal(findings.analyzer.key, 'artifact-diagnosis');
  assert.ok(findings.protocol.result.findings.some(finding => finding.code === 'ARTIFACT_FINDING_1' &&
    finding.explanation.includes(hash('Delayed')) && finding.explanation.includes('Delayed')));
  assert.ok(findings.protocol.artifacts.report.artifact.digest.startsWith('sha256:'));
  assert.deepEqual(readCaseDiagnosisContext(findings), { experimentId: job.id, caseId: 'wrong', inputHash: preview.inputHash, ...preview.snapshot });
  const background = await api(a, diagnosis, 202, { ...submit, key: 'benchmark-case-background', body: { ...submit.body, background: true } });
  assert.notEqual(background.id, diagnosed.id);
  assert.equal((await api(b, diagnosis, 202, { ...submit, key: 'benchmark-case-background', body: { ...submit.body, background: true } })).id, background.id);
  const completed = await waitForDiagnosis(background.id);
  assert.deepEqual(provider.evidence().errors, []);
  assert.deepEqual(readCaseDiagnosisContext(completed), readCaseDiagnosisContext(findings));
  assert.deepEqual(completed.protocol.stages.map(step => [step.id, step.state]), [
    ['evidence', 'completed'], ['analysis', 'completed'],
  ]);
  const queuedRun = (await api(b, diagnosis, 200)).runs[0];
  assert.equal(queuedRun.id, background.id);
  assert.equal(completed.createdAt, queuedRun.createdAt);
  for (const stage of completed.protocol.stages) {
    assert.ok(Number.isFinite(Date.parse(stage.updatedAt)) && Date.parse(stage.updatedAt) >= Date.parse(completed.createdAt),
      'Stage completion has a persisted timestamp');
  }
  assert.deepEqual(await api(a, projectPath + '/diagnosis/runs/' + background.id, 200), completed);
  const wrongProject = await api(b, reportPath.replace(projectPath, '/v1/projects/unrelated'), 403);
  assert.equal(wrongProject.code, 'PROJECT_FORBIDDEN');
  await second.stop();
  const restarted = child(t, 'apps/server/src/bootstrap/http.ts', { ...env, API_PORT: String(bPort) });
  await waitFor('Restarted platform exposes its health endpoint', () => health(b), [restarted], 80);
  assert.deepEqual(await api(b, reportPath, 200), scored);
  await waitFor('Device reconnects to the restarted replica before copying', async () =>
    proxy.seen.connections > 3 && (await api(b, targetPath, 200)).items.some(item =>
      item.clientId === device.clientId && item.ready && item.models.includes(selection.model)), [restarted, worker]);
  const copied = await api(b, evaluation + '/experiments/' + job.id + '/copies', 202, {
    method: 'POST', key: 'native-benchmark-baseline-copy',
    body: { environment: { taskId: preparation.taskId, contextDigest: preparation.contextDigest } },
  });
  await waitFor('Copied Benchmark is evaluated', async () =>
    (await api(a, benchmark + '/experiments/' + copied.id, 200)).progress.completed === 2, [first, restarted, scorer, worker]);
  const comparable = evaluation + '/experiments/' + copied.id + '/report?includeBaseline=true';
  const points = (await api(a, comparable, 200)).baselineTrend;
  assert.deepEqual(points.map(({ experimentId, value, scoredCases, totalCases, isCurrent }) =>
    [experimentId, value, scoredCases, totalCases, isCurrent]), [
    [job.id, 50, 2, 2, false], [copied.id, 50, 2, 2, true],
  ]);
  assert.deepEqual((await api(b, comparable, 200)).baselineTrend, points);
});
