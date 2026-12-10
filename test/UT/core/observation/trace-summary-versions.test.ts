import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { traceRevision } from '../../../../packages/core/observation/application/trace-revision';
import { groupedSummaryViews, summaryVersions } from '../../../../packages/core/observation/adapters/trace-summary-versions';

test('summary publication keeps owner-specific receipt revisions separate', () => {
  const receipts = [
    { trace_id: 'first', receipt_id: 'a1', principal_id: 'alice' },
    { trace_id: 'first', receipt_id: 'b1', principal_id: 'bob' },
    { trace_id: 'first', receipt_id: 'a2', principal_id: 'alice' },
    { trace_id: 'second', receipt_id: 'a3', principal_id: 'alice' },
  ];
  const views = groupedSummaryViews(receipts);
  assert.deepEqual(views.map(view => view.map(row => row.receipt_id)), [
    ['a1', 'b1', 'a2', 'a3'], ['a1', 'a2'], ['b1'],
  ]);
  const current = views.flatMap(view => summaryVersions(view, []));
  assert.equal(new Set(current.filter(row => row.trace_id === 'first').map(row => row.summary_revision)).size, 3);
  assert.notEqual(current[0].summary_revision, traceRevision(['a1', 'b1', 'a2'], []));
  const deletions = [{ trace_id: 'first', span_id: 'b' }, { trace_id: 'first', span_id: 'a' }];
  assert.deepEqual(summaryVersions(receipts, deletions), summaryVersions(receipts, deletions.toReversed()));
  assert.notEqual(summaryVersions(receipts, deletions)[0].summary_revision, current[0].summary_revision);
  assert.equal(summaryVersions(receipts, deletions)[1].summary_revision, current[1].summary_revision);
});
