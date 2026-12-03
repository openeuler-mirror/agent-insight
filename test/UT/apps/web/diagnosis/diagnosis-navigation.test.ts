import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  diagnosisFormHref, diagnosisReportHref, faultHref, readFaultFilters, readFaultSelector, safeDiagnosisReturnTo,
} from '../../../../../apps/web/src/lib/diagnosis-navigation';

const origin = 'https://example.test';
const trace = '0123456789abcdef0123456789abcdef';
const filters = new URLSearchParams({ ownership: 'system', agent: '客服 / A', skill: 'check-order', platform: 'opencode',
  anomaly: 'all', range: '3h', page: '3', pageSize: '50' });

test('fault detail and list links round-trip filter and page state with the original execution selected', () => {
  const state = readFaultFilters(filters);
  const href = faultHref(state, { executionId: trace + ':selected' });
  const url = new URL(href, origin);
  assert.equal(url.pathname, '/fault');
  assert.deepEqual(readFaultFilters(url.searchParams), state);
  assert.deepEqual(readFaultSelector(url.searchParams), { executionId: trace + ':selected' });
  const back = new URL(faultHref(state), origin);
  assert.equal(readFaultSelector(back.searchParams), undefined);
  assert.equal(back.searchParams.get('agent'), '客服 / A');
  assert.equal(back.searchParams.get('page'), '3');
  assert.equal(back.searchParams.get('pageSize'), '50');
});

test('new diagnosis and report carry a constrained return destination', () => {
  const detail = faultHref(readFaultFilters(filters), { taskId: 'session & ID' });
  const form = new URL(diagnosisFormHref(trace, detail), origin);
  assert.equal(form.pathname, '/diagnosis-runs/new');
  assert.equal(form.searchParams.get('traceId'), trace);
  assert.equal(form.searchParams.get('returnTo'), detail);
  assert.equal(new URL(diagnosisReportHref('run-id', detail), origin).searchParams.get('returnTo'), detail);
  for (const unsafe of ['//example.com', '/\\example.com', '/%2fexample.com', '/v1/auth/idaas-oauth/callback', '/fault?runId=other']) {
    assert.equal(safeDiagnosisReturnTo(unsafe, '/trace/' + trace), '/trace/' + trace);
  }
  assert.equal(safeDiagnosisReturnTo('/trace/' + trace + '?spanId=tool', '/fault'), '/trace/' + trace + '?spanId=tool');
});

test('malformed query values fall back to the original defaults and do not override execution links', () => {
  const invalid = new URLSearchParams({ ownership: 'bogus', range: '365d', page: '0', pageSize: '999' });
  assert.deepEqual(readFaultFilters(invalid), readFaultFilters(new URLSearchParams()));
  assert.equal(faultHref(readFaultFilters(invalid)), '/fault');
  assert.deepEqual(readFaultSelector(new URLSearchParams({ taskId: 'task', executionId: 'exec' })), { executionId: 'exec' });
});
