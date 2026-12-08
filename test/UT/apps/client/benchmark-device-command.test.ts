import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { DeviceRequestError } from '../../../../apps/client/src/communication/device-request';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { WebSocketServer } from 'ws';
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
