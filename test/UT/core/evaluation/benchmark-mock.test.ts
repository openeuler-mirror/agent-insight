import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import { createBenchmarkMock } from '../../../../packages/core/evaluation/adapters/benchmark-mock';

const code = (value: string) => (error: unknown) => error instanceof ApplicationError && error.definition.code === value;

const actor = { projectId: 'project-a', workspaceId: 'project-a', principalId: 'user-a', requestId: 'test-request' };

test('Benchmark Mock enforces preparation, idempotency and artifact scope', async () => {
  let now = Date.UTC(2026, 1, 1);
  const benchmark = createBenchmarkMock({ now: () => now, preparingMs: 150, runningMs: 300 });
  const dataset = await benchmark.dataset(actor);
  const targets = await benchmark.targets(actor, dataset.id, dataset.revision);
  const [target] = targets.items;
  const selection = { caseIds: dataset.cases.map(item => item.id), clientId: target.clientId, agent: target.agents[0],
    model: target.models[0], platform: target.platform, concurrency: 1, timeoutSeconds: 300 };
  const preparation = await benchmark.prepare(actor, { requestId: 'example-request', datasetId: dataset.id,
    datasetRevision: dataset.revision, datasetDigest: dataset.digest, mode: 'generate', ...selection });
  assert.ok('taskId' in preparation);
  const draft = { name: 'Benchmark batch', plan: { mode: 'benchmark' as const, dataset: { id: dataset.id, revision: dataset.revision, digest: dataset.digest },
    adapterKey: dataset.benchmark.adapterKey, evaluatorKey: dataset.benchmark.evaluatorKey, ...selection,
    environment: { taskId: preparation.taskId, contextDigest: preparation.contextDigest } } };
  await assert.rejects(() => benchmark.create(actor, draft, 'create-once'), code('BENCHMARK_ENVIRONMENT_NOT_READY'));
  now += 200;
  const experiment = await benchmark.create(actor, draft, 'create-once');
  assert.equal((await benchmark.create(actor, draft, 'create-once')).id, experiment.id);
  await assert.rejects(() => benchmark.create(actor, { ...draft, name: 'changed' }, 'create-once'),
    code('BENCHMARK_IDEMPOTENCY_CONFLICT'));
  await benchmark.start(actor, experiment.id, 'start-once');
  now += 400;
  const report = await benchmark.report(actor, experiment.id, { verdict: 'pass' });
  const [example] = report.cases;
  const proof = example.evidenceArtifacts[0];
  assert.equal((await benchmark.artifact(actor, proof.artifactId, example.evaluation?.evaluationId)).artifact.artifactId, proof.artifactId);
  await assert.rejects(() => benchmark.artifact(actor, proof.artifactId), code('BENCHMARK_NOT_FOUND'));
  await assert.rejects(() => benchmark.report({ ...actor, principalId: 'user-b' }, experiment.id, {}), code('BENCHMARK_NOT_FOUND'));
});
