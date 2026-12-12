import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { DeviceRequestError } from '../../../../apps/client/src/communication/device-request';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { createHarborJobRunner } from '../../../../apps/client/src/capabilities/execution/harbor-job';
import { uploadHarborTrace } from '../../../../apps/client/src/capabilities/execution/harbor-trace-delivery';
import { createBenchmarkCommandHandler, openBenchmarkSpool } from '../../../../apps/client/src/bootstrap/benchmark-worker';
import { createDeviceCommandWorker, openDeviceCommandSpool } from '../../../../apps/client/src/bootstrap/device-command-worker';
import { createDeviceCommandWebSocket, deviceCommandSocketUrl } from '../../../../apps/client/src/communication/evaluation-websocket';
import { createBenchmarkRunner } from '../../../../apps/client/src/handlers/benchmark-execution';
import type { BenchmarkExecutionCompletion } from '../../../../packages/core/evaluation/interfaces/benchmark-service';

test('Benchmark resumes exact artifact receipts and retries a lost WebSocket RESULT without rerunning', {
  skip: process.platform !== 'linux' && process.platform !== 'darwin',
}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'ai-benchmark-command-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runner = join(root, 'runner'), invocations = join(root, 'invocations');
  await writeFile(runner, '#!' + process.execPath + '\n' + `
const fs = require('node:fs');
const task = JSON.parse(fs.readFileSync(0, 'utf8'));
if (task.callbackToken || task.input !== 'trial' || process.env.DEVICE_CLIENT_TOKEN) process.exit(4);
fs.appendFileSync(${JSON.stringify(invocations)}, 'once\\n');
for (const name of ['a.txt','b.txt']) fs.writeFileSync(name, 'native ' + name);
process.stdout.write(JSON.stringify({ artifacts: ['a.txt','b.txt'].map(name => ({name,mediaType:'text/plain'})) }));
`, { mode: 0o700 });
  const token = 'benchmark-device-command-fixture-token';
  const callbackToken = 'benchmark-callback-command-fixture-token';
  const input = { runId: 'br-run-1', caseId: 'case-1', externalCaseId: 'external-1', adapterKey: 'fixture', agent: 'local',
    model: '', timeoutSeconds: 30, input: 'trial', payload: null, callbackToken };
  const bytes = JSON.stringify(input);
  const command = { type: 'benchmark.execute', version: '1', messageId: input.runId, correlationId: input.runId, attempt: 1, input,
    payload: { id: input.runId, revision: '1', projectId: 'default', sizeBytes: Buffer.byteLength(bytes),
      digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex') } };
  const uploads = new Map<string, number>();
  const requests: string[] = [];
  const server = createServer(async (req, res) => {
    requests.push(req.method + ' ' + req.url);
    if (req.url !== '/v1/projects/default/artifacts') { res.writeHead(404).end(); return; }
    assert.equal(req.headers.authorization, 'Bearer ' + callbackToken);
    assert.equal(req.headers['x-artifact-purpose'], 'benchmark.execution');
    assert.equal(req.headers['x-artifact-resource'], input.runId);
    const received = [];
    for await (const chunk of req) received.push(chunk);
    const content = Buffer.concat(received);
    const name = String(req.headers['x-artifact-name']);
    const sha256 = 'sha256:' + createHash('sha256').update(content).digest('hex');
    assert.equal(req.headers['x-artifact-sha256'], sha256);
    assert.equal(content.toString(), 'native ' + name);
    const count = (uploads.get(name) ?? 0) + 1;
    uploads.set(name, count);
    if (name === 'b.txt' && count === 1) { req.socket.destroy(); return; }
    res.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({
      artifactId: 'artifact-' + name[0], sha256, size: content.length,
    }));
  });
  const ws = new WebSocketServer({ server });
  const results: unknown[] = [], progress: string[] = [];
  let readyCount = 0;
  ws.on('connection', (socket, req) => {
    assert.equal(req.headers.authorization, 'Bearer ' + token);
    socket.on('message', raw => {
      const frame = JSON.parse(raw.toString());
      if (frame.type === 'READY') { readyCount++; socket.send(JSON.stringify({ type: 'COMMAND', command })); return; }
      assert.equal(frame.commandType, command.type);
      assert.equal(frame.messageId, command.messageId);
      if (frame.type === 'PROGRESS') progress.push(frame.progress.stage);
      if (frame.type === 'RESULT') {
        results.push(frame.result);
        if (results.length === 1) { socket.terminate(); return; }
      }
      socket.send(JSON.stringify({ type: 'RECEIPT', requestId: frame.requestId, state: frame.type === 'RESULT' ? 'processed' : 'received' }));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    for (const socket of ws.clients) socket.terminate();
    server.closeAllConnections();
    await Promise.all([new Promise(resolve => ws.close(resolve)), new Promise(resolve => server.close(resolve))]);
  });
  const config = { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, projectId: 'default', clientId: 'dev', token };
  const capability = { type: 'benchmark.execute', version: '1' };
  const socket = createDeviceCommandWebSocket(deviceCommandSocketUrl(config), token, config.projectId, [capability]);
  t.after(() => socket.close());
  const diskRun = await createBenchmarkRunner(runner);
  const spool = await openDeviceCommandSpool(root, 'shared');
  const outcomes = await openBenchmarkSpool(root, 'benchmark');
  const handler = createBenchmarkCommandHandler(outcomes, socket, config, diskRun);
  const work = () => createDeviceCommandWorker(spool, socket, [handler]).work(AbortSignal.timeout(5_000));
  await assert.rejects(work(), /fetch failed/);
  assert.equal((await outcomes.read(input.runId))?.receipts?.length, 1);
  await assert.rejects(work(), /DEVICE_WEBSOCKET_DISCONNECTED/);
  assert.equal((await outcomes.read(input.runId))?.receipts?.length, 2);
  assert.equal(await work(), true);
  assert.equal(await readFile(invocations, 'utf8'), 'once\n');
  assert.equal(readyCount, 1);
  assert.deepEqual([...uploads], [['a.txt', 1], ['b.txt', 2]]);
  assert.ok(requests.every(request => request === 'POST /v1/projects/default/artifacts'));
  assert.deepEqual(progress, ['preparing', 'agent_running', 'collecting', 'uploading', 'cleaning']);
  assert.equal(results.length, 2);
  assert.deepEqual(results[0], results[1]);
  assert.deepEqual(await outcomes.pending(), []);
  assert.deepEqual(await spool.pending(), []);
});

for (const fenced of [false, true]) {
  test('reports an uncertain Benchmark start without running the executable again' + (fenced ? ' and archives a fenced result' : ''), async t => {
    const root = await mkdtemp(join(tmpdir(), 'ai-benchmark-command-restart-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const input = { runId: 'br-interrupted', caseId: 'case', externalCaseId: 'external', adapterKey: 'fixture', agent: 'local',
      model: '', timeoutSeconds: 30, input: 'trial', payload: null, callbackToken: 'benchmark-callback-fixture-token' };
    const command = { type: 'benchmark.execute', version: '1', messageId: input.runId, correlationId: 'experiment', attempt: 1, input,
      payload: { id: input.runId, revision: '1', projectId: 'default', sizeBytes: 1, digest: 'stable' } };
    const config = { url: 'http://127.0.0.1:1', projectId: 'default', clientId: 'dev', token: 'benchmark-callback-fixture-token' };
    const spool = await openDeviceCommandSpool(root, 'shared');
    const outcomes = await openBenchmarkSpool(root, 'benchmark');
    await spool.save({ command, started: true });
    await outcomes.save({ command: { ...input, messageId: input.runId }, started: true });
    const handler = createBenchmarkCommandHandler(outcomes, {
      async progress() { assert.fail('interrupted Benchmark cannot emit new progress'); },
      async upload() { assert.fail('interrupted Benchmark cannot emit Harbor Case results'); },
    }, config, async () => assert.fail('uncertain Benchmark execution must not run again'));
    const worker = createDeviceCommandWorker(spool, {
      async receive() { assert.fail('unexpected claim'); }, cancelSignal: () => new AbortController().signal,
      async ack() { return 'received'; },
      async upload(_command, value) {
        const result = value as BenchmarkExecutionCompletion;
        assert.equal(result.status, 'failed');
        assert.equal(result.error?.code, 'DEVICE_BENCHMARK_RUN_INTERRUPTED');
        assert.deepEqual(result.artifacts, []);
        if (fenced) throw new DeviceRequestError(409, 'BENCHMARK_CALLBACK_CONFLICT');
        return 'failed';
      },
    }, [handler]);
    assert.equal(await worker.work(), true);
    assert.deepEqual(await outcomes.pending(), []);
    assert.deepEqual(await spool.pending(), []);
    if (fenced) {
      const archived = JSON.parse(await readFile(join(root, 'benchmark', input.runId + '.json.rejected'), 'utf8'));
      assert.equal(archived.completion.error.code, 'DEVICE_BENCHMARK_RUN_INTERRUPTED');
    }
  });
}

test('a restarted Harbor client retries a spooled Trial and preserves its diagnostic while progress is blocked', async t => {
  const root = await mkdtemp(join(tmpdir(), 'harbor-finished-'));
  const workspace = join(root, 'job');
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(workspace, { mode: 0o700 });
  await mkdir(join(workspace, 'ready'));
  const runId = 'case-finished';
  for (const stage of ['trial-started', 'scoring-started']) {
    await mkdir(join(workspace, stage));
    await writeFile(join(workspace, stage, runId), '');
  }
  const error = 'OpenCode 挂载检查失败：当前版本缺少命令定义';
  const packet = JSON.stringify({ runId, error, errorCode: 'AGENT_MOUNT_FAILED' });
  for (const [path, text] of [['started', ''], ['finished', 'failed'], ['ready/' + runId + '.json', packet]]) {
    await writeFile(join(workspace, path), text);
  }
  let attempts = 0;
  const uploads: string[] = [];
  const server = createServer(async (req, res) => {
    attempts++;
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    uploads.push(bytes.toString());
    if (attempts === 1) res.writeHead(503).end();
    else res.end(JSON.stringify({ artifactId: 'saved-trial', size: bytes.length, sha256: req.headers['x-artifact-sha256'] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const token = 'fixture-callback-token-32-bytes-long';
  const run = await createHarborJobRunner({ cache: root, script: join(workspace, 'started'),
    prepare: async () => assert.fail('a finished Case must never restart Harbor') }, {
    url: 'http://127.0.0.1:' + (server.address() as AddressInfo).port, projectId: 'default', clientId: 'device', token });
  let receipts = 0;
  let progressReports = 0;
  const outcome = await run({ kind: 'harbor-job', jobId: 'job', runIds: [runId], timeoutSeconds: 60,
    bundle: { digest: 'unused', sizeBytes: 1 }, callbackToken: token }, workspace, {
    async progress(_input, signal) {
      progressReports++;
      if (!signal.aborted) await once(signal, 'abort');
    },
    async complete(result) {
      receipts++;
      assert.equal(progressReports, 1);
      assert.deepEqual(result.completion.error, { code: 'AGENT_MOUNT_FAILED', message: error });
      const { harborTrialStartedAt, harborScoringStartedAt } = result.completion.runFacts;
      assert(typeof harborTrialStartedAt === 'number' && typeof harborScoringStartedAt === 'number');
      assert(harborScoringStartedAt >= harborTrialStartedAt);
    },
  }, AbortSignal.timeout(8000));
  assert.equal(outcome.status, 'failed');
  assert.equal(receipts, 1);
  assert.deepEqual(uploads, [packet, packet]);
  assert.equal(await readFile(join(workspace, runId + '.received'), 'utf8'), '');
  await writeFile(join(workspace, 'jiuwen-runtime-failed'), '');
  const setupFailure = await run({ kind: 'harbor-job', jobId: 'job', runIds: ['unstarted'],
    selection: { platform: 'openjiuwen', agent: 'jiuwenswarm', model: 'fixture' },
    timeoutSeconds: 60, bundle: { digest: 'unused', sizeBytes: 1 }, callbackToken: token }, workspace,
  { async progress() {}, async complete() { assert.fail('no trial was started'); } });
  assert.deepEqual(setupFailure, { kind: 'harbor-job', status: 'failed', issue: 'DEVICE_HARBOR_JIUWEN_RUNTIME_PREPARATION_FAILED' });
});

test('a rejected Harbor scoring frame does not stop later Trial start reports', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'harbor-scoring-rejected-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  for (const directory of ['ready', 'trial-started', 'scoring-started']) await mkdir(join(workspace, directory));
  const first = 'case-first', second = 'case-second';
  await Promise.all([
    writeFile(join(workspace, 'started'), ''), writeFile(join(workspace, 'finished'), 'succeeded'),
    writeFile(join(workspace, 'trial-started', first), ''), writeFile(join(workspace, 'scoring-started', first), ''),
    writeFile(join(workspace, 'ready', first + '.json'), JSON.stringify({ runId: first })),
  ]);
  const started = new Set<string>();
  const received = new Set<string>();
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    if (!started.has(second)) res.writeHead(503).end();
    else res.end(JSON.stringify({ artifactId: 'saved-trial', size: Buffer.concat(chunks).length,
      sha256: req.headers['x-artifact-sha256'] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const token = 'fixture-callback-token-32-bytes-long';
  const run = await createHarborJobRunner({ cache: workspace, script: join(workspace, 'started'),
    prepare: async () => assert.fail('a spooled Job must never restart Harbor') }, {
    url: 'http://127.0.0.1:' + (server.address() as AddressInfo).port, projectId: 'default', clientId: 'device', token });
  const outcome = await run({ kind: 'harbor-job', jobId: 'job', runIds: [first, second], timeoutSeconds: 60,
    bundle: { digest: 'unused', sizeBytes: 1 }, callbackToken: token }, workspace, {
    async progress(input) {
      if (input.scoringStartedAtByRunId) {
        assert.deepEqual(Object.keys(input.scoringStartedAtByRunId), [first]);
        await writeFile(join(workspace, 'trial-started', second), '');
        await writeFile(join(workspace, 'ready', second + '.json'), JSON.stringify({ runId: second }));
        throw new DeviceRequestError(400, 'HARBOR_JOB_PROGRESS_INVALID');
      }
      for (const id of input.startedRunIds ?? []) started.add(id);
    },
    async complete({ runId }) { received.add(runId); },
  }, AbortSignal.timeout(6000));
  assert.equal(outcome.status, 'succeeded');
  assert.deepEqual(started, new Set([first, second]));
  assert.deepEqual(received, started);
});

test('a late Case 403 is isolated and two Harbor Jobs share the Trial upload limit', async t => {
  const root = await mkdtemp(join(tmpdir(), 'harbor-spooled-trials-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const capacity = Promise.withResolvers<void>();
  let inflight = 0, peak = 0;
  const attempts = new Map<string, number>();
  const accepted = new Set<string>();
  const server = createServer(async (req, res) => {
    const id = String(req.headers['x-artifact-resource']);
    attempts.set(id, (attempts.get(id) ?? 0) + 1);
    peak = Math.max(peak, ++inflight);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    await capacity.promise;
    await delay(10);
    inflight--;
    if (id === 'case-0-0') res.writeHead(403).end(JSON.stringify({ code: 'BENCHMARK_CALLBACK_FORBIDDEN' }));
    else res.end(JSON.stringify({ artifactId: 'saved-' + id, size: Buffer.concat(chunks).length, sha256: req.headers['x-artifact-sha256'] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const script = join(root, 'fixture-script');
  await writeFile(script, '');
  const token = 'fixture-callback-token-32-bytes-long';
  const run = await createHarborJobRunner({ cache: root, script,
    prepare: async () => assert.fail('completed trials must not execute again') }, {
    url: 'http://127.0.0.1:' + (server.address() as AddressInfo).port, projectId: 'default', clientId: 'device', token });
  const signal = AbortSignal.timeout(7_000);
  const workspaces = await Promise.all([0, 1].map(async index => {
    const workspace = join(root, 'job-' + index);
    await mkdir(workspace, { mode: 0o700 });
    await mkdir(join(workspace, 'ready'));
    await writeFile(join(workspace, 'started'), '');
    await writeFile(join(workspace, 'finished'), 'succeeded');
    const runIds = Array.from({ length: 20 }, (_, indexOfCase) => `case-${index}-${indexOfCase}`);
    await Promise.all(runIds.map(runId => writeFile(join(workspace, 'ready', runId + '.json'), JSON.stringify({ runId }), { mode: 0o600 })));
    return { workspace, runIds, jobId: 'job-' + index };
  }));
  const work = workspaces.map(({ workspace, runIds, jobId }) => run({ kind: 'harbor-job', jobId, runIds,
    bundle: { digest: 'unused', sizeBytes: 1 }, callbackToken: token, timeoutSeconds: 30 }, workspace, {
    async progress() {},
    async complete({ runId }) { accepted.add(runId); },
  }, signal));
  try {
    while (peak < 4) await delay(10, undefined, { signal });
    await delay(100);
    assert.equal(attempts.size, 4);
  } finally {
    capacity.resolve();
    const outcomes = await Promise.all(work);
    assert(outcomes.every(outcome => outcome.status === 'succeeded'));
  }
  assert.equal(peak, 4);
  assert.equal(attempts.size, 40);
  assert([...attempts.values()].every(count => count === 1));
  assert.equal(accepted.size, 39);
  assert(!accepted.has('case-0-0'));
  assert.equal(await readFile(workspaces[0].workspace + '.rejected-trials/case-0-0.json', 'utf8'), '{"runId":"case-0-0"}');
});

test('Harbor accepts a Trace upload only when the OTLP receipt confirms its Trace ID', async t => {
  const root = await mkdtemp(join(tmpdir(), 'harbor-trace-receipt-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'trace.json');
  const traceId = 'a'.repeat(32);
  await writeFile(path, '{"resourceSpans":[]}');
  let acknowledged: string | undefined;
  const server = createServer((req, res) => {
    req.resume();
    if (acknowledged) res.setHeader('X-Agent-Insight-Trace-Id', acknowledged);
    res.end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const project = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1/projects/default';
  const upload = () => uploadHarborTrace(project, 'fixture-capture-key', 'fixture-run', { path, traceId, extension: 'json' },
    AbortSignal.timeout(3000));
  assert.equal(await upload(), false);
  acknowledged = 'b'.repeat(32);
  assert.equal(await upload(), false);
  acknowledged = traceId;
  assert.equal(await upload(), true);
});
