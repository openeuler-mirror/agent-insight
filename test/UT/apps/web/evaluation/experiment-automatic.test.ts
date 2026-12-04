import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as experiment from '../../../../../apps/web/src/lib/experiment-automatic';

test('automatic Trace plans require a specific Agent and distinct models for comparison', () => {
  assert.deepEqual(experiment.automaticTraceSource('watch', ' '), { error: 'selectAgent' });
  assert.deepEqual(experiment.automaticTraceSource('watch', ' OpenCode '), { watch: { agentName: 'OpenCode' } });
  assert.deepEqual(experiment.automaticTraceSource('comparison', 'OpenCode', 'model-a', ''), { error: 'selectModels' });
  assert.deepEqual(experiment.automaticTraceSource('comparison', 'OpenCode', 'model-a', ' model-a '), { error: 'distinctModels' });
  assert.deepEqual(experiment.automaticTraceSource('comparison', 'OpenCode', ' provider/a ', 'provider/b'), {
    comparison: { agentName: 'OpenCode', modelA: 'provider/a', modelB: 'provider/b' },
  });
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
