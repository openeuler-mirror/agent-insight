import assert from 'node:assert/strict';
import { test } from 'node:test';
import { benchmarkArtifactPreview } from '../../../../../apps/web/src/lib/client/benchmark-artifact-preview';
import { benchmarkPreparationReference, buildBenchmarkPlan, createBenchmarkClient, sameBenchmarkPreparation } from '../../../../../apps/web/src/lib/api/benchmark';

const dataset = { id: 'set', revision: '3', digest: 'sha256:fixed' };
const selection = { caseIds: ['case-2', 'case-1'], clientId: 'host', platform: 'platform', agent: 'agent',
  model: 'model', timeoutSeconds: 600, concurrency: 1, executionProfileDigest: 'sha256:profile' };

test('preserves selected cases, canonical dataset identity, and execution settings', () => {
  const plan = buildBenchmarkPlan(dataset, 'sample-benchmark', 'official-evaluator', selection, {
    taskId: 'prepared', contextDigest: 'sha256:context',
  });
  assert.deepEqual(plan, {
    mode: 'benchmark', dataset, adapterKey: 'sample-benchmark', evaluatorKey: 'official-evaluator', ...selection,
    environment: { taskId: 'prepared', contextDigest: 'sha256:context' },
  });
  assert.throws(() => buildBenchmarkPlan(dataset, 'sample-benchmark', 'official-evaluator', { ...selection, caseIds: ['case-1', 'case-1'] }), /WEB_BENCHMARK_CASES/);
  assert.equal(sameBenchmarkPreparation(selection, { ...selection, timeoutSeconds: 700 }), false);
});

test('advances with preparation proof only for the exact ready Benchmark configuration', () => {
  const reference = { taskId: 'prepared', contextDigest: 'sha256:context' };
  const preparation = { selection, task: { ...reference, state: 'ready' as const, message: '', issues: [] } };
  assert.deepEqual(benchmarkPreparationReference(preparation, selection), reference);
  assert.equal(benchmarkPreparationReference({ ...preparation, task: { ...preparation.task, state: 'preparing' } }, selection), undefined);
  assert.equal(benchmarkPreparationReference(preparation, { ...selection, caseIds: ['case-2'] }), undefined);
  assert.equal(benchmarkPreparationReference(preparation, { ...selection, model: 'different-model' }), undefined);
});

test('uses the project, dataset revision, status filter and scoped artifact references', async () => {
  const calls: Array<{ url: string; method?: string; body?: BodyInit | null }> = [];
  const client = createBenchmarkClient(async (url, init) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body });
    return new Response(String(url).endsWith('/content') ? 'result' : '{}', {
      headers: { 'Content-Type': String(url).endsWith('/content') ? 'text/plain' : 'application/json' },
    });
  });
  await client.targets('team one', dataset);
  await client.prepare('team one', dataset, selection, 'request-key');
  await client.report('team one', 'experiment#1', { page: 2, pageSize: 20, verdict: 'pass' });
  assert.equal(await (await client.artifact('team one', 'artifact/1', 'eval/1')).text(), 'result');
  assert.equal(calls[0].url, '/v1/platform/execution-targets?projectId=team+one&datasetId=set&revision=3');
  assert.equal(calls[1].url, '/v1/projects/team%20one/evaluation/experiments/environment-preparations');
  assert.deepEqual(JSON.parse(String(calls[1].body)), {
    requestId: 'request-key', datasetId: 'set', datasetRevision: '3', datasetDigest: 'sha256:fixed',
    clientId: 'host', agent: 'agent', platform: 'platform', model: 'model',
    caseIds: ['case-2', 'case-1'], mode: 'generate', timeoutSeconds: 600, concurrency: 1,
  });
  assert.equal(calls[2].url, '/v1/projects/team%20one/evaluation/benchmark/experiments/experiment%231?page=2&pageSize=20&verdict=pass');
  assert.equal(calls[3].url, '/v1/projects/team%20one/evaluation/benchmark/evaluations/eval%2F1/artifacts/artifact%2F1/content');
});

test('offers HTML inline previews only within the existing artifact size limit', () => {
  assert.equal(benchmarkArtifactPreview('text/HTML; charset=utf-8', 128 * 1024), 'html');
  assert.equal(benchmarkArtifactPreview('text/html', 128 * 1024 + 1), undefined);
  assert.equal(benchmarkArtifactPreview('text/plain', 10), 'text');
  assert.equal(benchmarkArtifactPreview('text/html-unknown', 10), undefined);
  assert.equal(benchmarkArtifactPreview('application/pdf', 10), undefined);
});
