import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test, { type TestContext } from 'node:test';
import { parse } from 'yaml';
import { parseDevicePlatforms } from '../../../../../apps/server/src/controllers/foundation/device-management/device-lifecycle';
import { createRasCapabilityController } from '../../../../../apps/server/src/controllers/foundation/device-management/ras-capabilities';
import { json, type ProjectRequest } from '../../../../../apps/server/src/http/shared/project-request';
import { ApplicationError, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import type { RasCapabilityService, RasGlobalEnvelope } from '../../../../../packages/core/foundation/device-management/ras-capability-service';

test('enterprise device reports validate synchronization status for each asset kind', () => {
  const sync = { swarm_skill: { state: 'ready', observedAt: Date.now() }, agent_group: { state: 'failed' } };
  const report = (teamSync: unknown, id = 'jiuwen-ee-' + 'f'.repeat(32)) =>
    parseDevicePlatforms([{ id: 'openjiuwen', evaluationAgents: [{ id, models: [], label: 'bot', teamAssets: [], teamSync }] }]);
  assert.deepEqual(report(sync)[0].evaluationAgents?.[0].teamSync, sync);
  assert.throws(() => report(sync, 'jiuwenswarm'));
  assert.throws(() => report({ ...sync, agent_group: { state: 'cached' } }));
  assert.throws(() => report({ ...sync, agent_group: { state: 'failed', details: 'raw data' } }));
  assert.throws(() => report({ ...sync, swarm_skill: { state: 'ready', observedAt: -1 } }));
});

const envelope: RasGlobalEnvelope = {
  platform: 'opencode', syncEnabled: true, revision: 4, updatedAt: '2026-01-01T00:00:00.000Z',
  config: { enabled: true, detectors: { 'thinking-loop': { enabled: true } }, recovery: { notify_user_on_warning: false } },
  platformExtras: { note: 'exported' },
};

async function setup(t: TestContext) {
  const authorize: ProjectRequest = async (req, projectId, requestId) => ({ projectId, workspaceId: projectId, requestId, principalId: 'owner' });
  const service: RasCapabilityService = {
    catalog: () => ({}),
    readConfig: () => envelope,
    saveConfig: () => envelope,
  };
  const controller = createRasCapabilityController(service, authorize, 'sample', 512 * 1024, () => true);
  const server = createServer((req, res) => {
    void controller(req, res, new URL(req.url!, 'http://local'), 'test').then(handled => {
      if (!handled) json(res, 404, { code: 'ROUTE_NOT_FOUND' });
    }).catch(error => {
      if (error instanceof ApplicationError) json(res, httpStatusForError(error.definition.category), { code: error.definition.code });
      else json(res, 500, { code: 'TEST_ERROR' });
    });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return 'http://127.0.0.1:' + address.port;
}

test('RAS config export returns YAML for format=yaml', async t => {
  const origin = await setup(t);
  const res = await fetch(origin + '/v1/platform/agent-ras/config?platform=opencode&format=yaml');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /^text\/yaml/);
  const body = await res.text();
  assert.ok(!body.trimStart().startsWith('{'), 'YAML export must not be serialized as JSON');
  assert.match(body, /^platform: opencode$/m);
  assert.deepEqual(parse(body), envelope);
});