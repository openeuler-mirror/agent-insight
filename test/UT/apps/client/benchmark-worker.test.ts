import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { createBenchmarkWorker, openBenchmarkSpool } from '../../../../apps/client/src/bootstrap/benchmark-worker';
import { DeviceRequestError } from '../../../../apps/client/src/communication/device-request';
import { createBenchmarkRunner } from '../../../../apps/client/src/handlers/benchmark-execution';
import type { BenchmarkExecutionCompletion } from '../../../../packages/core/evaluation/interfaces/benchmark-service';

const call = promisify(execFile);
const sha = (bytes: Uint8Array) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');

test('runs the configured executable, replays an upload and a completion without rerunning, and reports exact artifact bytes', {
  skip: process.platform !== 'linux' && process.platform !== 'darwin',
}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'ai-benchmark-device-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runner = join(root, 'runner');
  const invocations = join(root, 'invocations');
  await writeFile(runner, `#!${process.execPath}
const fs = require('node:fs');
const task = JSON.parse(fs.readFileSync(0, 'utf8'));
if ('callbackToken' in task || process.env.DEVICE_CLIENT_TOKEN || task.payload.target !== 'fixture' || task.model !== '') process.exit(4);
fs.appendFileSync(${JSON.stringify(invocations)}, 'executed\\n');
fs.writeFileSync('answer.txt', 'actual ' + task.input);
process.stdout.write(JSON.stringify({ artifacts: [{name: 'answer.txt', mediaType: 'text/plain'}], traceId: 'a'.repeat(32) }));
`, { mode: 0o700 });
  const project = '/v1/projects/benchmark';
  const base = project + '/evaluation/benchmark';
  const deviceToken = 'device-token-for-benchmark-protocol-fixture';
  const callbackToken = 'benchmark-run-token-for-protocol-fixture';
  const command = { runId: 'run-1', caseId: 'case-1', externalCaseId: 'external-1', adapterKey: 'fixture',
    agent: 'local', model: '', timeoutSeconds: 30, input: 'device output', payload: {target: 'fixture'}, callbackToken };
  const requests: { path: string; authorization?: string; body?: unknown }[] = [];
  let uploads = 0;
  let completions = 0;
  const artifact = Buffer.from('actual device output');
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      const path = req.url!;
      const authorization = req.headers.authorization;
      let result: unknown = { accepted: true, desiredState: 'continue' };
      let body: unknown;
      if (path === base + '/devices/device-1/commands') {
        assert.equal(authorization, 'Bearer ' + deviceToken);
        result = {items: [command]};
      } else if (path === project + '/platform/reliability/clients/heartbeat') {
        assert.equal(authorization, 'Bearer ' + deviceToken);
        result = { ok: true, nextHeartbeatSeconds: 60 };
      } else {
        assert.equal(authorization, 'Bearer ' + callbackToken);
        if (path === project + '/artifacts') {
          assert.equal(req.headers['x-artifact-purpose'], 'benchmark.execution');
          assert.equal(req.headers['x-artifact-resource'], 'run-1');
          assert.equal(req.headers['x-artifact-name'], 'answer.txt');
          assert.equal(req.headers['x-artifact-sha256'], sha(artifact));
          assert.equal(req.headers['content-type'], 'text/plain');
          assert.equal(req.headers['content-length'], String(artifact.length));
          assert.deepEqual(bytes, artifact);
          result = {artifactId: 'artifact-1', sha256: sha(artifact), size: artifact.length};
          if (++uploads === 1) return req.socket.destroy();
          res.statusCode = 201;
        } else {
          body = JSON.parse(bytes.toString());
          if (path.endsWith('/complete')) {
            assert.equal(path, base + '/runs/run-1/complete');
            assert.equal((body as { status: string }).status, 'succeeded');
            result = { accepted: true, status: 'submitted' };
            if (++completions === 1) {
              requests.push({path, authorization, body});
              return req.socket.destroy();
            }
          }
        }
      }
      requests.push({path, authorization, body});
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(result));
    } catch (error) {
      res.writeHead(500);
      res.end();
      server.emit('fixture-failure', error);
    }
  });
  const failures: unknown[] = [];
  server.on('fixture-failure', error => failures.push(error));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise<void>(resolve => server.close(() => resolve())); });
  const port = (server.address() as {port: number}).port;
  const env = { ...process.env, DEVICE_CLIENT_URL: 'http://127.0.0.1:' + port,
    DEVICE_CLIENT_PROJECT_ID: 'benchmark', DEVICE_CLIENT_ID: 'device-1', DEVICE_CLIENT_TOKEN: deviceToken,
    DEVICE_CLIENT_STATE_DIRECTORY: root, DEVICE_BENCHMARK_RUNNER: runner };
  const run = () => call(process.execPath, ['--import', 'tsx', 'apps/client/cli/execute-benchmarks.ts', '--once'], { env, timeout: 15_000 });
  await assert.rejects(run(), /DEVICE_BENCHMARK_REQUEST_FAILED/);
  await assert.rejects(run(), /DEVICE_BENCHMARK_REQUEST_FAILED/);
  await run();
  assert.deepEqual(failures, []);
  assert.equal(await readFile(invocations, 'utf8'), 'executed\n');
  assert.equal(uploads, 2);
  assert.equal(completions, 2);
  assert.equal(requests.filter(row => row.path === base + '/devices/device-1/commands').length, 1);
  const results = requests.filter(row => row.path.endsWith('/complete')).map(row => row.body);
  assert.deepEqual(results[0], results[1]);
  assert.deepEqual(results[1], { kind: 'execution', status: 'succeeded',
    artifacts: [{ artifactId: 'artifact-1', name: 'answer.txt', sha256: sha(artifact) }],
    runFacts: { elapsedSeconds: (results[1] as {runFacts: {elapsedSeconds: number}}).runFacts.elapsedSeconds,
      traceId: 'a'.repeat(32) },
    cleanup: { workspaceRemoved: true },
  });
});

const deviceTask = { runId: 'stopped-run', caseId: 'case-2', externalCaseId: 'external-2',
  adapterKey: 'fixture', agent: 'local', model: 'local/fixture', timeoutSeconds: 30, input: 'original task', payload: null };
const messageId = deviceTask.runId;

test('reports an interrupted local execution without repeating the runner and quarantines a fenced callback', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ai-benchmark-device-interrupted-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const command = { ...deviceTask, messageId, callbackToken: 'callback-token-fixture-interrupted' };
  const spool = await openBenchmarkSpool(root, 'fixture');
  await spool.save({ command, started: true });
  await mkdir(spool.workspace(messageId), { mode: 0o700 });
  await writeFile(join(spool.workspace(messageId), 'partial-output'), 'not a complete result');
  let submitted: BenchmarkExecutionCompletion | undefined;
  const rejected: string[] = [];
  const worker = createBenchmarkWorker(spool, {
    async poll() { return []; },
    async heartbeat() { return 30_000; },
    async progress() { assert.fail('an interrupted runner result has no new execution progress'); },
    async upload() { assert.fail('partial artifacts must not be uploaded'); },
    async complete(task, outcome) {
      assert.equal(task.runId, messageId);
      submitted = outcome;
      throw new DeviceRequestError(409, 'BENCHMARK_CALLBACK_CONFLICT');
    },
  }, async () => assert.fail('must not execute the interrupted task again'), value => rejected.push(value));
  assert.equal(await worker.work(), true);
  assert.deepEqual(submitted, { kind: 'execution', status: 'failed', artifacts: [], runFacts: { elapsedSeconds: 0 },
    cleanup: { workspaceRemoved: true },
    error: { code: 'DEVICE_BENCHMARK_RUN_INTERRUPTED', message: 'The device stopped before recording the Benchmark runner result.' },
  });
  assert.deepEqual(rejected, ['BENCHMARK_CALLBACK_CONFLICT']);
  const archived = JSON.parse(await readFile(join(root, 'fixture', messageId + '.json.rejected'), 'utf8'));
  assert.deepEqual(archived.completion, submitted);
  assert.deepEqual(await spool.pending(), []);
  assert.equal(await worker.work(), false);
});

test('will not collect an artifact symlink outside the executed workspace', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ai-benchmark-device-artifacts-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runner = join(root, 'runner');
  const output = join(root, 'workspace');
  const outside = join(root, 'outside.txt');
  await mkdir(output, { mode: 0o700 });
  await writeFile(outside, 'not benchmark output');
  await writeFile(runner, `#!${process.execPath}
const fs = require('node:fs');
fs.readFileSync(0, 'utf8');
fs.symlinkSync(${JSON.stringify(outside)}, 'answer.txt');
process.stdout.write(JSON.stringify({ artifacts: [{name: 'answer.txt', mediaType: 'text/plain'}] }));
`, { mode: 0o700 });
  const result = await (await createBenchmarkRunner(runner))(deviceTask, output);
  assert.equal(result.status, 'failed');
  if (result.status === 'failed') assert.equal(result.error.code, 'DEVICE_BENCHMARK_ARTIFACT_INVALID');
  assert.deepEqual(result.artifacts, []);
});
