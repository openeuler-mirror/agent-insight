import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createObservationIngestController } from '../../../../../apps/server/src/controllers/observation/observation-ingest';
import { createObservationRelationshipsController } from '../../../../../apps/server/src/controllers/observation/observation-relationships';
import { createProjectAccess, json } from '../../../../../apps/server/src/http/shared/project-request';
import { createErrorReporter, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { createObservationRelationshipsMock } from '../../../../../packages/core/observation/adapters/observation-relationships-mock';
import { createObservationFrameworkMock } from '../../../../../packages/core/observation/adapters/observation-framework-mock';
import { createObservationRasMock } from '../../../../../packages/core/observation/adapters/observation-ras-mock';
import { createBootstrapAccess } from '../../../../../packages/core/project-auth/adapters/credentials/bootstrap-token';

test('retired Goal Plus paths return 404 while scoped collaboration routes are accessible', async t => {
  const projectId = 'relationships-test';
  const token = 'relationships-http-test-token';
  const captureToken = 'personal-capture-fixture-token';
  const captureOwner = 'account:collector-owner';
  const traceId = '2e'.repeat(16);
  const timestamp = '2026-11-26T03:20:00.000Z';
  const service = createObservationRelationshipsMock({ observation: {
    async listTraces() {
      return { items: [{ id: traceId, traceId, revision: 'sample', spanCount: 1, name: 'Sample', status: 'success',
        timestamp, startedAt: timestamp }] };
    },
  } });
  const authorize = createProjectAccess(createBootstrapAccess({ projectId, token, principalId: 'operator' }));
  const captureAccess = createProjectAccess(createBootstrapAccess({ projectId, token: captureToken, principalId: captureOwner }));
  const authorizeCapture = async (...[req, project, requestId]: Parameters<typeof authorize>) => req.headers.authorization === 'Bearer ' + captureToken
    ? { ...await captureAccess(req, project, requestId), captureUsername: 'collector-owner' }
    : authorize(req, project, requestId);
  const controller = createObservationRelationshipsController(service, authorize, 4096, authorizeCapture);
  const captureIdentities: Array<{ principalId: string; captureUsername?: string }> = [];
  const ingest = createObservationIngestController(createObservationRasMock(), authorize, {
    maxBodyBytes: 4096, corsOrigins: [], authorizeCapture,
    framework: createObservationFrameworkMock({ observation: {
      async acceptOtlp(context, _content, _key, _wire, metadata) {
        captureIdentities.push({ principalId: context.principalId, captureUsername: metadata?.captureUsername });
        return { state: 'accepted', receiptId: traceId, sha256: 'fixture' };
      },
    } }),
  });
  const reporter = createErrorReporter({ log() {} });
  const server = createServer((req, res) => {
    const requestId = 'relationships-test-request';
    const url = new URL(req.url ?? '/', 'http://localhost');
    void ingest(req, res, url, requestId).then(handled => handled || controller(req, res, url, requestId)).then(handled => {
      if (!handled) json(res, 404, { code: 'ROUTE_NOT_FOUND' });
    }).catch(error => {
      const { category, response } = reporter.capture(error, { requestId, module: 'observation', instanceId: 'test' });
      json(res, httpStatusForError(category), response);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;
  async function request(path: string, expected = 200,
    options: { project?: string; authorized?: boolean; credential?: string; body?: unknown } = {}) {
    const response = await fetch(origin + '/v1/projects/' + (options.project ?? projectId) + '/observation' + path, {
      method: options.body === undefined ? 'GET' : 'POST',
      headers: { ...(options.authorized !== false && { Authorization: 'Bearer ' + (options.credential ?? token) }),
        ...(options.body !== undefined && { 'Content-Type': 'application/json' }) },
      ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
    });
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    return data;
  }
  for (const path of ['/sources', '/goals', '/goals/goal?sourceId=source', '/runs/run/trace?sourceId=source']) {
    assert.equal((await request('/goal-plus' + path, 404)).code, 'ROUTE_NOT_FOUND');
  }
  for (const path of ['/snapshots', '/relink']) {
    assert.equal((await request('/goal-plus' + path, 404, { body: {} })).code, 'ROUTE_NOT_FOUND');
  }
  assert.equal((await request('/collaborations')).items.length, 1);
  assert.equal((await request('/collaborations', 401, { authorized: false })).code, 'AUTH_REQUIRED');
  assert.equal((await request('/collaborations', 403, { project: 'other' })).code, 'PROJECT_FORBIDDEN');
  const binding = { collaborationId: 'capture-fixture', sessionId: 'source-session', traceSessionId: 'trace-session' };
  await request('/ingest/collaborations/sessions', 201, { credential: captureToken, body: binding });
  await request('/ingest/collaborations/events', 201, { credential: captureToken, body: {
    collaborationId: binding.collaborationId, eventId: 'capture-event', description: 'Delegated work',
    fromSessionId: binding.sessionId, toSessionId: 'child-session',
  } });
  await request('/ingest/upload', 200, { credential: captureToken,
    body: { task_id: 'trae-fixture', framework: 'trae', interactions: [{ role: 'user', content: 'fixture' }] } });
  assert.deepEqual(captureIdentities, [{ principalId: captureOwner, captureUsername: 'collector-owner' }]);
  await request('/collaborations/capture-fixture', 401, { credential: captureToken });
  await request('/collaborations/relink', 401, { credential: captureToken, body: { collaborationId: binding.collaborationId } });
  await request('/ingest/ras-events', 401, { credential: captureToken, body: { taskId: 'unrelated', deliveryId: 'test', type: 'test' } });
});
