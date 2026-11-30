import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDatasetBackflowClient } from '../../../../../apps/web/src/lib/api/dataset-backflow';
import { createEvaluationRequests } from '../../../../../apps/web/src/lib/api/evaluation-requests';

function transportFor(values: unknown[]) {
  const calls: { url: string; method?: string; body?: BodyInit | null; key: string | null }[] = [];
  const transport: typeof fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body,
      key: new Headers(init?.headers).get('Idempotency-Key') });
    return Response.json(values.shift());
  };
  return { transport, calls };
}

test('trace backflow keeps the pinned source and uses optimistic revision and idempotency when saving', async () => {
  const source = { traceId: 'a'.repeat(32), revision: 'a'.repeat(64) };
  const values = { input: 'question', output: 'answer', trace: [] };
  const { transport, calls } = transportFor([{ source, values, warnings: [] },
    { datasetId: 'd', revision: '6', caseIds: ['case'], inserted: 1, addedFields: 0, skippedDuplicates: 0 }]);
  const client = createDatasetBackflowClient(transport);
  const draft = await client.traceDraft('p', source);
  const target = { mode: 'existing' as const, datasetId: 'd', revision: '5' };
  const fieldMappings = [{ key: 'input', source: 'input' as const }];
  const result = await client.save('p', target, [{ values: draft.values, source: draft.source }], fieldMappings, 'same-key');
  assert.equal(result.revision, '6');
  assert.equal(calls[0].url, '/v1/projects/p/evaluation/datasets/trace-drafts');
  assert.deepEqual(JSON.parse(String(calls[0].body)), source);
  assert.equal(calls[1].url, '/v1/projects/p/evaluation/datasets/backflow');
  assert.equal(calls[1].key, 'same-key');
  assert.deepEqual(JSON.parse(String(calls[1].body)), { target, cases: [{ values, source }], fieldMappings });
});

test('experiment trace selection reuses observation search while keeping canonical Trace version and cursor', async () => {
  const { transport, calls } = transportFor([{ items: [
    { executionId: 'unrelated', timestamp: '2026-11-28T00:00:00Z' },
    { traceId: 'a'.repeat(32), traceRevision: 'b'.repeat(64), name: 'A', timestamp: '2026-11-28T00:00:00Z', model: 'm', ok: false },
  ], nextCursor: 'c2' }]);
  const result = await createEvaluationRequests(transport).traces('p', { agentName: 'agent', model: 'm', ok: false }, 'c1');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].revision, 'b'.repeat(64));
  assert.equal(result.nextCursor, 'c2');
  assert.match(calls[0].url, /observation-data\?agentName=agent&view=experiment&scope=main&model=m&ok=false&cursor=c1$/);
});

test('trace rejudge submits as a job and cancels using the returned job identifier', async () => {
  const { transport, calls } = transportFor([{ id: 'job/1' }, { state: 'cancel_requested' }]);
  const client = createEvaluationRequests(transport);
  const trace = { traceId: 'b'.repeat(32), revision: 'a'.repeat(64) };
  const id = await client.submitRejudge('p', trace, 'trace-key');
  assert.equal(await client.cancel('p', id), 'cancel_requested');
  assert.equal(calls[0].url, '/v1/projects/p/evaluation/jobs');
  assert.equal(calls[0].key, 'trace-key');
  assert.deepEqual(JSON.parse(String(calls[0].body)), { mode: 'trace_rejudge', trace });
  assert.deepEqual(calls[1], {
    url: '/v1/projects/p/evaluation/jobs/job%2F1/cancellation', method: 'PUT', body: undefined, key: null,
  });
});
