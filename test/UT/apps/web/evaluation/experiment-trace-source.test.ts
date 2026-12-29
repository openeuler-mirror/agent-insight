import assert from 'node:assert/strict';
import { test } from 'node:test';
import { experimentTraceCandidates, experimentTracePageNumbers, experimentTracePeriod } from '../../../../../apps/web/src/lib/modules/evaluation/experiment-trace-source';

test('bulk selection deduplicates traces, preserves other pages, and respects the native evidence limit', () => {
  const selected = new Set(Array.from({ length: 98 }, (_, index) => 'selected-' + index));
  const rows = [{ traceId: 'selected-0' }, { traceId: 'new-1' }, { traceId: 'new-1' }, { traceId: 'new-2' }, { traceId: 'new-3' }];
  assert.deepEqual(experimentTraceCandidates(rows, selected).map(item => item.traceId), ['new-1', 'new-2']);
  assert.equal(selected.size, 98);
  const siblings = ['root', 'root:intent', 'root:recall', 'root:intent', 'root:answer']
    .map(executionId => ({ traceId: 'root', executionId }));
  assert.deepEqual(experimentTraceCandidates(siblings, new Set(['root', 'root:recall'])).map(item => item.executionId),
    ['root:intent', 'root:answer']);
});

test('numbered navigation keeps the current and boundary pages visible', () => {
  assert.deepEqual(experimentTracePageNumbers(1, 3), [1, 2, 3]);
  assert.deepEqual(experimentTracePageNumbers(8, 16), [1, 'ellipsis', 7, 8, 9, 'ellipsis', 16]);
});

test('the wizard’s seven-day window sends an absolute REST lower bound', () => {
  const now = Date.parse('2026-12-02T12:00:00Z');
  assert.deepEqual(experimentTracePeriod('7d', now), { period: '7d', timeFrom: '2026-11-25T12:00:00.000Z' });
  assert.deepEqual(experimentTracePeriod('1h', now), { period: '1h', timeFrom: '2026-12-02T11:00:00.000Z' });
});

import { captureExperimentTraces } from '../../../../../apps/web/src/lib/modules/evaluation/experiment-trace-source';

test('dataset capture keeps the pinned sub-agent revision and labeled reference, never the answer under test', () => {
  const result = captureExperimentTraces([
    { caseId: 'A', traceId: 't', spanId: 'output', executionSpanId: 'child', revision: 'r' },
    { caseId: 'B', traceId: 'root', spanId: 'output', revision: 's' },
    { caseId: 'C', traceId: 'ignored', spanId: 'output', revision: 's' },
  ], [
    { id: 'A', input: 'question', actualOutput: 'wrong', expectedOutput: 'correct' },
    { id: 'B', input: 'label later', actualOutput: 'unconfirmed' },
  ]);
  assert.deepEqual(result.sources, [{ traceId: 't', spanId: 'child', revision: 'r' }, { traceId: 'root', revision: 's' }]);
  assert.equal(result.labels.get('t:child')?.output, 'correct');
  assert.equal(result.labels.get('root')?.output, '');
});
