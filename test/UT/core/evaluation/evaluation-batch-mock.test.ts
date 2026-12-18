import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEvaluationBatchMock } from '../../../../packages/core/evaluation/adapters/evaluation-batch-mock';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import type { ObservationTraceDetail } from '../../../../packages/core/observation/interfaces/trace-service';

test('batch Mock rejects stale Trace revisions and limits stop requests to the owner', async () => {
  const base = { projectId: 'p', workspaceId: 'w', principalId: 'local', requestId: 'r' };
  const foreign = { ...base, principalId: 'different' };
  const date = new Date(0).toISOString();
  const traceId = '1'.repeat(32);
  const trace = { id: traceId, traceId, revision: 'a'.repeat(64), spanCount: 1,
    status: 'success' as const, startedAt: date, timestamp: date, name: 'Example' };
  const traceDetail: ObservationTraceDetail = { ...trace, trace, interactions: { items: [] },
    spans: [{ traceId, spanId: 'c'.repeat(16), name: 'Example', startTimeUnixNano: '0', attributes: { output: 'finished' } }] };
  const app = createEvaluationBatchMock({ now: () => 1_000, datasets: { async get() { throw new Error('Trace batch must not open a dataset'); } },
    async readTrace() { return traceDetail; } });
  const evaluators = [{ key: 'demo', version: '1.0.0' }];
  const fromTrace = await app.create(base, 'trace-case', { sourceMode: 'trace', evaluators }, 'trace-task');
  assert.deepEqual(await app.list(foreign), []);
  await assert.rejects(app.read(foreign, fromTrace.id),
    error => error instanceof ApplicationError && error.definition.code === 'EVALUATION_BATCH_NOT_FOUND');
  await assert.rejects(app.run(base, fromTrace.id, { action: 'evaluate', traces: [{ traceId, revision: 'old' }] }, 'failed-run'),
    error => error instanceof ApplicationError && error.definition.code === 'BATCH_TRACE_CHANGED');
  await app.run(base, fromTrace.id, { action: 'evaluate', traces: [{ traceId, revision: traceDetail.revision }] }, 'running-on-trace');
  assert.equal((await app.stopOwnedRuns(foreign)).abortedBatchRuns, 0);
  assert.deepEqual(await app.stopOwnedRuns(base), { abortedBatchRuns: 1, resetCases: 1 });
  assert.equal((await app.read(base, fromTrace.id)).rows[0].status, 'executed');
});
