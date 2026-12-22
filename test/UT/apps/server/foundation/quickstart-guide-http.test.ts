import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createQuickstartGuideController } from '../../../../../apps/server/src/controllers/foundation/quickstart/quickstart-guide';
import { createProjectAccess, json } from '../../../../../apps/server/src/http/shared/project-request';
import { createErrorReporter, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { createQuickstartGuideMock } from '../../../../../packages/core/foundation/quickstart/adapters/quickstart-guide-mock';
import { createBootstrapAccess } from '../../../../../packages/core/project-auth/adapters/credentials/bootstrap-token';
import { createQuickstartGuideApi } from '../../../../../apps/web/src/lib/api/modules/foundation/quickstart/quickstart-guide';

test('the quick start page can read, mark, pause, resume and reset authenticated progress', async () => {
  const projectId = 'guide-project';
  const token = 'test-project-quickstart-token';
  const guide = createQuickstartGuideMock();
  const authorize = createProjectAccess(createBootstrapAccess({ projectId, token, principalId: 'guide-user' }));
  const controller = createQuickstartGuideController(guide, authorize, projectId, 1024);
  const reporter = createErrorReporter({ log() {} });
  const server = createServer((req, res) => {
    const requestId = 'quickstart-test-request';
    void controller(req, res, new URL(req.url ?? '/', 'http://platform'), requestId).then(handled => {
      if (!handled) json(res, 404, { code: 'ROUTE_NOT_FOUND' });
    }).catch(error => {
      const { category, response } = reporter.capture(error, { requestId, module: 'platform', instanceId: 'test' });
      json(res, httpStatusForError(category), response);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;
  const transport: typeof fetch = (path, init) => fetch(origin + path, {
    ...init, headers: { Cookie: 'obs_session=' + token, ...init?.headers },
  });
  const api = createQuickstartGuideApi(transport);
  const empty = { guideDisabled: false, currentStep: 0, completedSteps: [], skippedSteps: [], lastShownAt: null, dismissedAt: null };

  try {
    assert.equal((await fetch(origin + '/v1/platform/guide')).status, 401);
    assert.deepEqual(await api.read(), empty);
    const marked = await api.update({ currentStep: 2, completedSteps: ['access'], skippedSteps: ['observe'] });
    assert.deepEqual(marked, { ...empty, currentStep: 2, completedSteps: ['access'], skippedSteps: ['observe'] });
    const time = '2026-11-28T10:00:00.000Z';
    const paused = await api.update({ dismissedAt: time, lastShownAt: time });
    assert.deepEqual(await api.read(), { ...marked, dismissedAt: time, lastShownAt: time });
    assert.equal(paused.dismissedAt, time);
    assert.equal((await api.update({ guideDisabled: true })).guideDisabled, true);
    assert.equal((await api.update({ guideDisabled: false, dismissedAt: null })).dismissedAt, null);
    const invalid = await transport('/v1/platform/guide', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ currentStep: 3, principalId: 'other' }),
    });
    assert.equal(invalid.status, 400);
    const failure = await invalid.json();
    assert.equal(failure.code, 'QUICKSTART_GUIDE_INVALID_UPDATE');
    assert.ok(failure.error_id && failure.request_id);
    assert.equal((await api.read()).currentStep, 2);
    const duplicate = await transport('/v1/platform/guide', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ completedSteps: ['access', 'access'] }),
    });
    assert.equal(duplicate.status, 400);
    assert.equal((await transport('/v1/platform/guide', {
      method: 'POST', headers: { 'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'application/json' }, body: '{"currentStep":3}',
    })).status, 403);
    assert.deepEqual(await api.update(empty), empty);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('guide progress belongs to the authorized project and principal', async () => {
  const guide = createQuickstartGuideMock();
  const owner = { projectId: 'project-a', principalId: 'alice', requestId: 'test' };
  await guide.updateProgress(owner, { currentStep: 1 });
  assert.equal((await guide.readProgress(owner)).currentStep, 1);
  assert.equal((await guide.readProgress({ ...owner, projectId: 'project-b' })).currentStep, 0);
  assert.equal((await guide.readProgress({ ...owner, principalId: 'bob' })).currentStep, 0);
});
