import assert from 'node:assert/strict';
import { test } from 'node:test';
import { casePageParams, experimentCasePage } from '../../../../../apps/web/src/lib/modules/evaluation/experiment-case-page';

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

test('experiment links round-trip a numbered master page without a cursor chain', () => {
  const page = experimentCasePage({ casePage: '3', casePageSize: '10', focusCaseId: 'order-22' });
  assert.equal(page.page, 3);
  assert.equal(page.limit, 10);
  assert.equal(casePageParams(page).toString(), 'focusCaseId=order-22&casePage=3&casePageSize=10');
  assert.equal(experimentCasePage({ casePage: '2.2' }).page, undefined);
  assert.equal(experimentCasePage({ casePage: '-2' }).page, undefined);
});
