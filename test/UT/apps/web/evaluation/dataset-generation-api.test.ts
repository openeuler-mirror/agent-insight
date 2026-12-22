import { deepEqual, equal, match } from 'node:assert/strict';
import { test } from 'node:test';
import { createDatasetGenerationApi, generationRequestId, generationWindow } from '../../../../../apps/web/src/lib/api/modules/evaluation/dataset-generation';

test('dataset generation keeps an exact supported UTC window and the legacy UUIDv7 request identity', () => {
  const now = Date.parse('2025-04-08T16:00:00.000Z');
  deepEqual(generationWindow(7, now), { from: '2025-04-01T16:00:00.000Z', to: '2025-04-08T16:00:00.000Z' });
  const id = generationRequestId(now);
  match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  equal(Number.parseInt(id.replaceAll('-', '').slice(0, 12), 16), now);
});

test('cancel, cleanup status and summary release are distinct operations', async () => {
  const calls: [string, string | undefined][] = [];
  const api = createDatasetGenerationApi(async (url, request) => {
    calls.push([String(url), request?.method]);
    if (request?.method === 'DELETE') return new Response(null, { status: 204 });
    return Response.json({ deletionId: 'x/y', status: 'deleting' }, { status: request?.method === 'POST' ? 202 : 200 });
  });
  await api.cancel('p', 'dataset');
  await api.deletion('p', 'x/y');
  await api.releaseSummary('p', 'dataset');
  const root = '/v1/projects/p/evaluation/datasets';
  deepEqual(calls, [[root + '/dataset/generation/cancel', 'POST'], [root + '/deletions/x%2Fy', undefined], [root + '/dataset/generation', 'DELETE']]);
});
