import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { scoringPoints } from '../../../../../apps/web/src/lib/evaluation-scoring-evidence';

test('scoring details retain explicit deductions without calculating missing ones', () => {
  const points = scoringPoints({ points: [
    { label: 'workflow', score: 6, maxScore: 10, deduction: 3, justification: 'Missing step', suggestion: 'Add check' },
    { label: 'reference', score: 7 },
    { label: '' },
  ] });
  deepEqual(points, [
    { label: 'workflow', score: 6, maximum: 10, deduction: 3, justification: 'Missing step', suggestion: 'Add check' },
    { label: 'reference', score: 7 },
  ]);
});

test('Exact Match alternatives show match evidence without creating per-alternative scores', () => {
  const points = scoringPoints({ metric: 'Exact Match', normalizedOutput: 'done', candidates: [
    { raw: 'closed', normalized: 'closed', matched: false },
    { raw: 'done', normalized: 'done', matched: true },
  ] });
  equal(points.length, 2);
  equal(points[0].status, 'missing');
  equal(points[0].score, undefined);
  equal(points[1].status, 'covered');
  equal(scoringPoints({ score: 12 }).length, 0);
});

test('ROUGE percentages and Entity F1 numerics use the scales emitted by their graders', () => {
  const rouge = scoringPoints({ metric: 'ROUGE', rougeL: { f1: 0.85714, lcsLength: 8 } });
  deepEqual(rouge.map(({ label, score, maximum }) => [label, score, maximum]), [['ROUGE-L', 85.7, 100]]);
  const entities = scoringPoints({ metric: 'Entity F1', precision: 85, recall: 50, f1: 62.96,
    falsePositives: ['extra'], falseNegatives: ['missing'] });
  deepEqual(entities.map(({ labelKey, score, evidence }) => [labelKey, score, evidence]), [
    ['precision', 85, ['extra']], ['recall', 50, ['missing']], ['f1', 62.96, undefined],
  ]);
});
