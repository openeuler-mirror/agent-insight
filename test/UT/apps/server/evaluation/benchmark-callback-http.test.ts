import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createBenchmarkController } from '../../../../../apps/server/src/controllers/evaluation/benchmark';
import { createProjectAccess, json } from '../../../../../apps/server/src/http/shared/project-request';
import { createBenchmarkMock } from '../../../../../packages/core/evaluation/adapters/benchmark-mock';
import { createErrorReporter, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { createBootstrapAccess } from '../../../../../packages/core/project-auth/adapters/credentials/bootstrap-token';

test('Benchmark callback REST separates run and evaluator credentials and finalizes uploaded artifacts exactly once', async () => {
  const projectId = 'benchmark-callback-http';
  const projectToken = 'benchmark-local-project-token';
  const deviceSecret = 'test-device-secret-not-a-token';
  const evaluationSecret = 'test-evaluation-secret-not-a-token';
  const actor = { projectId, workspaceId: projectId, principalId: 'user-a', requestId: 'test-request' };
  let now = Date.UTC(2026, 10, 28);
  const service = createBenchmarkMock({ now: () => now, preparingMs: 10, runningMs: 20,
    callbacks: { projectId, deviceSecret, evaluationSecret } });
  const dataset = await service.dataset(actor);
  const { items: [target] } = await service.targets(actor, dataset.id, dataset.revision);
  const selection = { caseIds: dataset.cases.map(row => row.id), clientId: target.clientId, platform: target.platform,
    agent: target.agents[0], model: target.models[0], timeoutSeconds: 300, concurrency: 1 };
  const prep = await service.prepare(actor, { requestId: 'prepare-callbacks', datasetId: dataset.id, mode: 'generate', ...selection });
  assert.ok('taskId' in prep);
  now += 100;
  const experiment = await service.create(actor, { name: 'Callback integration', plan: {
    mode: 'benchmark', dataset: { id: dataset.id, revision: dataset.revision, digest: dataset.digest },
    adapterKey: dataset.benchmark.adapterKey, evaluatorKey: dataset.benchmark.evaluatorKey,
    environment: { taskId: prep.taskId, contextDigest: prep.contextDigest }, ...selection,
  } }, 'create-callbacks');
  await service.start(actor, experiment.id, 'start-callbacks');
  now += 1_000;
  const initial = await service.report(actor, experiment.id, {});
  assert.equal(initial.status, 'queued');
  const [first, second] = initial.cases;
  const executionId = first.execution.runId;
  const secondId = second.execution.runId;
  const sign = (kind: 'execution' | 'evaluation', id: string) =>
    Buffer.from(id).toString('base64url') + '.' + createHmac('sha256', kind === 'execution' ? deviceSecret : evaluationSecret)
      .update(JSON.stringify([projectId, kind, id])).digest('base64url');
  const control = createBenchmarkController(service, createProjectAccess(createBootstrapAccess({
    projectId, token: projectToken, principalId: 'user-a',
  })), 4_096);
  const reporter = createErrorReporter({ log() {} });
  const server = createServer((req, res) => {
    void control(req, res, new URL(req.url ?? '/', 'http://local'), 'test-request').then(handled => {
      if (!handled) json(res, 404, {});
    }).catch(error => {
      const { category, response } = reporter.capture(error, { requestId: 'test-request', module: 'evaluation' });
      json(res, httpStatusForError(category), response);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const base = 'http://127.0.0.1:' + addr.port + '/v1/projects/';
  function call(path: string, token: string, body?: unknown, project = projectId) {
    const isForm = body instanceof FormData;
    return fetch(base + project + '/evaluation/benchmark/' + path, { method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer ' + token, ...(body !== undefined && !isForm && { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body) });
  }
  async function data(response: Response, status: number) {
    const parsed = await response.json();
    assert.equal(response.status, status, JSON.stringify(parsed));
    if (status >= 400) assert.equal(parsed.request_id, 'test-request');
    return parsed;
  }
  function sha(text: string) { return 'sha256:' + createHash('sha256').update(text).digest('hex'); }
  function upload(meta: object, name: string, text: string) {
    const form = new FormData();
    form.set('metadata', JSON.stringify(meta));
    form.set('file', new Blob([text], { type: 'text/plain' }), name);
    return form;
  }

  const runToken = sign('execution', executionId);
  const timestamp = new Date(now).toISOString();
  const status = { kind: 'execution', stage: 'collecting', occurredAt: timestamp, progress: { traceId: 'demo-trace' } };
  const runPath = 'runs/' + executionId;
  try {
    await data(await call(runPath + '/progress', projectToken, status), 401);
    await data(await call(runPath + '/progress', runToken, status, 'another-project'), 401);
    await data(await call('runs/' + secondId + '/progress', runToken, status), 403);
    await data(await call(runPath + '/progress', sign('evaluation', executionId), status), 401);
    assert.deepEqual(await data(await call(runPath + '/progress', runToken, status), 200), { accepted: true, desiredState: 'continue' });
    await data(await call(runPath + '/progress', runToken, { ...status, stage: 'agent_running' }), 200);
    assert.equal((await service.report(actor, experiment.id, {})).cases[0].runStatus, 'collecting');

    const submission = 'A demo submission';
    const submissionMetadata = { runId: executionId, sha256: sha(submission) };
    await data(await call('artifacts', runToken, upload({ ...submissionMetadata, runId: secondId }, 'submission.txt', submission)), 403);
    await data(await call('artifacts', runToken, upload(submissionMetadata, 'submission.txt', 'changed')), 422);
    await data(await call('artifacts', runToken, upload(submissionMetadata, 'submission.txt', 'x'.repeat(5_000))), 413);
    const receipt = await data(await call('artifacts', runToken, upload(submissionMetadata, 'submission.txt', submission)), 201);
    assert.equal(receipt.size, Buffer.byteLength(submission));
    assert.deepEqual(await data(await call('artifacts', runToken, upload(submissionMetadata, 'submission.txt', submission)), 201), receipt);
    await data(await call('artifacts', runToken, upload({ ...submissionMetadata, sha256: sha('other') }, 'submission.txt', 'other')), 409);
    const complete = { kind: 'execution', status: 'succeeded', runFacts: { traceId: 'demo-trace' }, cleanup: {},
      artifacts: [{ artifactId: receipt.artifactId, name: 'submission.txt', sha256: receipt.sha256 }] };
    const checkpoint = await data(await call(runPath + '/complete', runToken, complete), 200);
    assert.equal(checkpoint.status, 'submitted');
    assert.deepEqual(await data(await call(runPath + '/complete', runToken, complete), 200), checkpoint);
    await data(await call(runPath + '/complete', runToken, { ...complete, cleanup: { changed: true } }), 409);

    const evaluationId = checkpoint.evaluationRunId as string;
    const evaluatorToken = sign('evaluation', evaluationId);
    const evalPath = 'evaluations/' + evaluationId;
    const evalProgress = { kind: 'evaluation', stage: 'running_harness', occurredAt: timestamp };
    await data(await call(evalPath + '/progress', runToken, evalProgress), 401);
    await data(await call(evalPath + '/progress', evaluatorToken, evalProgress), 200);
    await data(await call(evalPath + '/progress', evaluatorToken, { ...evalProgress, stage: 'preparing_runtime' }), 200);
    assert.equal((await service.report(actor, experiment.id, {})).cases[0].evaluation?.status, 'running_evaluator');
    const evidence = 'A demo evaluator proof';
    const proof = await data(await call(evalPath + '/artifacts', evaluatorToken, upload({
      evaluationId, sha256: sha(evidence), kind: 'report',
    }, 'proof.txt', evidence)), 201);
    const evaluationCompletion = { status: 'completed', rawResult: { verdict: 'pass', score: 0.9, summary: 'Confirmed' },
      evidenceArtifactIds: [proof.artifactId], runtimeFacts: {}, cleanup: {} };
    await data(await call(evalPath + '/complete', evaluatorToken, { ...evaluationCompletion, evidenceArtifactIds: [receipt.artifactId] }), 422);
    const scored = await data(await call(evalPath + '/complete', evaluatorToken, evaluationCompletion), 200);
    assert.equal(scored.normalizedResult.score, 0.9);
    assert.deepEqual(await data(await call(evalPath + '/complete', evaluatorToken, evaluationCompletion), 200), scored);
    await data(await call(evalPath + '/complete', evaluatorToken, { ...evaluationCompletion, rawResult: {} }), 409);
    assert.equal(await (await call('artifacts/' + receipt.artifactId + '/content', projectToken)).text(), submission);
    assert.equal(await (await call(evalPath + '/artifacts/' + proof.artifactId + '/content', projectToken)).text(), evidence);
    await data(await call('artifacts/' + receipt.artifactId + '/content', runToken), 401);

    await data(await call('runs/' + secondId + '/complete', sign('execution', secondId), { kind: 'execution', status: 'failed',
      runFacts: {}, cleanup: {}, artifacts: [], error: { code: 'MOCK_DEVICE_FAILURE', message: 'Fixture device failed.' } }), 200);
    const report = await service.report(actor, experiment.id, {});
    assert.equal(report.status, 'completed');
    assert.deepEqual(report.cases.map(row => row.runStatus), ['evaluated', 'execution_failed']);
    assert.equal(report.progress.completed, 2);
    assert.equal(report.metrics.averageScore.value, 0.9);
    assert.equal(report.metrics.averageScore.count, 1);

    const copied = await service.copy(actor, experiment.id, { taskId: prep.taskId, contextDigest: prep.contextDigest }, 'copy-stop');
    const cancelledId = (await service.report(actor, copied.id, {})).cases[0].execution.runId;
    await service.cancel(actor, copied.id);
    await data(await call('runs/' + cancelledId + '/progress', sign('execution', cancelledId), status), 409);
    await data(await call('artifacts', sign('execution', cancelledId), upload({
      runId: cancelledId, sha256: sha(submission),
    }, 'submission.txt', submission)), 409);
    assert.equal((await service.report(actor, copied.id, {})).cases[0].runStatus, 'cancelled');
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
