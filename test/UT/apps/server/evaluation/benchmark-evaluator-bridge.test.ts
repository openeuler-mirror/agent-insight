import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createBenchmarkEvaluatorBridge } from '../../../../../apps/server/src/controllers/evaluation/benchmark-evaluator';
import { createBenchmarkEvaluatorCommand } from '../../../../../packages/core/evaluation/adapters/benchmark-evaluator-command';
import { createErrorReporter } from '../../../../../packages/core/foundation/common/errors/runtime';
import { benchmarkSha256, createBenchmarkEvaluatorDispatch } from '../../../../../packages/core/evaluation/adapters/benchmark-evaluator-http';
import type { BenchmarkEvaluationDispatch } from '../../../../../packages/core/evaluation/interfaces/benchmark-service';

async function start(server: Server) {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return 'http://127.0.0.1:' + address.port;
}

async function stop(server: Server) {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

test('configured evaluator reads verified bytes and retries the persisted computed completion', async t => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'native-benchmark-scorer-ut-'));
  const executable = join(stateDirectory, 'real-scorer.cjs');
  const counters = join(stateDirectory, 'count');
  await writeFile(executable, `#!${process.execPath}
const fs = require('node:fs')
const request = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
fs.appendFileSync(${JSON.stringify(counters)}, 'ran\\n')
const data = fs.readFileSync(request.artifacts[0].path, 'utf8')
const ok = data === request.payload.expected
console.log(JSON.stringify({score: ok ? 100 : 0, verdict: ok ? 'pass' : 'fail', summary: 'Compared actual artifact with expected text'}))
`, { mode: 0o700 });
  const expectedAuth = 'Bearer scoped-evaluation-credential-123';
  const submitted = Buffer.from('Shipped');
  const callbacks: Record<string, unknown>[] = [];
  let downloads = 0;
  const platform = createServer(async (req, res) => {
    if (req.headers.authorization !== expectedAuth) {
      res.writeHead(401).end();
      return;
    }
    if (req.url?.endsWith('/submissions/submission-1/content')) {
      downloads++;
      res.writeHead(200).end(submitted);
      return;
    }
    if (req.url?.endsWith('/progress')) {
      res.writeHead(200).end('{"accepted":true,"desiredState":"continue"}');
      return;
    }
    assert.ok(req.url?.endsWith('/complete'));
    const chunks: Uint8Array[] = [];
    for await (const chunk of req) chunks.push(chunk);
    callbacks.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    res.writeHead(callbacks.length === 1 ? 503 : 200).end('{"accepted":true}');
  });
  const platformUrl = await start(platform);
  t.after(() => stop(platform));
  const token = 'scorer-admission-credential-123';
  const diagnostics: { errorId?: string; requestId?: string }[] = [];
  const reporter = createErrorReporter({ log: (_level, _message, fields) => diagnostics.push(fields) });
  const scorer = await createBenchmarkEvaluatorCommand({ binary: executable, platformUrl, stateDirectory,
    evaluatorKey: 'artifact-check:v1' }, reporter, 'test');
  const bridge = createBenchmarkEvaluatorBridge(scorer, { token, reporter, instanceId: 'test' });
  const evaluatorUrl = await start(bridge);
  t.after(() => stop(bridge));
  const rejected = await fetch(evaluatorUrl + '/api/v1/evaluations', { method: 'POST' });
  const rejection = await rejected.json();
  assert.equal(rejected.status, 401);
  assert.equal(rejection.code, 'BENCHMARK_EVALUATOR_AUTH_REQUIRED');
  assert.match(rejection.error_id, /^[a-f0-9-]{36}$/);
  assert.equal(rejected.headers.get('X-Request-Id'), rejection.request_id);
  assert.ok(diagnostics.some(item => item.errorId === rejection.error_id && item.requestId === rejection.request_id));
  const job: BenchmarkEvaluationDispatch = {
    projectId: 'team-1', evaluationId: 'evaluation-1', executionRunId: 'run-1', experimentId: 'experiment-1', caseId: 'case-1',
    datasetContentHash: benchmarkSha256('demo-dataset'), adapterKey: 'demo-adapter', evaluatorKey: 'artifact-check:v1',
    timeoutSeconds: 15, artifacts: [{ artifactId: 'submission-1', name: 'answer.txt', mediaType: 'text/plain',
      sizeBytes: submitted.length, sha256: benchmarkSha256(submitted) }],
    payload: { expected: 'Canceled' }, agentModel: 'loopback-fixture', callbackToken: expectedAuth.slice(7),
  };
  const dispatch = createBenchmarkEvaluatorDispatch({ evaluatorUrl, platformUrl, token });
  await Promise.all([dispatch(job), dispatch(job)]);
  for (let i = 0; i < 100 && callbacks.length < 2; i++) await delay(50);
  assert.equal(callbacks.length, 2);
  assert.deepEqual(callbacks[0], callbacks[1]);
  assert.deepEqual(callbacks[0].rawResult, { score: 0, verdict: 'fail', summary: 'Compared actual artifact with expected text' });
  assert.equal(downloads, 1);
  assert.equal(await readFile(counters, 'utf8'), 'ran\n');
  const journalPath = join(stateDirectory, 'evaluation-1.json');
  let journal = '';
  for (let i = 0; i < 20; i++) {
    journal = await readFile(journalPath, 'utf8');
    if (!journal.includes(job.callbackToken)) break;
    await delay(25);
  }
  assert.equal(journal.includes(job.callbackToken), false);
  await assert.rejects(dispatch({ ...job, payload: { expected: 'Shipped' } }), /rejected this job/);
});

test('scorer rejects a journal directory writable by other users', async () => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'native-benchmark-scorer-unsafe-'));
  await chmod(stateDirectory, 0o777);
  await assert.rejects(createBenchmarkEvaluatorCommand({
    binary: process.execPath, platformUrl: 'http://127.0.0.1:8100',
    stateDirectory, evaluatorKey: 'artifact-check',
  }, createErrorReporter({ log() {} }), 'test'), /BENCHMARK_EVALUATOR_STATE_DIRECTORY_INVALID/);
});
