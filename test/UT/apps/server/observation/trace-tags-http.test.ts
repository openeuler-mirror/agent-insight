import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createTraceTagController } from '../../../../../apps/server/src/controllers/observation/trace-tags';
import { createProjectAccess, json } from '../../../../../apps/server/src/http/shared/project-request';
import { createErrorReporter, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { createTraceTagMock } from '../../../../../packages/core/observation/adapters/trace-tags-mock';
import { traceTagExecutionLookup } from '../../../../../packages/core/observation/application/trace-tags';
import { observationError } from '../../../../../packages/core/observation/validation/observation-errors';
import { createAccessService } from '../../../../../packages/core/project-auth/application/project-access';
import { createTraceOperations } from '../../../../../apps/web/src/lib/api/modules/observation/trace-operations';
import { createVersionManagementApi } from '../../../../../apps/web/src/lib/api/modules/observation/version-management';

test('tag catalog, exact Trace lookup and execution bindings work through existing page clients', async () => {
  const traceId = 'da'.repeat(16);
  const unknown = 'ab'.repeat(16);
  const timestamp = '2026-11-01T02:00:00.000Z';
  const access = createAccessService({
    async authenticate(credential, projectId) {
      if (credential !== 'alice' && credential !== 'bob') throw observationError('AUTH_REQUIRED', 'unauthenticated', 'Authentication required.');
      if (projectId !== 'team' && projectId !== 'other-team') throw observationError('PROJECT_FORBIDDEN', 'forbidden', 'Project access denied.');
      return { principalId: credential, workspaceId: projectId, projectId };
    },
  });
  const findExecution = traceTagExecutionLookup({ async getTraceDetail(context, id) {
    if (context.projectId !== 'team' || id !== traceId) throw observationError('TRACE_NOT_FOUND', 'not-found', 'Trace not found.');
    const trace = { id, traceId: id, timestamp, startedAt: timestamp, name: 'Indexed sample Trace', revision: '1', spanCount: 1, status: 'success' as const };
    return { ...trace, trace, spans: [], interactions: { items: [] } };
  } });
  const controller = createTraceTagController(createTraceTagMock({ findExecution }), createProjectAccess(access), 4096);
  const reporter = createErrorReporter({ log() {} });
  const server = createServer((req, res) => {
    const requestId = 'trace-tags-test';
    void controller(req, res, new URL(req.url ?? '/', 'http://127.0.0.1'), requestId).then(handled => {
      if (!handled) json(res, 404, { code: 'ROUTE_NOT_FOUND' });
    }).catch(error => {
      const { category, response } = reporter.capture(error, { requestId, module: 'observation', instanceId: 'test' });
      json(res, httpStatusForError(category), response);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  function transport(principal?: string): typeof fetch {
    return (path, init) => fetch('http://127.0.0.1:' + address!.port + path, {
      ...init, headers: { ...(principal && { Authorization: 'Bearer ' + principal }), ...init?.headers },
    });
  }
  const request = transport('alice');
  const catalog = createVersionManagementApi(request);
  const traces = createTraceOperations(request);
  const base = '/v1/projects/team/observation';
  const executionTags = base + '/executions/' + traceId + '/tags';
  const draft = { name: '  Release v2  ', kind: 'version' as const, description: '  Canary  ', color: '#AABBCC' };
  const send = (path: string, method: string, body: unknown) =>
    request(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await transport()(base + '/tags')).status, 401);
    const id = await catalog.save('team', draft);
    assert.deepEqual(await catalog.tags('team'), [{ ...draft, id, name: 'Release v2', description: 'Canary', color: '#aabbcc', usageCount: 0 }]);
    const duplicate = await send(base + '/tags', 'POST', draft);
    assert.equal(duplicate.status, 409);
    assert.equal((await duplicate.json()).code, 'TRACE_TAG_NAME_CONFLICT');

    const second = await catalog.save('team', { ...draft, kind: 'business' });
    assert.equal(await traces.findExecution('team', traceId), traceId);
    const exactPath = base + '/observation-data?fields=light&traceId=';
    assert.deepEqual((await (await request(exactPath + unknown)).json()).items, []);
    assert.equal((await request(base + '/observation-data?fields=light&query=general')).status, 404);
    assert.equal((await request(base + '/executions/' + unknown + '/tags')).status, 404);
    assert.equal((await request(executionTags.replace('/team/', '/other-team/'))).status, 404);
    assert.equal((await send(executionTags, 'POST', { tagIds: [id, id] })).status, 400);
    assert.deepEqual(await traces.tags('team', traceId), []);

    await traces.addTags('team', traceId, [id]);
    assert.equal((await traces.addTags('team', traceId, [id])).length, 1);
    assert.equal((await catalog.tags('team')).find(item => item.id === id)?.usageCount, 1);
    const atomic = await send(executionTags, 'PUT', { tagIds: [second, 'unknown-tag'] });
    assert.equal(atomic.status, 404);
    assert.deepEqual((await traces.tags('team', traceId)).map(tag => tag.id), [id]);
    assert.deepEqual((await traces.replaceTags('team', traceId, [second, id])).map(tag => tag.id), [second, id]);
    await catalog.save('team', { ...draft, name: 'Updated' }, id);
    assert.equal((await traces.tags('team', traceId)).find(tag => tag.id === id)?.name, 'Updated');
    assert.deepEqual((await traces.removeTag('team', traceId, second)).map(tag => tag.id), [id]);

    const bobCatalog = createVersionManagementApi(transport('bob'));
    const bobTraces = createTraceOperations(transport('bob'));
    assert.deepEqual(await bobCatalog.tags('team'), []);
    assert.deepEqual(await bobTraces.tags('team', traceId), []);
    await assert.rejects(bobTraces.addTags('team', traceId, [id]), { status: 404 });
    assert.deepEqual(await catalog.tags('other-team'), []);

    await catalog.remove('team', id);
    assert.deepEqual(await traces.tags('team', traceId), []);
    await traces.addTags('team', traceId, [second]);
    assert.deepEqual(await traces.replaceTags('team', traceId, []), []);
    assert.equal((await catalog.tags('team'))[0].usageCount, 0);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
