import assert from 'node:assert/strict';
import { test } from 'node:test';
import { casePageParams, experimentCasePage } from '../../../../../apps/web/src/lib/experiment-case-page';

test('experiment links retain a saved ten-case page and its return location', () => {
  const page = experimentCasePage({ casePageSize: '10', caseCursor: ['first', 'second'], focusCaseId: '售后单' });
  assert.deepEqual(page, { limit: 10, cursors: ['first', 'second'], focus: '售后单' });
  const query = casePageParams(page);
  assert.equal(query.get('caseLimit'), '10');
  assert.deepEqual(query.getAll('caseCursor'), ['first', 'second']);
  assert.equal(query.get('focusCaseId'), '售后单');
});

test('a native experiment case page limit takes precedence over the legacy page size', () => {
  assert.equal(experimentCasePage({ caseLimit: '50', casePageSize: '10' }).limit, 50);
  assert.equal(experimentCasePage({ caseLimit: '0', casePageSize: '10' }).limit, undefined);
  assert.equal(experimentCasePage({ casePageSize: ['10', '20'] }).limit, undefined);
});
