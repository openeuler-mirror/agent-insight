import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ExperimentPlan, ExperimentResult } from '../../../../../apps/web/src/lib/api/modules/evaluation/evaluation';
import { evaluatorScoreSummary } from '../../../../../apps/web/src/lib/modules/evaluation/experiment-score';
import { readExperimentCase, readExperimentDatasetVersion } from '../../../../../apps/web/src/lib/api/modules/evaluation/evaluation-details';

test('the experiment picker loads the selected published revision with its own cases and digest', async () => {
  const calls: string[] = [];
  const transport: typeof fetch = async url => {
    calls.push(String(url));
    const revision = new URL(String(url), 'http://example.test').searchParams.get('revision');
    return Response.json({ id: 'orders', itemsView: true, revisions: ['5', '2'], revision,
      digest: 'digest-' + revision, cases: [{ id: 'order-' + revision, values: {} }] });
  };
  const latest = await readExperimentDatasetVersion('p', 'orders', '5', undefined, transport);
  assert.deepEqual(latest.revisions, ['5', '2']);
  const previous = await readExperimentDatasetVersion('p', 'orders', '2', undefined, transport);
  assert.equal(previous.digest, 'digest-2');
  assert.equal(previous.cases[0].id, 'order-2');
  assert.deepEqual(calls, [
    '/v1/projects/p/evaluation/datasets/orders?view=items&revision=5',
    '/v1/projects/p/evaluation/datasets/orders?view=items&revision=2',
  ]);
  await assert.rejects(readExperimentDatasetVersion('p', 'orders', '2', undefined,
    async () => Response.json(latest)), /WEB_CASE_DATASET_MISMATCH/);
});

test('the experiment picker fetches full trajectories from the same revision and rejects a mismatched digest', async () => {
  const asset = { id: 'orders', revision: '2', digest: 'd2' };
  const preview = { ...asset, revisions: ['5', '2'], itemsView: true, cases: [{ id: 'a', values: { trace: '…' } }] };
  const complete = { ...asset, cases: [{ id: 'a', values: { trace: 'complete' } }] };
  const transport: typeof fetch = async url => Response.json(String(url).endsWith('orders?revision=2') ? complete : preview);
  const dataset = await readExperimentDatasetVersion('p', 'orders', undefined, undefined, transport);
  assert.deepEqual(dataset.revisions, preview.revisions);
  assert.deepEqual(dataset.cases, complete.cases);
  complete.digest = 'wrong';
  await assert.rejects(readExperimentDatasetVersion('p', 'orders', undefined, undefined, transport), /WEB_CASE_DATASET_MISMATCH/);
});

test('the case reader uses the recorded dataset version and keeps only the requested case results', async () => {
  const calls: string[] = [];
  const dataset = { id: 'dataset', revision: '2', digest: 'sha256:1' };
  const other = { caseId: 'b' };
  const result = { caseId: 'a', traceId: 'archive' };
  const evidence = { caseId: 'a', traceId: 'pinned', revision: 'original', spanId: 'span-a' };
  const report = {
    experiment: { name: 'Experiment', state: 'completed', plan: { dataset, mode: 'score_only', evidence: [evidence] } },
    results: [other, result],
  };
  const testCase = { id: 'a', input: 'question', expectedOutput: 'answer' };
  const transport: typeof fetch = async url => {
    calls.push(String(url));
    return Response.json(calls.length === 1 ? report : { ...dataset, cases: [{ id: 'b' }, testCase] });
  };

  const detail = await readExperimentCase('project', 'experiment', 'a', undefined, transport);
  assert.equal(detail.item.input, 'question');
  assert.deepEqual(detail.results, [result]);
  assert.deepEqual(detail.selectedTrace, evidence);
  assert.deepEqual(calls, [
    '/v1/projects/project/evaluation/experiments/experiment/report',
    '/v1/projects/project/evaluation/datasets/dataset?revision=2',
  ]);
});

test('the case reader rejects a dataset different from the one used for evaluation', async () => {
  const dataset = { id: 'dataset', revision: '2', digest: 'sha256:original' };
  const transport: typeof fetch = async url => Response.json(String(url).endsWith('/report')
    ? { experiment: { plan: { dataset } }, results: [] }
    : { ...dataset, digest: 'sha256:different', cases: [] });

  await assert.rejects(() => readExperimentCase('project', 'experiment', 'a', undefined, transport),
    /WEB_CASE_DATASET_MISMATCH/);
});

test('the case reader rejects an unselected case in a score-only experiment', async () => {
  const dataset = { id: 'dataset', revision: '2', digest: 'sha256:original' };
  const transport: typeof fetch = async url => Response.json(String(url).endsWith('/report')
    ? { experiment: { plan: { dataset, mode: 'score_only', evidence: [] } }, results: [] }
    : { ...dataset, cases: [{ id: 'unselected' }] });

  await assert.rejects(() => readExperimentCase('project', 'experiment', 'unselected', undefined, transport),
    /WEB_EXPERIMENT_CASE_NOT_FOUND/);
});

test('the case reader opens a saved failure before Trace evidence is available', async () => {
  const dataset = { id: 'dataset', revision: '1', digest: 'sha256:failed' };
  const testCase = { id: 'failure', input: 'missing archive', expectedOutput: '' };
  const transport: typeof fetch = async url => Response.json(String(url).endsWith('/report')
    ? { experiment: { plan: { dataset, mode: 'score_only', evidence: [] } }, results: [] }
    : { ...dataset, cases: [testCase] });

  const row = { ...testCase, state: 'failed' as const };
  const detail = await readExperimentCase('project', 'experiment', testCase.id, undefined, transport, Promise.resolve(row));
  assert.equal(detail.item.input, testCase.input);
  assert.equal(detail.selectedTrace, undefined);
  await assert.rejects(() => readExperimentCase('project', 'experiment', testCase.id, undefined,
    transport, Promise.resolve({ ...row, state: 'completed' })), /WEB_EXPERIMENT_CASE_NOT_FOUND/);
});

test('the case reader uses pinned Trace evidence when the experiment has no dataset', async () => {
  const evidence = { caseId: 'a', traceId: 'pinned', revision: 'original', spanId: 'span-a', referenceOutput: 'answer' };
  const result = { caseId: 'a', traceId: 'pinned' };
  const transport: typeof fetch = async url => {
    assert.match(String(url), /\/report$/);
    return Response.json({
      experiment: { plan: { mode: 'score_only', evidence: [evidence] } },
      results: [{ caseId: 'b' }, result],
    });
  };

  const detail = await readExperimentCase('project', 'experiment', 'a', undefined, transport);
  assert.equal(detail.item.expectedOutput, 'answer');
  assert.deepEqual(detail.selectedTrace, evidence);
  assert.deepEqual(detail.results, [result]);
  await assert.rejects(() => readExperimentCase('project', 'experiment', 'b', undefined, transport), /WEB_EXPERIMENT_CASE_NOT_FOUND/);
});

test('a paired case uses the server-generated pair even when the comparison has a dataset', async () => {
  const evidence = { caseId: 'pair:a', traceId: 'trace-a', revision: 'r1', spanId: 'span-a',
    comparisonCaseId: 'pair', comparisonSide: 'a' };
  const plan = { mode: 'score_only', evidence: [evidence], dataset: { id: 'dataset', revision: '1', digest: 'sha256:1' },
    comparison: { agentName: 'build', modelA: 'A', modelB: 'B' },
    comparisonPairs: [{ id: 'pair', input: 'Question', status: 'paired', caseA: 'pair:a', caseB: 'pair:b' }] };
  const transport: typeof fetch = async url => {
    assert.match(String(url), /\/report$/);
    return Response.json({ experiment: { plan }, results: [{ caseId: 'pair:a', score: 100 }] });
  };
  const detail = await readExperimentCase('project', 'experiment', 'pair:a', undefined, transport);
  assert.equal(detail.item.input, 'Question');
  assert.equal(detail.selectedTrace?.comparisonSide, 'a');
  assert.equal(detail.results.length, 1);
});

test('experiment detail keeps unscored columns, separates versions and averages only final scores including zero', () => {
  const v1 = { key: 'match', version: '1' };
  const v2 = { key: 'match', version: '2' };
  const missing = { key: 'latency', version: '1' };
  const plan: ExperimentPlan = { mode: 'score_only', evidence: [], evaluators: [v2, missing, v1] };
  const result = { caseId: 'a', status: 'scored', score: 3, minimum: 1, maximum: 5, evaluator: v1 } as const;
  const rows: (ExperimentResult & { provisional?: true })[] = [
    result, { ...result, caseId: 'b', humanScore: 0 }, { ...result, caseId: 'c', provisional: true },
    { ...result, caseId: 'b', evaluator: v2, humanScore: 80 },
    { caseId: 'a', evaluator: v2, status: 'unscored', reason: 'timeout' },
    { ...result, evaluator: { key: 'custom-test', version: '1' }, evidence: { evaluatorName: 'Order accuracy' } },
  ];
  const { columns, byCase } = evaluatorScoreSummary(plan, rows);
  assert.deepEqual(columns.map(c => [c.key, c.version, c.average, c.count]), [
    ['match', '2', 80, 1], ['latency', '1', undefined, 0], ['match', '1', 25, 2], ['custom-test', '1', 50, 1],
  ]);
  assert.equal(columns[3].name, 'Order accuracy');
  assert.equal(byCase.has('c'), false);
  assert.deepEqual(byCase.get('a'), [rows[0], rows[4], rows[5]]);
  assert.deepEqual(byCase.get('b'), [rows[1], rows[3]]);
  assert.deepEqual(evaluatorScoreSummary(plan, []).columns.map(c => c.count), [0, 0, 0]);
});

test('benchmark detail keeps the official column first and extra metrics separate even when only extras scored', () => {
  const extra = { key: 'custom', version: '1' };
  const plan: ExperimentPlan = {
    mode: 'benchmark', dataset: { id: 'd', revision: '1', digest: 'sha256:1' }, adapterKey: 'native',
    evaluatorKey: 'artifact-match', additionalEvaluators: [extra], caseIds: ['one'], clientId: 'device',
    agent: 'build', platform: 'opencode', model: 'model', concurrency: 1,
  };
  const { columns } = evaluatorScoreSummary(plan, [
    { caseId: 'one', status: 'scored', score: 1, minimum: 0, maximum: 1, evaluator: extra },
  ]);
  assert.deepEqual(columns.map(c => [c.key, c.average, c.count]), [['artifact-match', undefined, 0], ['custom', 100, 1]]);
});
