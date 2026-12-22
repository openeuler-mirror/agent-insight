import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createBenchmarkController } from '../../../../../apps/server/src/controllers/evaluation/benchmark';
import { createCaseDiagnosisController } from '../../../../../apps/server/src/controllers/diagnosis/diagnosis-case';
import { createCaseDiagnosisMock } from '../../../../../packages/core/diagnosis/adapters/case-diagnosis-mock';
import { createBenchmarkCaseDiagnosisReader } from '../../../../../packages/core/diagnosis/adapters/benchmark-case-diagnosis';
import { createDiagnosisMock } from '../../../../../packages/core/diagnosis/adapters/diagnosis-mock';
import { createEvaluationController } from '../../../../../apps/server/src/controllers/evaluation/evaluation';
import { createExperimentController } from '../../../../../apps/server/src/controllers/evaluation/experiments';
import { createProjectAccess, json } from '../../../../../apps/server/src/http/shared/project-request';
import { createBenchmarkMock } from '../../../../../packages/core/evaluation/adapters/benchmark-mock';
import { createExperimentCatalog } from '../../../../../packages/core/evaluation/application/experiment-catalog';
import type { BenchmarkDataset, BenchmarkExperiment, BenchmarkReport, BenchmarkTarget, BenchmarkEnvironment } from '../../../../../packages/core/evaluation/interfaces/benchmark-service';
import type { DatasetService, DatasetVersion } from '../../../../../packages/core/evaluation/interfaces/dataset-service';
import type { ExperimentService } from '../../../../../packages/core/evaluation/interfaces/experiment-service';
import { createErrorReporter, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { createBootstrapAccess } from '../../../../../packages/core/project-auth/adapters/credentials/bootstrap-token';
import { createBuiltinEvaluatorRegistry } from '../../../../../extensions/evaluation/evaluators';

test('Benchmark REST uses actual shared entry points, preserves the normal handlers and scopes downloads', async () => {
  const project = 'benchmark-test';
  const token = 'benchmark-local-test-token-1';
  let now = Date.UTC(2026, 1, 1);
  const benchmark = createBenchmarkMock({ now: () => now, preparingMs: 100, runningMs: 200 });
  const authorize = createProjectAccess(createBootstrapAccess({ projectId: project, token, principalId: 'benchmark-user' }));
  const regularDataset: DatasetVersion = {
    id: 'a1111111-1111-4111-a111-111111111111', revision: '1', digest: 'sha256:' + '1'.repeat(64), name: 'Regular dataset',
    description: '', targetAgent: '', targetSkill: '', tags: [], datasetKind: 'trajectory', caseCount: 0,
    fields: [], cases: [], createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(),
  };
  const uncalled = () => { throw new Error('Not part of the Benchmark smoke workflow'); };
  const datasets: DatasetService = {
    list: async (_context, inputs) => ({ items: inputs.cursor ? [] : [regularDataset] }),
    get: async () => regularDataset, create: uncalled, replace: uncalled, replaceGeneratedMetadata: uncalled, remove: uncalled,
  };
  let regularCreations = 0;
  const experiments: ExperimentService = {
    create: async (_context, draft) => { regularCreations++; return { ...draft, id: 'regular-experiment',
      createdAt: new Date(now).toISOString(), state: 'draft' }; },
    list: async () => [],
    start: uncalled, report: uncalled, cancel: uncalled, rename: uncalled, listExecutionTargets: () => [],
  };
  const benchmarkController = createBenchmarkController(benchmark, authorize);
  const experimentController = createExperimentController(experiments, authorize, createExperimentCatalog(experiments, benchmark), benchmark);
  const evaluationController = createEvaluationController(datasets, {
    authorize, maxDatasetBytes: 1024 * 1024, evaluators: createBuiltinEvaluatorRegistry(), benchmark,
  });
  const caseDiagnosisController = createCaseDiagnosisController(createCaseDiagnosisMock({
    diagnosis: createDiagnosisMock({ executionId: 'fixture', now: () => now }),
    readCase: createBenchmarkCaseDiagnosisReader(benchmark),
  }), authorize, 1024 * 1024);
  const logger = { log() {} };
  const reporter = createErrorReporter(logger);
  const server = createServer((req, res) => {
    const requestId = 'test-request';
    const url = new URL(req.url ?? '/', 'http://local');
    void (async () => {
      if (await caseDiagnosisController(req, res, url, requestId)) return;
      if (await benchmarkController(req, res, url, requestId)) return;
      if (await experimentController(req, res, url, requestId)) return;
      await evaluationController(req, res, url, requestId);
    })().catch(error => {
      const { category, response } = reporter.capture(error, { requestId, module: 'evaluation', instanceId: 'test' });
      json(res, httpStatusForError(category), response);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const prefix = 'http://127.0.0.1:' + address.port + '/v1';
  const evaluation = '/projects/' + project + '/evaluation';
  const headers = { Authorization: 'Bearer ' + token };
  function get(path: string) { return fetch(prefix + path, { headers }); }
  function post(path: string, body?: unknown, key?: string) {
    return fetch(prefix + path, {
      method: 'POST', headers: { ...headers, ...(body && { 'Content-Type': 'application/json' }), ...(key && { 'Idempotency-Key': key }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async function read<T>(response: Response, expected: number): Promise<T> {
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    return data as T;
  }

  try {
    const invalidTrend = await read<{ code: string; error_id: string; request_id: string }>(
      await get(evaluation + '/experiments/test/report?includeBaseline=maybe'), 400);
    assert.equal(invalidTrend.code, 'EXPERIMENT_REPORT_QUERY_INVALID');
    assert.ok(invalidTrend.error_id);
    assert.equal(invalidTrend.request_id, 'test-request');
    const invalidDiagnosis = await read<{ code: string }>(await post(
      '/projects/' + project + '/diagnosis/experiments/test/cases/case-1/diagnoses',
      { preview: true, resultIds: Array.from({ length: 31 }, (_, index) => 'result-' + index) }), 400);
    assert.equal(invalidDiagnosis.code, 'CASE_DIAGNOSIS_INVALID');
    const list = await read<{ items: BenchmarkDataset[]; nextCursor: string }>(await get(evaluation + '/datasets?limit=1'), 200);
    const [catalogEntry] = list.items;
    assert.equal(catalogEntry.datasetKind, 'benchmark');
    assert.equal(list.nextCursor, catalogEntry.id);
    const regularPage = await read<{ items: DatasetVersion[] }>(await get(evaluation + '/datasets?limit=1&cursor=' + list.nextCursor), 200);
    assert.equal(regularPage.items[0].id, regularDataset.id);
    const fixture = await read<BenchmarkDataset>(await get(evaluation + '/datasets/' + catalogEntry.id + '?revision=1'), 200);
    assert.equal(regularDataset.datasetKind, 'trajectory');
    const { items: [target] } = await read<{ items: BenchmarkTarget[] }>(
      await get('/platform/execution-targets?' + new URLSearchParams({ projectId: project, datasetId: fixture.id, revision: fixture.revision })), 200,
    );
    const { items: modes } = await read<{ items: unknown[] }>(await get('/platform/reliability/fault-modes?projectId=' + project + '&platform=opencode'), 200);
    assert.equal(modes.length, 1);

    const fixtureRef = { id: fixture.id, revision: fixture.revision, digest: fixture.digest };
    const caseIds = fixture.cases.map(row => row.id);
    const selection = { clientId: target.clientId, agent: target.agents[0], model: target.models[0], platform: target.platform,
      concurrency: 1, timeoutSeconds: 300, caseIds };
    const prepPath = evaluation + '/experiments/environment-preparations';
    const prep = await read<BenchmarkEnvironment>(await post(prepPath, { requestId: 'request-0001', datasetId: fixture.id, mode: 'generate',
      datasetRevision: fixture.revision, datasetDigest: fixture.digest, ...selection }), 202);
    assert.equal(prep.state, 'checking');
    now += 110;
    assert.equal((await read<BenchmarkEnvironment>(await get(prepPath + '/' + prep.taskId), 200)).state, 'ready');
    const name = 'Example Benchmark';
    const draft = { name, plan: { mode: 'benchmark', dataset: fixtureRef, adapterKey: fixture.benchmark.adapterKey,
      evaluatorKey: fixture.benchmark.evaluatorKey, environment: { taskId: prep.taskId, contextDigest: prep.contextDigest }, ...selection } };
    const experiment = await read<BenchmarkExperiment>(await post(evaluation + '/experiments', draft, 'create-benchmark'), 201);
    assert.equal(experiment.state, 'draft');
    assert.equal(regularCreations, 0);
    const experimentPath = evaluation + '/experiments/' + experiment.id;
    const { items } = await read<{ items: BenchmarkExperiment[] }>(await get(evaluation + '/experiments'), 200);
    const page = await read<{ items: BenchmarkExperiment[]; total: number }>(await get(evaluation + '/experiments?limit=1&offset=0'), 200);
    assert.equal(page.total, 1);
    assert.equal(page.items[0].id, experiment.id);
    assert.deepEqual(await read(await get(evaluation + '/experiments?limit=1&offset=1'), 200), { items: [], total: 1 });
    assert.equal((await get(evaluation + '/experiments?limit=101')).status, 400);
    assert.equal(items[0].id, experiment.id);
    assert.equal((await post(experimentPath + '/runs', undefined, 'start-benchmark')).status, 202);
    const overview = await read<{ job: { state: string } }>(await get(experimentPath + '/report'), 200);
    assert.equal(overview.job.state, 'queued');
    now += 210;
    const report = await read<BenchmarkReport>(
      await get(evaluation + '/benchmark/experiments/' + experiment.id + '?pageSize=1&status=evaluated'), 200,
    );
    assert.equal(report.outcomes.fail, 1);
    assert.equal(report.progress.coverageRate, 100);
    assert.equal(report.metrics.primary?.value, 50);
    assert.equal(report.pagination.total, 2);
    assert.equal(report.cases.length, 1);
    const [row] = report.cases;
    const diagnosticPath = '/projects/' + project + '/diagnosis/experiments/' + experiment.id + '/cases/' + row.caseId + '/diagnoses';
    const history = await read<{ candidates: { id: string; score: number }[]; runs: { id: string }[] }>(await get(diagnosticPath), 200);
    assert.deepEqual(history.runs, []);
    assert.equal(history.candidates[0].id, row.evaluation?.evaluationId);
    assert.equal(history.candidates[0].score, row.score);
    const resultIds = [history.candidates[0].id];
    const preview = await read<{ inputHash: string; snapshot: { input: string; actualOutput: string; traceId?: string;
      artifacts: { id: string; name: string; digest: string }[] } }>(await post(diagnosticPath, { resultIds, preview: true }), 200);
    assert.equal(preview.snapshot.input, fixture.cases[0].input);
    assert.match(preview.snapshot.actualOutput, /Benchmark Mock/);
    assert.equal(preview.snapshot.traceId, undefined);
    assert.deepEqual(preview.snapshot.artifacts.map(({ id }) => id),
      [row.submissions[0].artifactId, row.evidenceArtifacts[0].artifactId]);
    const firstDiagnosis = await read<{ id: string }>(await post(diagnosticPath,
      { resultIds, expectedInputHash: preview.inputHash }, 'benchmark-case-diagnosis'), 202);
    const repeated = await read<{ id: string }>(await post(diagnosticPath,
      { resultIds, expectedInputHash: preview.inputHash }, 'benchmark-case-diagnosis'), 202);
    assert.equal(repeated.id, firstDiagnosis.id);
    assert.deepEqual((await read<typeof history>(await get(diagnosticPath), 200)).runs.map(item => item.id), [firstDiagnosis.id]);
    const wrongCase = diagnosticPath.replace(row.caseId, caseIds[1]);
    assert.equal((await post(wrongCase, { resultIds, preview: true })).status, 404);
    assert.equal((await fetch(prefix + diagnosticPath)).status, 401);
    const asset = evaluation + '/benchmark/artifacts/' + row.submissions[0].artifactId + '/content';
    const unauthenticated = await fetch(prefix + asset);
    assert.equal(unauthenticated.status, 401);
    const download = await get(asset);
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('etag'), '"' + row.submissions[0].sha256 + '"');
    assert.match(await download.text(), /Benchmark Mock/);
    const evidence = await get(evaluation + '/benchmark/evaluations/' + row.evaluation?.evaluationId
      + '/artifacts/' + row.evidenceArtifacts[0].artifactId + '/content');
    assert.equal(evidence.status, 200);
    assert.match(await evidence.text(), /Benchmark Mock/);

    const prepReuse = await read<BenchmarkEnvironment>(await post(prepPath, { requestId: 'request-reuse', sourceExperimentId: experiment.id }), 202);
    now += 110;
    const copied = await read<{ id: string; runId: string }>(await post(experimentPath + '/copies', { environment: {
      taskId: prepReuse.taskId, contextDigest: prepReuse.contextDigest,
    } }, 'copy-benchmark'), 202);
    assert.notEqual(copied.id, experiment.id);
    const cancelled = await fetch(prefix + evaluation + '/experiments/' + copied.id + '/cancellation', { method: 'PUT', headers });
    assert.equal((await read<{ experiment: BenchmarkExperiment }>(cancelled, 200)).experiment.state, 'cancelled');

    const input = { version: 1, includeRouting: true, includeOutcome: true, routingCount: 2 };
    const generation = evaluation + '/skills/example/benchmark-generate';
    assert.deepEqual((await read<{ inventory: object }>(await post(generation, input), 200)).inventory, { routingCount: 2, outcomeCount: 1 });
    const again = await read<{ created: { routing: unknown[]; outcome: unknown[] } }>(await post(generation, input), 200);
    assert.deepEqual(again.created, { routing: [], outcome: [] });
    assert.equal((await post(evaluation + '/experiments', { name: 'Regular', plan: {
      mode: 'execute_then_score', dataset: { id: regularDataset.id, revision: '1', digest: regularDataset.digest },
      executionTarget: 'opencode', evaluators: [{ key: 'exact-match', version: '1' }],
    } }, 'regular-create')).status, 201);
    assert.equal(regularCreations, 1);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
