import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createIndexedObservationBrowser } from '../../../../packages/core/observation/application/indexed-browser';
import type {
  ExecutionAnnotation, ExecutionAnnotationStore, ExecutionCorrectionOutcome,
} from '../../../../packages/core/observation/interfaces/internal/execution-annotations';
import type { ObservationTraceDetail, TraceTagService } from '../../../../packages/core/observation/interfaces/trace-service';

const traceId = 'ab'.repeat(16);
const timestamp = '2026-11-29T00:00:00.000Z';
const context = { projectId: 'p', workspaceId: 'p', principalId: 'member', requestId: 'req' };
const trace = {
  traceId, id: traceId, revision: '1', spanCount: 1, name: 'Original query', startedAt: timestamp, timestamp, status: 'success',
  trace: { id: traceId, revision: '1', spanCount: 1, timestamp, status: 'success' },
  spans: [{ traceId, spanId: 'cd'.repeat(8), name: 'Original query', startTimeUnixNano: '1795910400000000000',
    attributes: { taskId: 'one-task', query: 'Original query' } }], interactions: { items: [] },
} satisfies ObservationTraceDetail;

test('execution annotations affect only the caller projection and leave indexed Trace bytes unchanged', async () => {
  const stored = new Map<string, ExecutionAnnotation>();
  const annotations: ExecutionAnnotationStore = {
    async list(actor, ids) {
      return new Map(ids.flatMap(id => {
        const item = stored.get(actor.principalId + id);
        return item ? [[id, item] as const] : [];
      }));
    },
    async patch(actor, id, change) {
      const key = actor.principalId + id;
      const previous = stored.get(key);
      const item = { ...previous, ...change };
      stored.set(key, item);
      return item;
    },
  };
  const service = createIndexedObservationBrowser({
    observation: { async getTraceDetail() { return trace; }, async listIndexedTraceDetails() { return { items: [trace] }; },
      async getNativeCollaboration() { throw new Error('unused'); } },
    traceTags: {} as TraceTagService, readBindings: async () => new Map(), annotations,
  });
  assert.equal((await service.updateExecution(context, { executionId: traceId }, { query: 'Visible query edit' })).input, 'Visible query edit');
  await service.updateExecution(context, { taskId: 'one-task' }, { userFeedback: { useful: true } });
  assert.deepEqual((await service.listExecutions(context, { query: 'Visible query', limit: 10 })).items[0].userFeedback, { useful: true });
  assert.equal((await service.listExecutions({ ...context, principalId: 'other' }, { executionId: traceId, limit: 10 })).items[0].input, 'Original query');
  assert.equal(trace.spans[0].attributes.query, 'Original query');
  await assert.rejects(service.updateExecution(context, { executionId: traceId }, { finalResult: 'Would need rejudging' }), /unavailable/i);
});

test('corrected output projects the scoped batch of current grading jobs', async () => {
  const secondId = 'ef'.repeat(16);
  const second = { ...trace, id: secondId, traceId: secondId, trace: { ...trace.trace, id: secondId },
    spans: trace.spans.map(span => ({ ...span, traceId: secondId })) };
  const evidenceError = { code: 'EVALUATION_OUTCOME_CONFIG_REQUIRED', request_id: 'req', error_id: 'err',
    message: 'No matching configuration.', retryable: false };
  const saved = new Map([
    [traceId, { finalResult: 'First correction', rejudgeJobId: 'job-a' }],
    [secondId, { finalResult: 'Second correction', rejudgeJobId: 'job-b' }],
  ]);
  const lookups: string[][] = [];
  let scored = false;
  const service = createIndexedObservationBrowser({
    observation: { async getTraceDetail() { return trace; }, async listIndexedTraceDetails() { return { items: [trace, second] }; },
      async getNativeCollaboration() { throw new Error('unused'); } },
    traceTags: {} as TraceTagService, readBindings: async () => new Map(),
    annotations: {
      async list(actor) { return actor.principalId === context.principalId ? saved : new Map(); },
      async patch() { throw new Error('unused'); },
    },
    async readCorrections(actor, jobIds) {
      assert.equal(actor.principalId, context.principalId);
      lookups.push([...jobIds]);
      return new Map<string, ExecutionCorrectionOutcome>([
        ['job-a', scored ? { traceId, state: 'succeeded', answerScore: 0, isAnswerCorrect: false } : { traceId, state: 'queued' }],
        ['job-b', scored ? { traceId: secondId, state: 'succeeded', answerScore: 0.8, isAnswerCorrect: true } :
          { traceId: secondId, state: 'failed', error: evidenceError }],
      ]);
    },
  });

  const rows = () => service.listExecutions(context, { limit: 10 }).then(value =>
    new Map(value.items.map(item => [item.executionId, item])));
  const pending = await rows();
  assert.equal(pending.get(traceId)?.status, 'evaluating');
  assert.equal(pending.get(traceId)?.rejudgeState, 'queued');
  assert.equal(pending.get(secondId)?.status, 'unscored');
  assert.deepEqual(pending.get(secondId)?.rejudgeError, evidenceError);

  scored = true;
  const completed = await rows();
  assert.equal(completed.get(traceId)?.status, 'failed');
  assert.equal(completed.get(traceId)?.answerScore, 0);
  assert.equal(completed.get(traceId)?.isAnswerCorrect, false);
  assert.equal(completed.get(secondId)?.status, 'passed');
  assert.equal(completed.get(secondId)?.answerScore, 0.8);
  assert.equal(completed.get(secondId)?.isAnswerCorrect, true);
  assert.equal(completed.get(secondId)?.rejudgeState, 'succeeded');
  assert.equal(completed.get(secondId)?.rejudgeError, undefined);
  const foreign = await service.listExecutions({ ...context, principalId: 'other' }, { limit: 10 });
  assert.ok(foreign.items.every(item => item.rejudgeJobId === undefined && item.output === undefined));
  assert.deepEqual(lookups, [['job-a', 'job-b'], ['job-a', 'job-b']]);
});
