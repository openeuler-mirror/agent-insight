import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test, { type TestContext } from 'node:test';
import { createAgentRuntimeConsoleController } from '../../../../../apps/server/src/controllers/agent-runtime-console';
import { json, type ProjectRequest } from '../../../../../apps/server/src/http/project-request';
import { createAgentRuntimeApi } from '../../../../../apps/web/src/lib/api/agent-runtime';
import { createAgentRuntimeSettingsClient } from '../../../../../apps/web/src/lib/api/agent-runtime-settings';
import { ApplicationError, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { createAgentRuntimeConsoleMock } from '../../../../../packages/core/foundation/agent-runtime/adapters/console-mock';

async function setup(t: TestContext) {
  const authorize: ProjectRequest = async (req, projectId, requestId) => ({
    principalId: req.headers['x-test-user'] === 'other' ? 'other' : 'owner', workspaceId: projectId, projectId, requestId,
  });
  const service = createAgentRuntimeConsoleMock({
    configuredRuntime: { key: 'opencode' },
    reportError: error => ({
      code: error.definition.code, message: error.message, error_id: 'mock-error', request_id: 'mock-request', retryable: false,
    }),
  });
  const controller = createAgentRuntimeConsoleController(service, authorize, 512 * 1024);
  const server = createServer((req, res) => {
    void controller(req, res, new URL(req.url!, 'http://local'), 'mock-request').then(handled => {
      if (!handled) json(res, 404, { code: 'ROUTE_NOT_FOUND' });
    }).catch(error => {
      if (error instanceof ApplicationError) {
        json(res, httpStatusForError(error.definition.category), { code: error.definition.code, message: error.message,
          error_id: 'mock-error', request_id: 'mock-request', retryable: false });
      } else json(res, 500, { code: 'TEST_ERROR', message: error.message });
    });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const transport = (user: string): typeof fetch => (path, options) => {
    const headers = new Headers(options?.headers);
    headers.set('x-test-user', user);
    return fetch('http://127.0.0.1:' + address.port + path, { ...options, headers });
  };
  return { owner: transport('owner'), other: transport('other') };
}

test('runtime settings are personal, configured adapter metadata is read-only, and synchronous runs resume', async t => {
  const { owner, other } = await setup(t);
  const settings = createAgentRuntimeSettingsClient(owner);
  const first = await settings.get('sample');
  assert.equal(first.selectedId, null);
  assert.equal(first.effectiveId, 'mock-console');
  assert.equal(first.items.find(item => item.id === 'opencode')?.enabled, false);
  await assert.rejects(() => settings.setPreference('sample', 'opencode'), { status: 409 });
  assert.equal((await settings.setPreference('sample', 'mock-console-permissions')).effectiveId, 'mock-console-permissions');
  assert.equal((await createAgentRuntimeSettingsClient(other).get('sample')).selectedId, null);
  const client = createAgentRuntimeApi(owner);
  const draft = { projectId: 'sample', query: 'Summarize the work.', interactionPolicy: 'auto-deny' as const };
  const result = await client.run(draft, 'run-1');
  assert.match(result.output, /Mock/);
  assert.deepEqual(await client.run(draft, 'run-1'), result);
  await assert.rejects(() => client.run({ ...draft, query: 'Changed' }, 'run-1'), { status: 409 });
  assert.equal((await client.run({ ...draft, sessionId: result.sessionId }, 'run-2')).sessionId, result.sessionId);
  await assert.rejects(() => createAgentRuntimeApi(other).run({ ...draft, sessionId: result.sessionId }, 'other'), { status: 404 });
});

test('console waits for scoped SSE replies, preserves reply retry and reports pending and completed jobs', async t => {
  const { owner, other } = await setup(t);
  const client = createAgentRuntimeApi(owner);
  const data = await new Promise<{ streamId: string; requestId: string; result: ReturnType<typeof client.stream> }>((resolve, reject) => {
    let streamId = '';
    const result = client.stream({ projectId: 'sample', query: 'Describe the review.', interactionTimeoutMs: 2000 }, 'stream-1', event => {
      if (event.kind === 'ready') streamId = event.streamId;
      if (event.kind === 'interaction') resolve({ streamId, requestId: event.request.requestId, result });
    });
    result.catch(reject);
  });
  const { streamId, requestId, result } = data;
  const scope = { kind: 'agent-stream' as const, streamId };
  const payload = { kind: 'question' as const, requestId, reply: [['Concise']] };
  assert.equal((await client.background('sample', {})).counts.running, 1);
  await assert.rejects(() => createAgentRuntimeApi(other).respond('sample', scope, payload, 'reply'), { status: 404 });
  await client.respond('sample', scope, payload, 'reply');
  await client.respond('sample', scope, payload, 'reply');
  await assert.rejects(() => client.respond('sample', scope, { ...payload, reply: [['Detailed']] }, 'reply'), { status: 409 });
  assert.match((await result).output, /Concise/);
  assert.equal((await client.background('sample', {})).counts.done, 1);

  const timeouts: string[] = [];
  await client.stream({ projectId: 'sample', query: 'Advance after timeout.', interactionTimeoutMs: 3 }, 'stream-timeout', event => {
    if (event.kind === 'timeout') timeouts.push(event.error?.code ?? '');
  });
  assert.deepEqual(timeouts, ['RUNTIME_INTERACTION_TIMEOUT']);
});

test('an always-allow permission reply is pinned to the addressed session and never applies across sessions', async t => {
  const { owner } = await setup(t);
  const client = createAgentRuntimeApi(owner);
  const draft = { projectId: 'sample', query: 'Inspect example files.', interactionTimeoutMs: 2000, agent: 'mock-console-permissions' };
  let streamId = '';
  let requestId: string | undefined;
  const initial = client.stream(draft, 'permission-1', event => {
    if (event.kind === 'ready') streamId = event.streamId;
    if (event.kind === 'interaction' && event.request.kind === 'permission') requestId = event.request.requestId;
  });
  for (let count = 0; !requestId && count < 100; count++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(requestId);
  await client.respond('sample', { kind: 'agent-stream', streamId }, { kind: 'permission', requestId, reply: 'always' }, 'allow');
  const done = await initial;
  let resumedInteractions = 0;
  const resumed = await client.stream({ ...draft, sessionId: done.sessionId }, 'permission-2', event => {
    if (event.kind === 'interaction') resumedInteractions++;
  });
  assert.equal(resumed.sessionId, done.sessionId);
  assert.equal(resumedInteractions, 0);
  let newInteractions = 0;
  await client.stream({ ...draft, interactionTimeoutMs: 5 }, 'permission-3', event => {
    if (event.kind === 'interaction') newInteractions++;
  });
  assert.equal(newInteractions, 1);
});
