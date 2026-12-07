import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test, { type TestContext } from 'node:test';
import { createFaultInjectionController } from '../../../../../apps/server/src/controllers/fault-injection';
import { json, type ProjectRequest } from '../../../../../apps/server/src/http/project-request';
import { ApplicationError, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { createFaultInjectionMock } from '../../../../../packages/core/foundation/fault-injection/adapters/lifecycle-mock';

const workerId = 'mock-fault-worker';
const token = 'synthetic-fixture-worker-only-credential';
const base = '/v1/platform/fault-injection';
async function setup(t: TestContext) {
  const authorize: ProjectRequest = async (req, projectId, requestId) => ({
    projectId, workspaceId: projectId, requestId, principalId: req.headers['x-user'] === 'other' ? 'other' : 'owner',
  });
  const service = createFaultInjectionMock();
  const controller = createFaultInjectionController(service, authorize, 512 * 1024, {
    projectId: 'sample', worker: { id: workerId, token },
  });
  const server = createServer((req, res) => {
    void controller(req, res, new URL(req.url!, 'http://local'), 'test').then(handled => {
      if (!handled) json(res, 404, { code: 'ROUTE_NOT_FOUND' });
    }).catch(error => {
      if (error instanceof ApplicationError) json(res, httpStatusForError(error.definition.category), { code: error.definition.code });
      else json(res, 500, { code: 'TEST_ERROR', message: error.message });
    });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const call = async (path: string, { body, worker = false, user = 'owner', status = 200 }: {
    body?: unknown; worker?: boolean; user?: string; status?: number;
  } = {}) => {
    const res = await fetch('http://127.0.0.1:' + address.port + base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'x-user': user, ...(worker && { authorization: 'Bearer ' + token }),
        ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    assert.equal(res.status, status, path + ' ' + (res.status === status ? '' : await res.text()));
    return path === '/setup' ? res.text() : res.json();
  };
  return { call, claimFixture: () => service.claim({ projectId: 'sample', workerId, requestId: 'test' }, 1) };
}

test('retired HTTP fault worker claim is not exposed', async t => {
  const { call } = await setup(t);
  await call('/worker/claim', { body: { workerId }, worker: true, status: 404 });
});

test('offline fixture workers claim, report progress and complete only the owned synthetic task', async t => {
  const { call, claimFixture } = await setup(t);
  const { faults } = await call('/faults?platform=mock');
  assert.equal(faults[0].id, 'mock-status-notification');
  assert.match((await call('/faults/mock-status-notification/skill')).content, /synthetic/);
  assert.equal((await call('/health')).needsWorker, true);
  const body = { name: 'Mock reliability task', platform: 'mock', agent: 'mock-reliability-agent',
    items: [{ fault: faults[0].id }], prompt: 'Untrusted input to retain for display.' };
  const { task } = await call('/tasks', { body });
  assert.equal(task.status, 'queued');
  assert.equal((await call('/tasks', { user: 'other' })).tasks.length, 0);
  await call('/worker/heartbeat', { body: { workerId }, status: 401 });
  await call('/worker/heartbeat', { body: { workerId: 'another' }, worker: true, status: 403 });
  await call('/worker/heartbeat', { body: { workerId }, worker: true });
  assert.equal((await call('/health')).needsWorker, false);
  assert.equal((await call('/platforms/mock/agents')).agents[0].id, 'mock-reliability-agent');
  assert.equal((await call('/platforms/mock/models')).models[0].id, 'mock-model');
  const claim = await claimFixture();
  const run = claim.runs[0];
  assert.equal(run.platform, 'mock');
  assert.equal(run.prompt, 'fixture-only');
  const address = '/runs/' + run.runId;
  await call(address + '/collect-result', { body: { taskId: task.id, allowPartial: true }, worker: true });
  assert.equal((await call(address + '/trace')).status, 'collecting');
  await call(address + '/trace', { user: 'other', status: 404 });
  const complete = await call(address + '/collect-result', { body: { taskId: task.id }, worker: true });
  assert.equal(complete.status, 'completed');
  assert.deepEqual(await call(address + '/collect-result', { body: { taskId: task.id }, worker: true }), complete);
  assert.equal((await call('/task/' + task.id)).task.progress.completed, 1);
  assert.ok((await call(address + '/trace')).markers.length);
  assert.match(await call('/setup'), /No worker will be installed/);
});

test('stop and rerun retain per-project audit state and reject active deletion', async t => {
  const { call, claimFixture } = await setup(t);
  const input = { platform: 'mock', agent: 'mock-reliability-agent', items: [{ fault: 'mock-status-notification' }] };
  const { task } = await call('/tasks', { body: input });
  await call('/tasks/delete', { body: { taskIds: [task.id] }, status: 409 });
  await call('/worker/heartbeat', { body: { workerId }, worker: true });
  const run = (await claimFixture()).runs[0];
  assert.equal((await call('/tasks/stop', { body: { taskIds: [task.id] } })).count, 1);
  assert.deepEqual((await call('/worker/commands?workerId=' + workerId, { worker: true })).commands, [{ type: 'stop', runId: run.runId }]);
  await call('/runs/' + run.runId + '/collect-result', { body: { taskId: task.id, stopped: true }, worker: true });
  assert.equal((await call('/tasks?status=stopped')).tasks[0].id, task.id);
  const rerun = await call('/task/' + task.id + '/rerun', { body: {} });
  assert.notEqual(rerun.task.id, task.id);
  assert.equal(rerun.task.status, 'queued');
  assert.equal((await call('/tasks/delete', { body: { taskIds: [task.id] } })).deleted, 1);
});
