import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  versionTraceStatusKind, versionTraceStatusLabel, type VersionTraceStatus,
} from '../../../../../apps/web/src/lib/modules/observation/version-trace-status';

test('version analysis maps every Trace status to its own label and tone', () => {
  const expected: Record<VersionTraceStatus, { kind: string; label: string }> = {
    running: { kind: 'running', label: 'evaluation.versionAnalysis.inProgress' },
    success: { kind: 'success', label: 'evaluation.versionAnalysis.completed' },
    failed: { kind: 'error', label: 'tracePage.statusFailed' },
    interrupted: { kind: 'cancelled', label: 'observation.trace-search.interrupted' },
    timed_out: { kind: 'warning', label: 'tracePage.statusTimedOut' },
  };
  for (const status of Object.keys(expected) as VersionTraceStatus[]) {
    assert.equal(versionTraceStatusKind(status), expected[status].kind, status);
    assert.equal(versionTraceStatusLabel(status), expected[status].label, status);
  }
  assert.equal(new Set(Object.values(expected).map(item => item.label)).size, 5);
});
