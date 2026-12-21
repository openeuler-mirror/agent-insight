import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyDatasetReferences, experimentTraceInput, experimentTraceOutput, hasEvaluationCatalog } from '../../../../../apps/web/src/lib/modules/evaluation/experiment-reference-import';
import type { TraceDetail } from '../../../../../apps/web/src/lib/api/modules/observation/observation';

const referenceDataset = { id: 'reference', revision: '2', digest: 'sha256:reference' };
const source = [
  { id: 'broad', input: 'invoice', expectedOutput: 'Generic answer', values: { available_tools: [{ name: 'lookup' }] } },
  { id: 'specific', input: 'late invoice', expectedOutput: 'Contact billing', values: {} },
];
const evidence = { traceId: 'trace', revision: 'revision', spanId: 'output' };

test('imports the most specific answer and catalog independently without overwriting case annotations or catalogs', () => {
  const result = applyDatasetReferences([
    { caseId: 'first', traceInput: 'Please check a late  invoice', evidence: { ...evidence, caseId: 'first' }, hasCatalog: false },
    { caseId: 'manual', traceInput: 'late invoice', evidence: { ...evidence, caseId: 'manual', referenceOutput: '' }, hasCatalog: true },
    { caseId: 'unknown', traceInput: 'a package', evidence: { ...evidence, caseId: 'unknown' }, hasCatalog: false },
  ], { ...referenceDataset, cases: source });
  assert.deepEqual([...result.updates.values()], [{ ...evidence, caseId: 'first', referenceOutput: 'Contact billing',
    contextSource: { dataset: referenceDataset, caseId: 'broad' }, inputSource: { dataset: referenceDataset, caseId: 'specific' } },
    { ...evidence, caseId: 'manual', referenceOutput: '', inputSource: { dataset: referenceDataset, caseId: 'specific' } }]);
  assert.deepEqual(result.counts, { inputs: 2, answers: 1, catalogs: 1, skipped: 1, unmatched: 1, invalidCatalogs: 0 });
});

test('an explicit empty tool catalog counts as provided while an invalid or missing catalog does not', () => {
  assert.equal(hasEvaluationCatalog({ available_tools: [] }), true);
  assert.equal(hasEvaluationCatalog({ available_tools: '[{"name":"read"}]' }), true);
  assert.equal(hasEvaluationCatalog({ available_tools: '[{"name":""}]' }), false);
  assert.equal(hasEvaluationCatalog({ available_tools: 'invalid json' }), false);
  assert.equal(hasEvaluationCatalog({}), false);
  assert.equal(hasEvaluationCatalog({ available_tools: [], available_skills: [{ name: 'orders' }] }), true);
  assert.equal(hasEvaluationCatalog({ available_tools: [], available_skills: 'not json' }), false);
  for (const values of [{ available_skills: ['orders'] }, { available_tools: { name: 'invalid' } }]) {
    const imported = applyDatasetReferences([{ caseId: 'a', traceInput: 'invoice', evidence, hasCatalog: false }],
      { ...referenceDataset, cases: [{ ...source[0], input: 'invoice', expectedOutput: 'ok', values }] });
    assert.equal(imported.counts.answers, 1);
    assert.equal(imported.counts.catalogs, 0);
    assert.equal(imported.counts.invalidCatalogs, 1);
  }
});

test('reference previews use the selected Trace revision and the same input and output fields as scoring', () => {
  const selection = { ...evidence, caseId: 'case' };
  const trace: TraceDetail = { traceId: evidence.traceId, revision: evidence.revision, status: 'success', spans: [
    { traceId: evidence.traceId, spanId: 'root', name: 'root', startTimeUnixNano: '1',
      attributes: { 'input.value': { order: '0123' } } },
    { traceId: evidence.traceId, spanId: evidence.spanId, name: 'output', parentSpanId: 'root', startTimeUnixNano: '2',
      attributes: { finalResult: 0, 'output.value': 'other output' } },
  ] };
  assert.equal(experimentTraceInput(trace, selection), '{"order":"0123"}');
  assert.equal(experimentTraceOutput(trace, selection), '0');
  for (const unavailable of [
    { ...trace, traceId: 'different-trace' }, { ...trace, revision: 'different-revision' }, { ...trace, indexing: true },
  ]) {
    assert.equal(experimentTraceInput(unavailable, selection), undefined);
    assert.equal(experimentTraceOutput(unavailable, selection), undefined);
  }
});
