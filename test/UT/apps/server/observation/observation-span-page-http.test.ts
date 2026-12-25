import { strict as assert } from 'node:assert';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createObservationController } from '../../../../../apps/server/src/controllers/observation/observation';
import type { ObservationService } from '../../../../../packages/core/observation/interfaces/trace-service';

test('the paged detail route forwards the bounded page without loading the full Trace', async t => {
  const traceId = 'a'.repeat(32);
  const spanId = 'b'.repeat(16);
  const app = {
    async getTeamTraceView(context: { projectId: string }, id: string) {
      return { projectId: context.projectId, traceId: id, state: 'history' };
    },
    async getTraceDetail() { return { fullTrace: true }; },
    async getTraceSpanPage(_context: unknown, id: string, page: unknown) {
      return { id, page };
    },
  } as unknown as ObservationService;
  const controller = createObservationController(app, { maxBodyBytes: 1024, async authorize() {
    return { projectId: 'default', workspaceId: 'default', principalId: 'user', requestId: 'test' };
  } });
  const server = createServer((req, res) => { void controller(req, res, new URL(req.url!, 'http://localhost'), 'test'); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const { port } = server.address() as { port: number };
  const url = 'http://127.0.0.1:' + port + '/v1/projects/default/observation/traces/' + traceId;
  const result = await fetch(url + '?spanLimit=100&spanId=' + spanId);
  assert.deepEqual(await result.json(), { id: traceId, page: { limit: 100, focus: spanId } });
  const view = await fetch(url + '/team-view');
  assert.equal(view.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await view.json(), { projectId: 'default', traceId, state: 'history' });
});
