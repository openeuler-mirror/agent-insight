import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  evaluatorSelectionContext, evaluatorSelectionIssue, refreshExperimentEvaluators, selectedEvaluatorIssue,
} from '../../../../../apps/web/src/lib/modules/evaluation/experiment-evaluator-selection';
import type { EvaluatorDescriptor, ExperimentEvidence } from '../../../../../apps/web/src/lib/api/modules/evaluation/evaluation';

const evaluator = (key: string, required: string[] = []): EvaluatorDescriptor => ({ key, version: '1.0.0', required });
const exact = evaluator('preset-text-exact-match', ['output', 'reference']);
const completion = evaluator('preset-agent-task-completion', ['output']);
const noReference = evaluator('preset-task-completion-no-ref', ['output']);
const traceQuality = evaluator('preset-agent-trace-quality', ['trajectory']);
const toolSelection = evaluator('preset-agent-tool-selection', ['trajectory']);
const reliability = evaluator('preset-ras-reliability-detection-recovery', ['trajectory']);
const trace = (caseId: string, fields: Partial<ExperimentEvidence> = {}): ExperimentEvidence =>
  ({ caseId, traceId: 'trace', revision: 'revision', spanId: 'span', ...fields });

test('cluster experiments share live quota for source and case selection and recheck the device before advancing', () => {
  const form = readFileSync('apps/web/src/components/modules/evaluation/ExperimentForm.tsx', 'utf8');
  const source = form.slice(form.indexOf('{step === firstStep && <div'), form.indexOf('{step === 2 && !traceMode && <DatasetCards'));
  assert.match(source, /\{teamSummary\}/);
  assert.match(form, /teamActive && selectedTeam && \(step === 2 .*&& teamSummary/);
  assert.match(source, /!teamMode && configureSkill/);
  const cases = form.slice(form.indexOf('{step === 2 && !traceMode && <DatasetCards'), form.indexOf('{step === 3 && <>'));
  assert.match(cases, /<ExperimentExecutionCases/);
  assert.doesNotMatch(cases, /team\.(checks|rubricHint|missingChecks)\b/);
  assert.match(form, /step === 1 \? seats === 0 : shortage > 0/);
  assert.match(form, /disabled=\{!canAdvance \|\| teamBlocked/);
  assert.match(form, /teamStateFor\(findExperimentDevice\(available\?\.agents, device\)\)/);
  assert.doesNotMatch(form, /setError\([^\n]*team\.capacityShort/);
  assert.match(form, /step === 4 && missingChecks/);
  assert.doesNotMatch(form, /team\.primary\b/);
  assert.match(form, /step === 3 && <>[\s\S]*<ExperimentEvaluatorPicker/);
  assert.match(form, /teamActive && selectedTeam && \{ collaboration:/);
});

test('covers only selected cases, honors manual clearing and accepts an explicit empty tool catalog', () => {
  const input = {
    mode: 'score_only' as const, allowTrajectory: true, datasetKind: 'ideal_output' as const,
    cases: [
      { id: 'a', expectedOutput: 'existing A', values: { available_tools: [] } },
      { id: 'b', expectedOutput: 'existing B' },
      { id: 'unselected', expectedOutput: '' },
    ],
    mappings: new Map([['a', trace('a', { referenceOutput: '' })], ['b', trace('b', { contextSource: {
      dataset: { id: 'catalog', revision: '1', digest: 'digest' }, caseId: 'tool-source',
    } })]]),
  };
  const context = evaluatorSelectionContext(input);
  assert.deepEqual([context.caseCount, context.referenceCount, context.catalogCount], [2, 1, 2]);
  assert.deepEqual(evaluatorSelectionIssue(exact, context), { code: 'referencesMissing', missing: 1, total: 2 });
  assert.equal(evaluatorSelectionIssue(toolSelection, context), undefined);
  assert.equal(evaluatorSelectionIssue(completion, context), undefined);
});

test('preserves the Watch, model-comparison and native execution capabilities', () => {
  const base = { cases: [], mappings: new Map(), allowTrajectory: true };
  const watch = evaluatorSelectionContext({ ...base, mode: 'watch' });
  const annotated = evaluatorSelectionContext({ ...base, mode: 'watch',
    cases: [{ id: 'a', expectedOutput: '' }], mappings: new Map([['a', trace('a', { referenceOutput: 'yes' })]]) });
  assert.equal(annotated.referenceCount, 1);
  assert.equal(evaluatorSelectionIssue(traceQuality, watch), undefined);
  assert.equal(evaluatorSelectionIssue(completion, watch), undefined);
  assert.equal(evaluatorSelectionIssue(noReference, watch)?.code, 'watchUnsupported');
  const comparison = evaluatorSelectionContext({ ...base, mode: 'comparison' });
  assert.equal(evaluatorSelectionIssue(traceQuality, comparison)?.code, 'comparisonTrajectory');
  assert.equal(evaluatorSelectionIssue(exact, comparison)?.code, 'comparisonReference');
  assert.equal(evaluatorSelectionIssue(exact, { ...comparison, hasDataset: true }), undefined);
  const hosted = evaluatorSelectionContext({ ...base, mode: 'execute_then_score', allowTrajectory: false });
  assert.equal(evaluatorSelectionIssue(traceQuality, hosted)?.code, 'trajectoryUnsupported');
  assert.equal(evaluatorSelectionIssue(reliability, { ...hosted, allowTrajectory: true })?.code, 'reliabilityDataset');
});

test('reports complete selection conflicts and version disappearance before submission', () => {
  const context = evaluatorSelectionContext({ mode: 'score_only', allowTrajectory: true, cases: [], mappings: new Map() });
  assert.equal(selectedEvaluatorIssue([completion, noReference], [completion, noReference], context)?.code, 'conflictingCompletion');
  assert.equal(selectedEvaluatorIssue([completion], [{ ...completion, version: '9.0.0' }], context)?.code, 'versionUnavailable');
  assert.equal(selectedEvaluatorIssue([completion, noReference], [completion], context), undefined);
});

test('reports missing catalogs across all selected execution cases and permits four compatible evaluators', () => {
  const context = evaluatorSelectionContext({ mode: 'execute_then_score', allowTrajectory: true,
    datasetKind: 'ideal_output', cases: [{ id: 'with', expectedOutput: 'yes', values: { available_tools: [] } },
      { id: 'without', expectedOutput: 'yes', values: { available_tools: [{ name: '' }] } }], mappings: new Map() });
  assert.deepEqual(evaluatorSelectionIssue(toolSelection, context), { code: 'catalogsMissing', missing: 1, total: 2 });
  const choices = [completion, exact, traceQuality, evaluator('preset-content-insensitivity', ['output'])];
  assert.equal(selectedEvaluatorIssue(choices, choices.slice(0, 3), context), undefined);
  assert.equal(selectedEvaluatorIssue(choices, choices, context), undefined);
});

test('refreshing the catalogue adds a first publication and preserves existing selections by version', () => {
  const previous = { ...evaluator('custom-existing', ['output']), version: 'v1' };
  const updated = { ...previous, version: 'v2' };
  const orders = { ...evaluator('custom-order-check', ['output', 'reference']), version: 'v1' };
  const removed = evaluator('custom-removed', ['output']);
  assert.deepEqual(refreshExperimentEvaluators([exact, previous, removed], [exact, orders, updated], [exact, previous, removed]),
    [exact, orders, updated, previous]);
  assert.deepEqual(refreshExperimentEvaluators([exact, previous], [exact, orders, updated], []), [exact, orders, updated]);
});
