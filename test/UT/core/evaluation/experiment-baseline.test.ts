import { deepEqual, equal, notEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { experimentBaselineKey, experimentBaselinePoint } from '../../../../packages/core/evaluation/application/experiment-baseline';
import type { Experiment, ExperimentPlan, ScoreExperimentCase } from '../../../../packages/core/evaluation/interfaces/experiment-service';

const dataset = { id: 'orders', revision: '1', digest: 'digest' };
const evaluators = [{ key: 'exact', version: '1' }, { key: 'rouge', version: '1' }];
const first = { caseId: 'first', referenceOutput: 'delivered', traceId: 'trace-a', revision: '1', spanId: 'span-a' };
const second = { caseId: 'second', traceId: 'trace-b', revision: '1', spanId: 'span-b' };
const plan: ExperimentPlan = { mode: 'score_only', dataset, evaluators, evidence: [first, second] };

test('the baseline groups equivalent cases and evaluators across different Trace runs', () => {
  const rerun = { ...first, traceId: 'trace-c', revision: '2', spanId: 'span-c' };
  equal(experimentBaselineKey(plan), experimentBaselineKey({
    ...plan, evaluators: [...evaluators].reverse(), evidence: [second, rerun],
  }));
});

test('the baseline separates changes to answers, cases, context and evaluator versions', () => {
  const contextSource = { dataset: { id: 'tools', revision: '3', digest: 'other' }, caseId: 'catalog' };
  const imported = { ...first, contextSource } satisfies ScoreExperimentCase;
  const key = experimentBaselineKey(plan);
  notEqual(key, experimentBaselineKey({ ...plan, evidence: [{ ...first, referenceOutput: 'cancelled' }, second] }));
  notEqual(key, experimentBaselineKey({ ...plan, evidence: [first] }));
  notEqual(key, experimentBaselineKey({ ...plan, evidence: [imported, second] }));
  notEqual(key, experimentBaselineKey({ ...plan, evaluators: [{ key: 'exact', version: '2' }, evaluators[1]] }));
  notEqual(key, experimentBaselineKey({ ...plan, dataset: { ...dataset, digest: 'updated' } }));
  notEqual(key, experimentBaselineKey({ mode: 'execute_then_score', dataset, evaluators, executionTarget: 'first' }));
});

test('generated runs with different subsets are excluded while changes in execution target are comparable', () => {
  const generated: ExperimentPlan = { mode: 'execute_then_score', dataset, evaluators, executionTarget: 'first' };
  const key = experimentBaselineKey(generated, ['second', 'first']);
  equal(key, experimentBaselineKey({ ...generated, executionTarget: 'other' }, ['first', 'second']));
  notEqual(key, experimentBaselineKey(generated, ['first', 'third']));
});

test('the baseline uses adjusted averages and counts distinct scored cases', () => {
  const experiment: Experiment = { id: 'run', name: 'Run', createdAt: '2026-11-30T12:00:00.000Z', state: 'completed', plan };
  deepEqual(experimentBaselinePoint(experiment, 2, [
    { caseId: 'first', status: 'scored', score: 90, humanScore: 80 },
    { caseId: 'first', status: 'scored', score: 100 },
    { caseId: 'second', status: 'unscored' },
  ], 'run'), {
    experimentId: 'run', name: 'Run', createdAt: experiment.createdAt, value: 90, scoredCases: 1, totalCases: 2, isCurrent: true,
  });
  equal(experimentBaselinePoint({ ...experiment, state: 'running' }, 2, [
    { caseId: 'first', status: 'scored', score: 100 },
  ], 'run'), undefined);
});
