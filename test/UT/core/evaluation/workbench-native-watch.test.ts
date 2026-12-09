import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { ObservationTraceDetail } from '../../../../packages/core/observation/interfaces/trace-service';
import { createBuiltinEvaluatorRegistry } from '../../../../extensions/evaluation/evaluators';
import { createNativeWorkbench, matchWorkbenchTrace } from '../../../../packages/core/evaluation/application/workbench-native';
import type { NativeWorkbenchExperiment } from '../../../../packages/core/evaluation/interfaces/internal/workbench-native-records';
const asset = { name: 'order-skill', version: 2 };
const reference = { id: 'order', input: 'Where is order 9?', expectedOutput: 'Shipped' };
const traceId = 'a'.repeat(32);
const revision = 'b'.repeat(64);
function detail(version: number, role = 'assistant') {
  return {
    traceId, revision, status: 'success', startedAt: '2026-11-29T12:00:00.000Z', rootSpanId: '1'.repeat(16),
    spans: [
      { spanId: '1'.repeat(16), attributes: { input: 'Where is order 9?', 'skill.name': asset.name, 'skill.version': version } },
      { spanId: '2'.repeat(16), parentSpanId: '1'.repeat(16), attributes: { role, content: 'Shipped' } },
    ],
  } as unknown as ObservationTraceDetail;
}
test('Watch Mode matches exact Skill version and a unique pinned case with a real output span', () => {
  assert.deepEqual(matchWorkbenchTrace(detail(2), asset, [reference]), {
    caseId: 'order', traceId, revision, spanId: '2'.repeat(16),
  });
  assert.equal(matchWorkbenchTrace(detail(1), asset, [reference]), undefined);
  assert.equal(matchWorkbenchTrace(detail(2, 'user'), asset, [reference]), undefined);
  assert.equal(matchWorkbenchTrace(detail(2), asset, [reference, { ...reference, id: 'duplicate' }]), undefined);
  assert.equal(matchWorkbenchTrace({ ...detail(2), status: 'running' }, asset, [reference]), undefined);
});

test('Workbench A/B scores only the selected case using both pinned Skill versions', async () => {
  const context = { projectId: 'project', workspaceId: 'project', principalId: 'owner', requestId: 'test' };
  const dataset = { id: 'orders', revision: '1', digest: 'sha256:' + revision };
  const prompts: string[] = [];
  let saved: NativeWorkbenchExperiment;
  const app = createNativeWorkbench({
    records: {
      async operation() { return; },
      async createExperiment(_context, row) { saved = row; return row; },
      async getExperiment() { return saved; },
      async changeExperiment(_context, _id, _op, fn) { const changed = fn(saved); saved = changed.experiment; return changed.result; },
      async claim(_context, token) { return saved.cases.some(row => row.state === 'pending') ? { token, experiment: saved, ownerId: context.principalId } : undefined; },
      async finish(_context, _claim, update) { saved = update(saved); },
    },
    catalog: {
      async getVersion(_context, _name, version) { return { fileContents: { 'SKILL.md': 'Pinned version ' + version } }; },
    },
    datasets: {
      async get() { return { ...dataset, datasetKind: 'ideal_output', cases: [reference, { ...reference, id: 'unselected' }] }; },
    },
    evaluators: createBuiltinEvaluatorRegistry(),
    observation: {},
    runtime: {
      key: 'agent', version: '1', maximumTimeoutMs: 300_000,
      async run(_context, input) {
        prompts.push(input.prompt);
        assert.equal(input.timeoutMs, 300_000);
        return { text: input.prompt.includes('Pinned version 2') ? 'Shipped' : 'Waiting', artifacts: [] };
      },
    },
  } as Parameters<typeof createNativeWorkbench>[0]);
  const draft = {
    preset: 'skill-ab' as const, traceSource: 'generate' as const, dataset, caseIds: [reference.id], compareVersion: 3, executionTarget: 'agent',
    evaluators: [{ key: 'preset-text-exact-match', version: '1.0.0' }],
  };
  await assert.rejects(app.service.createExperiment(context, asset, { ...draft, agentTimeoutSeconds: 301 }, 'comparison-oversized'),
    /timeout exceeds the execution target limit/);
  const created = await app.service.createExperiment(context, asset, { ...draft, agentTimeoutSeconds: 300, executionConcurrency: 1 }, 'comparison');
  assert.equal(created.experiment.caseCount, 1);
  assert.deepEqual(created.selectedCaseIds, [reference.id]);
  await app.service.startExperiment(context, created.experiment.id, 'start-comparison');
  for (let index = 0; index < 2; index++) assert.equal(await app.workOnce(context), true);
  assert.match(prompts[0], /Pinned version 2/u);
  assert.match(prompts[1], /Pinned version 3/u);
  const report = await app.service.reportExperiment(context, created.experiment.id);
  assert.equal(report.experiment.state, 'completed');
  assert.deepEqual(report.results.map(row => row.status === 'scored' ? row.score : null), [100, 0]);
  const cases = await app.service.experimentCases(context, created.experiment.id);
  assert.deepEqual(cases.cases.map(row => [row.comparisonSide, row.actualOutput]), [['a', 'Shipped'], ['b', 'Waiting']]);
  assert.equal((await app.service.retryComparisonCase(context, created.experiment.id, cases.cases[1].id, 'rerun-b')).state, 'queued');
  assert.equal(await app.workOnce(context), true);
  assert.equal(prompts.length, 3);
  assert.match(prompts[2], /Pinned version 3/u);
});
