import assert from 'node:assert/strict';
import test from 'node:test';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import { createCodingDemoService } from '../../../../packages/core/coding-demo/application/coding-demo';
import type { DemoRunView, DemoSessionView } from '../../../../packages/core/coding-demo/interfaces/types';

const context = { principalId: 'alice', projectId: 'p', workspaceId: 'w', requestId: 'reset-test' };

function setup(receiptAvailable = true) {
  const run: DemoRunView = {
    id: 'run_1', step: 'round1', version: 'v1', skillName: 'patchCodingAgent', skillVersion: 1,
    taskId: null, executionId: null, commandId: 'run_1', status: 'pending', acceptance: null, errorCode: null,
    errorMessage: null, startedAt: '2026-12-09T00:00:00.000Z', completedAt: null,
  } as DemoRunView;
  let session: DemoSessionView = { id: 'demo_1', scenario: 'coding', status: 'active', clientId: 'device_1', currentStep: 'round1',
    state: { schemaVersion: 1, currentStep: 'round1', steps: { round1: { status: 'running', runId: run.id } } },
    baseline: null, skillName: 'patchCodingAgent', createdAt: run.startedAt, updatedAt: run.startedAt, runs: [run] };
  const destroyed: string[] = [];
  let receiptReads = 0;
  const service = createCodingDemoService({
    records: {
      get: async actor => actor.principalId === 'alice' ? structuredClone(session) : undefined,
      change: async (_context, _id, change: (current: DemoSessionView) => DemoSessionView) => {
        session = change(structuredClone(session));
        return structuredClone(session);
      },
    },
    devices: { listRegistered: async () => [] },
    supportsDemo: () => false,
    runs: { result: async () => {
      receiptReads++;
      return receiptAvailable ? { state: 'processed', traceId: 'demo-trace', acceptance: {
        schemaVersion: 1, passed: false, assertions: [], passedCount: 0, failedCount: 1, symptomIds: [], regressions: [],
      } } : { state: 'received' };
    }, ensure: async () => {} },
    browser: {
      getTraceListStatistics: async () => ({ total: 1 }),
      listExecutions: async (_actor, query) => ({ items: query.traceId === 'demo-trace'
        ? [{ executionId: 'demo-execution', taskId: 'demo-task' }] : [] }),
      deleteExecutions: async (_actor, selector) => { destroyed.push('executionId' in selector ? selector.executionId : 'unexpected'); return 1; },
    },
    tags: { listTags: async () => [], createTag: async () => ({ id: 'tag' }), addExecutionTags: async () => [] },
    modelReady: async () => false,
  } as Parameters<typeof createCodingDemoService>[0]);
  return { service, destroyed, session: () => session, receipts: () => receiptReads };
}

test('confirmed reset reconciles a persisted device result without a previous wizard read', async () => {
  const f = setup();
  assert.equal(f.session().runs[0].status, 'pending');
  assert.equal((await f.service.apply(context, 'demo_1', { type: 'reset', deleteTraces: true, confirm: true })).session, null);
  assert.deepEqual(f.destroyed, ['demo-execution']);
  assert.equal(f.session().runs[0].status, 'succeeded');
  assert.equal(f.session().status, 'reset');
  await f.service.apply(context, 'demo_1', { type: 'reset', deleteTraces: true, confirm: true });
  assert.deepEqual(f.destroyed, ['demo-execution']);
});

test('reset leaves traces alone without confirmation and refuses deletion before a bound run is terminal', async () => {
  const f = setup(false);
  await assert.rejects(f.service.apply(context, 'demo_1', { type: 'reset', deleteTraces: true, confirm: false }),
    error => error instanceof ApplicationError && error.definition.code === 'DEMO_DELETE_CONFIRM_REQUIRED');
  assert.equal(f.receipts(), 0);
  await assert.rejects(f.service.apply(context, 'demo_1', { type: 'reset', deleteTraces: true, confirm: true }),
    error => error instanceof ApplicationError && error.definition.code === 'DEMO_RUN_IN_PROGRESS');
  await assert.rejects(f.service.apply({ ...context, principalId: 'bob' }, 'demo_1', { type: 'reset', deleteTraces: true, confirm: true }),
    error => error instanceof ApplicationError && error.definition.code === 'DEMO_SESSION_NOT_FOUND');
  assert.deepEqual(f.destroyed, []);
  assert.equal(f.session().status, 'active');
  await f.service.apply(context, 'demo_1', { type: 'reset', deleteTraces: false, confirm: false });
  assert.deepEqual(f.destroyed, []);
});
