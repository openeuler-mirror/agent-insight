import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFaultObservedEvidence } from '../../../../packages/core/observation/application/fault-observed-evidence';
import type { WorkspaceContext } from '../../../../packages/core/foundation/common/context/call-context';
import type { RasEvent } from '../../../../packages/core/observation/interfaces/observation-ras-service';

const context: WorkspaceContext = { projectId: 'project', workspaceId: 'project', principalId: 'owner', requestId: 'test' };

test('fault observed evidence tolerates a malformed RAS payload without failing the whole read', async () => {
  const event: RasEvent = {
    id: 'event-1', taskId: 'task-1', deliveryId: 'delivery-1', type: 'anomaly', ts: '2026-12-01T10:00:00.000Z',
    framework: null, platform: null, anomalyKind: 'thinking_loop', severity: 'high', summary: 'loop detected',
    actionTypes: null, payloadJson: '{not-json',
  };
  let traceReads = 0;
  const evidence = await readFaultObservedEvidence(context, 'task-1', {
    resolveExecution: async () => undefined,
    readTrace: async () => { traceReads++; throw new Error('unreachable'); },
    listRasEvents: async () => ({ events: [event], executionId: null }),
  });
  assert.equal(traceReads, 0);
  assert.deepEqual(evidence.interactions, []);
  assert.equal(evidence.model, null);
  assert.equal(evidence.rasMarkers.length, 1);
  assert.equal(evidence.rasMarkers[0].type, 'anomaly');
  assert.equal(evidence.rasMarkers[0].kind, 'thinking_loop');
  assert.equal(evidence.rasMarkers[0].label, 'loop detected');
});