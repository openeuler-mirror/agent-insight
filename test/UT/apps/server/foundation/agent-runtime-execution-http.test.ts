import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { createAgentRuntimeConsoleController } from '../../../../../apps/server/src/controllers/agent-runtime-console';
import { json, type ProjectRequest } from '../../../../../apps/server/src/http/project-request';
import { createAgentRuntimeConsole, emptyConsoleJournal } from '../../../../../packages/core/foundation/agent-runtime/adapters/console-execution';
import { createErrorReporter, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';

test('configured Agent Console invokes its runtime, replays the stored result, and streams actual output', async t => {
  let journal = emptyConsoleJournal();
  let executions = 0;
  const report = createErrorReporter({ log() {} });
  const service = createAgentRuntimeConsole({
    runtime: { key: 'opencode', version: '1', async run(_context, input) {
      executions++;
      assert.match(input.prompt, /Look up the order|Read the previous answer/);
      assert.match(input.prompt, /Read only recorded data/);
      return { text: 'Provider output ' + executions, artifacts: [] };
    } },
    async readSkill() { return { content: '# Read only recorded data' }; },
    reportError: (error, context) => report.capture(error, { requestId: context.requestId, module: 'agent-runtime', instanceId: 'test' }).response,
    journal: { async read() { return structuredClone(journal); }, async update(_context, update) {
      journal = update(structuredClone(journal));
      return structuredClone(journal);
    } },
  });
  const authorize: ProjectRequest = async (_req, projectId, requestId) => ({ projectId, workspaceId: projectId, principalId: 'owner', requestId });
  const controller = createAgentRuntimeConsoleController(service, authorize, 512 * 1024);
  const server = createServer((req, res) => void controller(req, res, new URL(req.url!, 'http://test'), 'test-request').then(found => {
    if (!found) json(res, 404, { code: 'ROUTE_NOT_FOUND' });
  }).catch(error => {
    const response = report.capture(error, { requestId: 'test-request', module: 'agent-runtime', instanceId: 'test' });
    json(res, httpStatusForError(response.category), response.response);
  }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = 'http://127.0.0.1:' + address.port + '/v1/platform/agent';
  const request = (operation: string, body: object, key: string) => fetch(origin + operation, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify({ projectId: 'demo', ...body }),
  });
  const payload = { query: 'Look up the order', skill: 'orders' };
  const result = await (await request('/run', payload, 'one')).json();
  assert.equal(result.output, 'Provider output 1');
  assert.equal(result.stats.simulated, false);
  assert.equal(result.skillResolved, true);
  assert.deepEqual(await (await request('/run', payload, 'one')).json(), result);
  assert.equal((await request('/run', { ...payload, query: 'Conflicting request' }, 'one')).status, 409);
  const stream = await request('/stream', { query: 'Read the previous answer', skill: 'orders', sessionId: result.sessionId }, 'two');
  assert.match(await stream.text(), /Provider output 2/);
  assert.equal(executions, 2);
  const optIn = await request('/run', { ...payload, interactionPolicy: 'auto-allow' }, 'invalid');
  assert.equal(optIn.status, 501);
  assert.equal((await optIn.json()).code, 'RUNTIME_INTERACTION_UNAVAILABLE');
});
