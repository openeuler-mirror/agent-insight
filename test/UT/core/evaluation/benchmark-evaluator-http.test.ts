import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { createBenchmarkEvaluatorDispatch } from '../../../../packages/core/evaluation/adapters/benchmark-evaluator-http';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import type { BenchmarkEvaluationDispatch } from '../../../../packages/core/evaluation/interfaces/benchmark-service';

const job: BenchmarkEvaluationDispatch = {
  projectId: 'team-1', evaluationId: 'eval-1', executionRunId: 'run-1', experimentId: 'experiment-1', caseId: 'case-1',
  datasetContentHash: 'sha256:' + 'a'.repeat(64), adapterKey: 'smoke', evaluatorKey: 'real-command',
  timeoutSeconds: 120, artifacts: [], payload: { expected: 'ship' }, agentModel: 'fixture-model',
  callbackToken: 'scoped-evaluation-credential-123',
};

test('benchmark evaluator dispatch binds the request and callback to the durable evaluation', async t => {
  const records: { digest: string | undefined; request: Record<string, unknown> }[] = [];
  let status = 202;
  let evaluationId = job.evaluationId;
  const endpoint = createServer(async (req, res) => {
    assert.equal(req.url, '/api/v1/evaluations');
    assert.equal(req.headers.authorization, 'Bearer scorer-admission-credential-123');
    assert.equal(req.headers['idempotency-key'], job.evaluationId);
    const chunks: Uint8Array[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    records.push({ digest: req.headers['x-agent-insight-request-digest'] as string | undefined, request });
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ evaluationId, status: 'accepted' }));
  });
  await new Promise<void>(resolve => endpoint.listen(0, '127.0.0.1', resolve));
  t.after(() => { endpoint.closeAllConnections(); return new Promise<void>(resolve => endpoint.close(() => resolve())); });
  const address = endpoint.address();
  assert.ok(address && typeof address !== 'string');
  const dispatch = createBenchmarkEvaluatorDispatch({
    evaluatorUrl: 'http://127.0.0.1:' + address.port, platformUrl: 'https://platform.example', token: 'scorer-admission-credential-123',
  });
  await dispatch(job);
  await dispatch(job);
  assert.deepEqual(records[0], records[1]);
  assert.match(records[0].digest ?? '', /^sha256:[a-f0-9]{64}$/);
  assert.deepEqual(records[0].request.callback, {
    url: 'https://platform.example/v1/projects/team-1/evaluation/benchmark/evaluations/eval-1',
    token: job.callbackToken,
  });
  assert.equal(records[0].request.version, 1);
  assert.equal(Object.hasOwn(records[0].request, 'callbackToken'), false);
  status = 503;
  await assert.rejects(dispatch(job), error => error instanceof ApplicationError && error.definition.code === 'BENCHMARK_EVALUATOR_UNAVAILABLE' && error.definition.retryable);
  status = 202;
  evaluationId = 'other-evaluation';
  await assert.rejects(dispatch(job), error => error instanceof ApplicationError && error.definition.code === 'BENCHMARK_EVALUATOR_ACK_INVALID');
});
