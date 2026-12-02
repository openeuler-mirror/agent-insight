import assert from 'node:assert/strict';
import Module from 'node:module';
import type { TestContext } from 'node:test';
import { NextRequest } from 'next/server';
import { startIsolatedControlCore } from './isolated-control-core';

type ReportRoute = (request: NextRequest, context: { params: Promise<{ executionId: string }> }) => Promise<Response>;

export async function verifyReportStartRace(t: TestContext, kind: string, loadRoute: () => Promise<{ GET: ReportRoute; POST: ReportRoute }>) {
  const loader = Module as unknown as { _load: (id: string, ...args: unknown[]) => unknown };
  const original = loader._load;
  loader._load = function (id, ...args) {
    if (id === '@opencode-ai/sdk') return { createOpencodeClient: () => assert.fail('A dropped reservation cannot start a model') };
    return original.call(this, id, ...args);
  };
  let route: Awaited<ReturnType<typeof loadRoute>>;
  try { route = await loadRoute(); }
  finally { loader._load = original; }
  const { GET, POST } = route;
  const user = 'race-user';
  const executionId = `${kind}-start-race`;
  const core = await startIsolatedControlCore([user], { worker: true });
  t.after(core.dispose);
  await core.importTrace(user, { id: executionId, agentName: 'build' }, [{ role: 'assistant', content: 'completed work' }]);

  const fetchCore = fetch;
  const reserved = Promise.withResolvers<string>();
  const dropped = Promise.withResolvers<void>();
  t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
    const response = await fetchCore(url, init);
    if (init?.method !== 'POST' || new URL(String(url)).pathname !== `/v1/compat/observe/reports/${kind}`) return response;
    assert.ok(response.ok);
    const { value } = await response.json();
    assert.equal(value.row.status, 'running');
    reserved.resolve(value.row.id);
    await dropped.promise;
    return Response.json({ error: 'Reservation response discarded' }, { status: 403 });
  });
  const params = { params: Promise.resolve({ executionId }) };
  const url = `http://localhost/api/observe/executions/${executionId}/agent-debug`;
  const headers = core.request(user).headers;
  const starting = POST(new NextRequest(url, { method: 'POST', headers, body: '{}' }), params);
  try {
    const reportId = await Promise.race([reserved.promise, starting.then(async response => {
      throw new Error(`Report persistence barrier not reached (${response.status}): ${await response.text()}`);
    })]);
    const current = await GET(new NextRequest(url, { headers }), params);
    assert.equal(current.status, 200);
    const { row } = await current.json();
    assert.equal(row.id, reportId);
    assert.equal(row.status, 'running');
    assert.equal(row.errorMessage, null);
  } finally {
    dropped.resolve();
    assert.equal((await starting).status, 403);
  }
}
