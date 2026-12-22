import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCollaborationsClient } from '../../../../../apps/web/src/lib/api/modules/observation/collaborations';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/modules/observation/observation';

test('uses the collaboration list cursor and detail offset with project session', async () => {
  const signal = new AbortController().signal;
  const paths: string[] = [];
  const api = createCollaborationsClient(async (path, init) => {
    paths.push(String(path));
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(init?.signal, signal);
    return paths.length === 1 ? Response.json({ items: [], nextCursor: null })
      : Response.json({ collaborationId: 'team/1', nodes: [], events: [], automaticEvents: [], total: 0, nextOffset: null, resolutionComplete: true });
  });
  await api.list('project/1', 'cursor=1', signal);
  await api.detail('project/1', 'team/1', 100, signal);
  assert.deepEqual(paths, [
    '/v1/projects/project%2F1/observation/collaborations?limit=50&cursor=cursor%3D1',
    '/v1/projects/project%2F1/observation/collaborations/team%2F1?offset=100&limit=100',
  ]);
});

test('preserves the platform request and error IDs when the collaboration is not visible', async () => {
  const details = { code: 'COLLABORATION_NOT_FOUND', message: '协作不存在', error_id: 'err', request_id: 'req', retryable: false };
  const api = createCollaborationsClient(async () => Response.json(details, { status: 404 }));
  await assert.rejects(api.detail('project', 'collaboration'), (error: unknown) =>
    error instanceof ApiRequestError && error.status === 404 && error.details.error_id === 'err' && error.details.request_id === 'req');
});
