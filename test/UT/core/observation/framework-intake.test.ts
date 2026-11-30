import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStoredObservationFramework, type FrameworkIntakeLedger, type FrameworkSessionState } from '../../../../packages/core/observation/application/stored-framework-intake';
import { parseOtlp } from '../../../../packages/core/observation/application/trace-input';

test('reuses a stored session on replay and emits explicit completion separately', async () => {
  const context = { projectId: 'p', workspaceId: 'w', principalId: 'owner', requestId: 'test' };
  let stored: FrameworkSessionState | undefined;
  const observations = new Map<string, ReturnType<typeof parseOtlp>>();
  const ledger: FrameworkIntakeLedger = {
    async register(_context, _identity, action) { return stored = action(stored); },
    async recordSupplements() { return { stored: 0, truncated: 0 }; },
    async supplements() { return []; },
  };
  const create = () => createStoredObservationFramework(ledger, {
    async acceptOtlp(_context, bytes, key) {
      const parsed = parseOtlp(JSON.parse(Buffer.from(bytes).toString()));
      const old = observations.get(key!);
      if (old) assert.deepEqual(parsed, old);
      else observations.set(key!, parsed);
      return { receiptId: 'receipt', state: 'accepted', sha256: 'fixture' };
    },
  }, () => 1000);
  const initial = { taskId: 'task', framework: 'opencode', interactions: [{ role: 'user', content: 'Start' }], completed: false };
  const upload = await create().uploadInteractions(context, initial);
  const finish = await create().completeOpenCodeSession(context, initial.taskId, '1970-01-01T00:00:02.000Z');
  const replay = await create().uploadInteractions(context, initial);
  assert.equal(upload.upload_id, replay.upload_id);
  assert.equal(upload.in_progress, true);
  assert.equal(replay.in_progress, false);
  assert.equal(finish.endTime, '1970-01-01T00:00:02.000Z');
  assert.equal(observations.size, 2);
  const [first, completion] = [...observations.values()];
  assert.equal(first[0].attributes['task.id'], 'task');
  assert.equal(first[1].attributes.content, 'Start');
  assert.equal(completion[0].parentSpanId, first[0].spanId);
  assert.equal(completion[0].attributes['agent_insight.framework.completed'], true);
});
