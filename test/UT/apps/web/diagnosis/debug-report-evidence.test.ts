import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getModuleActivity, getNewModuleSequences, groupDebugReportEvidence, preserveTaskProgress } from '../../../../../apps/web/src/components/modules/diagnosis/debug-report-evidence';
import type { ExecutionDiagnosisReport, DebugProgressEvent, DebugResult } from '../../../../../apps/web/src/lib/api/modules/diagnosis/execution-diagnosis';

const systemIssue: ExecutionDiagnosisReport['issues'][number] = {
  id: 'recorded-error',
  module: 'system',
  step: 2,
  errorType: 'RECORDED_SPAN_ERROR',
  severity: 'high',
  evidence: 'Recorded failure',
  reasoning: 'This step reported a failure.',
  spanId: '1111111111111111',
};

test('groups module evidence by original step and keeps only genuinely distinct failure anchors', () => {
  const duplicate = { ...systemIssue, errorDetected: true };
  const additionalFact = { ...duplicate, evidence: 'Another recorded fact', reasoning: 'The check adds independent reasoning.' };
  const differentSpan = { ...duplicate, spanId: '2222222222222222' };
  const action = { ...duplicate, module: 'action', step: 3, errorDetected: false, errorType: '' };
  const previous = { ...duplicate, step: 1, errorDetected: false, errorType: '' };
  const futureModule = { ...previous, module: 'future' };
  const result = groupDebugReportEvidence({ issues: [systemIssue], phase1Grid: [futureModule, duplicate, additionalFact, differentSpan, previous, action] });

  assert.deepEqual(result.groups.map(group => group.module), ['action', 'system', 'future']);
  assert.deepEqual(result.groups[1].rows.map(row => [row.step, row.errorDetected, row.spanId]), [
    [1, false, '1111111111111111'], [2, true, '1111111111111111'], [2, true, '2222222222222222'],
  ]);
  assert.deepEqual(result.groups[1].rows[1].details, [
    'Recorded failure', 'This step reported a failure.', 'Another recorded fact', 'The check adds independent reasoning.',
  ]);
  assert.deepEqual(result.missingModules, ['memory', 'reflection', 'planning']);
});

test('older reports without the check matrix still show persisted issues and mark absent module evidence', () => {
  const result = groupDebugReportEvidence({ issues: [systemIssue] });
  assert.deepEqual(result.groups.map(group => [group.module, group.rows.length]), [['system', 1]]);
  assert.deepEqual(result.missingModules, ['memory', 'reflection', 'planning', 'action']);
});

test('keeps recorded context with the verified module step and omits ambiguous references', () => {
  const check = { ...systemIssue, errorDetected: false, errorType: 'no_error' };
  const systemRecord = { step: 2, title: 'Read file', spanId: systemIssue.spanId,
    inputContext: 'Requested notes', agentOutput: 'Read docs', environmentResponse: 'Notes found' };
  const conflictingRecord = { ...systemRecord, spanId: '2222222222222222', agentOutput: 'Different tool' };
  const legacyRecord = { ...systemRecord, step: 1, spanId: undefined };
  const result = groupDebugReportEvidence({
    issues: [systemIssue],
    phase1Grid: [
      check,
      { ...check, step: 1, module: 'memory', spanId: undefined },
      { ...check, module: 'reflection', spanId: undefined },
      { ...check, module: 'action', spanId: '3333333333333333' },
    ],
    stepRecords: [systemRecord, conflictingRecord, legacyRecord],
  });

  assert.deepEqual(result.groups.map(({ module, records }) => [module, records]), [
    ['memory', [legacyRecord]], ['reflection', []], ['action', []], ['system', [systemRecord]],
  ]);
});

test('module activity distinguishes current progress, stale evidence, failure and a final result', () => {
  const at = '2026-12-04T03:20:00Z';
  const started: DebugProgressEvent = { seq: 1, at, title: 'Inspecting', summary: '', state: 'started', kind: 'analysis', module: 'action' };
  const update: DebugProgressEvent = { ...started, seq: 2, kind: 'evidence', state: 'update' };
  const live = { events: [started, update], running: true, failed: false, unavailable: false, now: Date.parse(at) + 59_999 };
  assert.equal(getModuleActivity(live), 'checking');
  assert.equal(getModuleActivity({ ...live, now: live.now + 1 }), 'waiting');
  assert.equal(getModuleActivity({ ...live, events: [update], now: live.now + 1 }), 'awaiting_analysis');
  assert.equal(getModuleActivity({ ...live, events: [update] }), 'evidence');
  assert.equal(getModuleActivity({ ...live, events: [started, { ...update, state: 'completed' }] }), 'checking');
  assert.equal(getModuleActivity({ ...live, events: [{ ...started, state: 'done', kind: undefined }] }), 'stage_done');
  assert.equal(getModuleActivity({ ...live, events: [{ ...started, state: 'failed' }] }), 'failed');
  assert.equal(getModuleActivity({ ...live, unavailable: true }), 'unknown');
  assert.equal(getModuleActivity({ ...live, failed: true }), 'interrupted');
  assert.equal(getModuleActivity({ ...live, hasFinalReport: true, hasResult: true }), 'result');
  assert.equal(getModuleActivity({ ...live, hasFinalReport: true }), 'missing');
});

const event = (seq: number, state: string, module?: string): DebugProgressEvent => ({
  seq, at: '2026-12-04T03:20:00Z', title: '', summary: '', state, module,
});

test('highlights only newly received module updates, using the latest sequence for each dimension', () => {
  const known = [event(1, 'running'), event(2, 'update', 'action')];
  assert.deepEqual([...getNewModuleSequences(known, [
    ...known, event(3, 'started', 'reflection'), event(4, 'update', 'skills'),
    event(5, 'update', 'action'), event(6, 'completed', 'system'), event(7, 'completed', 'action'),
  ])], [['action', 7], ['system', 6]]);
  assert.equal(getNewModuleSequences(known, known).size, 0);
});

test('keeps the current diagnosis progress when an older or unrelated snapshot arrives', () => {
  const current: DebugResult = { row: { id: 'current', status: 'running' }, report: null,
    progress: { runId: 'current', events: [event(1, 'pending'), event(2, 'update', 'action')] } };
  const older = { ...current, progress: { runId: 'current', events: [event(1, 'pending')] } };
  const unrelated = { ...current, progress: { runId: 'other', events: [event(7, 'update', 'action')] } };
  assert.deepEqual(preserveTaskProgress(current, older).progress, current.progress);
  assert.deepEqual(preserveTaskProgress(current, unrelated).progress, current.progress);
  assert.equal(preserveTaskProgress(undefined, unrelated).progress, null);
  const next = { ...unrelated, row: { id: 'other', status: 'running' as const } };
  assert.equal(preserveTaskProgress(current, next), next);
  assert.equal(preserveTaskProgress(current, { ...unrelated, row: null }).progress, null);
});

test('a late running snapshot cannot replace the completed report from the same diagnosis run', () => {
  const current: DebugResult = { row: { id: 'current', status: 'failed' }, report: null,
    progress: { runId: 'current', events: [event(1, 'pending'), event(2, 'failed')] } };
  const late: DebugResult = { row: { id: 'current', status: 'running' }, report: null, progress: null };
  assert.equal(preserveTaskProgress(current, late), current);
});
