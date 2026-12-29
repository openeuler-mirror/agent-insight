import assert from 'node:assert/strict';
import { test } from 'node:test';
import { casePageParams, experimentBackLink, experimentCaseHref, experimentCasePage } from '../../../../../apps/web/src/lib/modules/evaluation/experiment-case-page';

test('benchmark links open the internal case ID and preserve filters, page and focus on return', () => {
  const id = 'benchmark-native-delivery';
  const caseId = 'wrong/2';
  const page = experimentCasePage({ casePage: '2', casePageSize: '20', caseStatus: 'evaluated', caseVerdict: 'fail' });
  const query = casePageParams(page).toString();
  assert.equal(query, 'casePage=2&casePageSize=20&caseStatus=evaluated&caseVerdict=fail');
  const path = '/experiments/benchmark-native-delivery/cases/wrong%2F2';
  assert.equal(experimentCaseHref(id, caseId), path);
  assert.equal(experimentCaseHref(id, caseId, query), path + '?' + query);
  const returnPage = experimentCasePage(Object.fromEntries(new URLSearchParams(query)));
  assert.equal(experimentBackLink({ id, caseId, returnPage }).href, '/experiments/' + id + '?focusCaseId=wrong%2F2&' + query);
  assert.equal(casePageParams(experimentCasePage({ caseStatus: 'invalid', caseVerdict: ['fail', 'pass'] })).toString(), '');
});

test('experiment back navigation labels the destination and returns to the case on its original page', () => {
  assert.deepEqual(experimentBackLink(), { href: '/experiments', labelKey: 'evaluation.experimentNavigation.backToList' });
  const link = experimentBackLink({ id: 'run/1', caseId: 'A 100', returnPage: { page: 2, limit: 10, focus: 'A99', cursors: [] } });
  assert.equal(link.labelKey, 'evaluation.experimentNavigation.backToDetails');
  assert.equal(link.href, '/experiments/run%2F1?focusCaseId=A+100&casePage=2&casePageSize=10');
  assert.equal(experimentBackLink({ id: 'run1', caseId: 'A100' }).href, '/experiments/run1?focusCaseId=A100');
});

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
