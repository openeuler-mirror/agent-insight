import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readExperimentCase } from '../../../../../apps/web/src/lib/api/modules/evaluation/evaluation-details';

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
