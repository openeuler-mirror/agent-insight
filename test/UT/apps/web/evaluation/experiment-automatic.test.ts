import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as experiment from '../../../../../apps/web/src/lib/modules/evaluation/experiment-automatic';
import { createTranslator } from '../../../../../apps/web/src/i18n/messages';

test('default experiment name uses the localized form-opening timestamp', () => {
  const openedAt = new Date(2026, 0, 2, 3, 4, 59);
  assert.equal(experiment.defaultExperimentName(createTranslator('zh'), openedAt), '智能体评测 2026-01-02 03:04');
  assert.equal(experiment.defaultExperimentName(createTranslator('en'), openedAt), 'Agent evaluation 2026-01-02 03:04');
});

test('watch scope follows the Agent filter independently of the initial selection', () => {
  assert.deepEqual(experiment.watchTraceSource(' ', {}), { allAgents: true });
  const opencode = { agentName: 'build', agentHarness: 'opencode' };
  assert.deepEqual(experiment.watchTraceSource(' build ', { agentHarness: 'opencode' }), opencode);
  const row = experiment.traceRowAgent({ agentName: 'build', framework: 'OpenCode' });
  assert.deepEqual(experiment.selectedTraceSource([row, opencode]), { mixed: false, agent: opencode });
  const mixed = [row, { ...opencode, agentHarness: 'pi' }];
  assert.deepEqual(experiment.selectedTraceSource(mixed), { mixed: true, agent: undefined });
  assert.deepEqual(experiment.selectedTraceSource(mixed.slice(0, 1)).agent, opencode);
  assert.equal(experiment.selectedTraceSource([row, experiment.traceRowAgent({ agentName: 'unknown' })]).agent, undefined);
  assert.equal(experiment.selectedTraceSource([]).agent, undefined);
  assert.deepEqual(experiment.traceRowAgent({ agentName: 'main_agent', framework: 'unknown', platform: 'Jiuwen' }),
    { agentName: 'jiuwenswarm', agentHarness: 'openjiuwen', traceAgentName: 'main_agent' });
});

test('comparison metrics count complete pairs and retain valid zero scores', () => {
  const report = experiment.comparisonScores([
    { id: 'p', input: 'same input', status: 'paired', caseA: 'a', caseB: 'b' },
    { id: 'q', input: 'different input', status: 'unpaired', caseA: 'x' },
    { id: 'r', input: 'incomparable input', status: 'incomparable', caseA: 'y', caseB: 'z' },
  ], [
    { caseId: 'a', evaluator: { key: 'judge', version: '1' }, status: 'scored', score: 0, minimum: 0, maximum: 100 },
    { caseId: 'b', evaluator: { key: 'judge', version: '1' }, status: 'scored', score: 60, minimum: 0, maximum: 100, humanScore: 75 },
    { caseId: 'x', evaluator: { key: 'judge', version: '1' }, status: 'scored', score: 100, minimum: 0, maximum: 100 },
  ]);
  assert.equal(report.paired, 1);
  assert.equal(report.unpaired, 1);
  assert.equal(report.incomparable, 1);
  assert.deepEqual(report.scores, { a: 0, b: 75 });
  assert.deepEqual(report.byCase.get('b'), 75);
});

test('comparison metrics combine percentage scores with explicitly scaled and reviewed results', () => {
  const report = experiment.comparisonScores([
    { id: 'pair', input: 'question', status: 'paired', caseA: 'a', caseB: 'b' },
  ], [
    { caseId: 'a', evaluator: { key: 'trajectory', version: '1' }, status: 'scored', score: 0.72, minimum: 0, maximum: 1 },
    { caseId: 'a', evaluator: { key: 'result', version: '1' }, status: 'scored', score: 6, minimum: 2, maximum: 10, humanScore: 80 },
    { caseId: 'a', evaluator: { key: 'missing', version: '1' }, status: 'unscored', reason: 'no output' },
    { caseId: 'b', evaluator: { key: 'result', version: '1' }, status: 'scored', score: 6, minimum: 2, maximum: 10 },
    { caseId: 'b', evaluator: { key: 'another', version: '1' }, status: 'scored', score: 0.99, minimum: 0, maximum: 1, humanScore: 0 },
  ]);
  assert.equal(report.byCase.get('a'), 76);
  assert.equal(report.byCase.get('b'), 25);
  assert.deepEqual(report.scores, { a: 76, b: 25 });
});

test('comparison group means weight scored evaluator results while verdicts compare each pair', () => {
  const judge = { key: 'judge', version: '1' };
  const result = (caseId: string, score: number, evaluator = judge) =>
    ({ caseId, evaluator, score, minimum: 0, maximum: 100, status: 'scored' as const });
  const report = experiment.comparisonScores([
    { id: 'one', input: 'first', status: 'paired', caseA: 'a1', caseB: 'b1' },
    { id: 'two', input: 'second', status: 'paired', caseA: 'a2', caseB: 'b2' },
  ], [result('a1', 90), result('a1', 90, { key: 'other', version: '1' }), result('a2', 0), result('b1', 45)]);
  assert.deepEqual(report.scores, { a: 60, b: 45 });
  assert.deepEqual([...report.byCase], [['a1', 90], ['a2', 0], ['b1', 45]]);
  assert.deepEqual(experiment.skillComparisonScores([
    { caseA: 'a1', caseB: 'b1' },
    { caseA: 'a2', caseB: 'b2' },
    { caseA: 'a3', caseB: 'b3' },
  ], [
    result('a1', 90), result('a1', 90, { key: 'other', version: '1' }),
    result('a2', 0), result('b1', 45), result('a3', 100), result('b3', 0),
  ]), { caseCount: 3, executionCount: 6, comparableCaseCount: 2, scores: { a: 95, b: 22.5 } });

  assert.equal(experiment.comparisonPairVerdict(0, undefined), 'a');
  assert.equal(experiment.comparisonPairVerdict(0, 0), 'tie');
  assert.equal(experiment.comparisonPairVerdict(undefined, 0), 'b');
  assert.equal(experiment.comparisonPairVerdict(undefined, undefined), 'pending');
});

test('initial watch evidence retains the pinned input and manual answers without carrying the whole dataset', () => {
  const dataset = { id: 'd', revision: '2', digest: 'digest', name: 'do not include' };
  const selected = { caseId: 'a', traceId: 't', revision: '3', spanId: 's' };
  const initial = experiment.initialWatchEvidence(selected, dataset, 'expected');
  assert.deepEqual(initial, { ...selected, inputSource: {
    dataset: { id: 'd', revision: '2', digest: 'digest' }, caseId: 'a',
  }, referenceOutput: 'expected' });
  const overridden = { ...initial, referenceOutput: '', inputSource: { ...initial.inputSource!, caseId: 'other' } };
  assert.deepEqual(experiment.initialWatchEvidence(overridden, dataset, 'expected'), overridden);
});
