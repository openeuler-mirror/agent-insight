import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDatasetBackflowClient, traceCaseSourceKey } from '../../../../../apps/web/src/lib/api/modules/evaluation/dataset-backflow';
import { createEvaluationRequests } from '../../../../../apps/web/src/lib/api/modules/evaluation/evaluation-requests';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/modules/observation/observation';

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

test('trace backflow keeps successful root and child drafts when another source fails', async () => {
  const root = { traceId: 'a'.repeat(32), revision: 'b'.repeat(64) };
  const child = { ...root, spanId: 'c'.repeat(16) };
  const missing = { ...root, spanId: 'd'.repeat(16) };
  const values = { input: 'question', output: 'answer', trace: [] };
  const sourceKeys: string[] = [];
  const client = createDatasetBackflowClient(async (_url, init) => {
    const source = JSON.parse(String(init?.body));
    sourceKeys.push(traceCaseSourceKey(source));
    if (source.spanId === missing.spanId) {
      return Response.json({ code: 'EVALUATION_TRACE_SPAN_NOT_FOUND', message: 'No child',
        error_id: 'error-span', request_id: 'request-span', retryable: false }, { status: 404 });
    }
    return Response.json({ source, values, warnings: [] });
  });
  const signal = new AbortController().signal;
  const batch = await client.traceDrafts('p', [root, missing, child], signal);
  assert.deepEqual(sourceKeys, [root.traceId, root.traceId + ':' + missing.spanId, root.traceId + ':' + child.spanId]);
  assert.deepEqual(batch.drafts.map(item => item.source), [root, child]);
  assert.equal(batch.failures.length, 1);
  assert.deepEqual(batch.failures[0].source, missing);
  assert.ok(batch.failures[0].error instanceof ApiRequestError);
  assert.equal(batch.failures[0].error.details.code, 'EVALUATION_TRACE_SPAN_NOT_FOUND');
  const mismatch = createDatasetBackflowClient(async () => Response.json({ source: root, values, warnings: [] }));
  await assert.rejects(mismatch.traceDraft('p', child), /WEB_API_RESPONSE_ERROR/);
  await assert.rejects(client.traceDrafts('p', [root], AbortSignal.abort()), { name: 'AbortError' });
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

test('experiment Agent choices preserve device targets and historical main Agents without unknown framework labels', async () => {
  const target = {
    targetKey: 'registered-device', clientId: 'device-1', platform: 'opencode', agent: 'build',
    models: [], supportsGenericTrace: true,
  };
  const calls: URL[] = [];
  const client = createEvaluationRequests(async path => {
    const url = new URL(String(path), 'http://example.test');
    calls.push(url);
    if (url.pathname.endsWith('/execution-targets')) {
      return Response.json({ agents: [
         { name: 'build', label: 'Local build', frameworks: ['opencode', 'unknown'], executable: true, targets: [target] },
        { name: 'xiaoo', platform: 'xiaoo', label: 'defaultagent', frameworks: ['xiaoo'], executable: true,
          targets: [{ ...target, platform: 'xiaoo', agent: 'xiaoo' }] },
      ] });
    }
    const items = url.searchParams.get('cursor') === 'next'
      ? [{ name: 'WorkBuddy', platform: 'workbuddy' }, { name: 'Legacy', platform: ' Unknown ' },
        { name: 'preset-result-answer', platform: 'evaluator' }, { name: 'build', platform: ' Evaluator ' },
        { name: 'defaultagent', platform: 'xiaoo', traceCount: 2 }, { name: 'xiaoo', platform: 'xiaoo', traceCount: 3 }]
      : [{ name: 'main', platform: 'xiaoo', traceCount: 2 },
        { name: 'build', platform: 'opencode' }, { name: 'build', platform: 'other' }, { name: 'build', platform: 'unknown' }];
    return Response.json(url.searchParams.has('cursor') ? { items } : { items, nextCursor: 'next' });
  });
  const { agents, errors } = await client.wizardAgents('p');
  assert.deepEqual(errors, []);
  assert.deepEqual(agents.map(({ name, platform, hasHistory, executable }) => [name, platform, hasHistory, executable]), [
    ['build', '', true, false], ['build', 'opencode', true, true], ['build', 'other', true, false],
    ['Legacy', '', true, false], ['WorkBuddy', 'workbuddy', true, false], ['xiaoo', 'xiaoo', true, true],
  ]);
  const xiaoo = agents.find(agent => agent.platform === 'xiaoo');
  assert.equal(xiaoo?.label, 'xiaoo');
  assert.equal(xiaoo?.traces, 7);
  assert.deepEqual(xiaoo?.targets.map(target => target.agent), ['xiaoo']);
  assert.deepEqual(agents.find(agent => agent.platform === 'opencode')?.targets, [target]);
  await client.traces('p', { agentNames: ['xiaoo', 'defaultagent'], agentHarnesses: ['xiaoo'] });
  assert.deepEqual(calls.at(-1)?.searchParams.getAll('agentNames'), ['xiaoo', 'defaultagent']);
  assert.deepEqual(calls.at(-1)?.searchParams.getAll('agentHarnesses'), ['xiaoo']);
  const observationCalls = calls.filter(url => url.pathname.endsWith('/observation/agents'));
  assert.equal(observationCalls.length, 2);
  assert.ok(observationCalls.every(url => url.searchParams.get('agentType') === 'main'));
  assert.equal(observationCalls.at(-1)?.searchParams.get('cursor'), 'next');
});

test('experiment Agent choices remain available when the device lookup fails', async () => {
  const client = createEvaluationRequests(async path => String(path).includes('/observation/agents')
    ? Response.json({ items: [{ name: 'WorkBuddy', platform: 'workbuddy' }] })
    : Response.json({ code: 'DEVICE_QUERY_UNAVAILABLE', error_id: 'e1', request_id: 'r1', message: 'Unavailable' }, { status: 503 }));
  const { agents, errors } = await client.wizardAgents('p');
  assert.equal(agents[0]?.name, 'WorkBuddy');
  assert.equal(agents[0]?.executable, false);
  assert.equal(errors.length, 1);
  assert.ok(errors[0] instanceof ApiRequestError);
  assert.equal(errors[0].details.code, 'DEVICE_QUERY_UNAVAILABLE');
});
