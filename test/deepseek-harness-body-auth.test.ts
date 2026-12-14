import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { activateIsolatedHome } from './helpers/isolated-home';

const tokens = { alice: 'api_' + 'A'.repeat(43), bob: 'api_' + 'B'.repeat(43) };
const taskId = 'harness-body-task';
const attempt = randomUUID();
const sessionUrl = 'http://localhost/api/observe/session';
const query = new URLSearchParams({taskId, view:'context-body', sourceSessionId:'s', contextRequestId:attempt});

async function fixture(t: TestContext) {
  const home = mkdtempSync(path.join(tmpdir(), 'harness-body-core-'));
  const restore = activateIsolatedHome(home);
  const origin = 'http://127.0.0.1:19017';
  process.env.AGENT_INSIGHT_STORAGE_CORE_URL = origin;
  process.env.AGENT_INSIGHT_HARNESS_BODY_DIR = path.join(home, 'bodies');
  t.after(() => { restore(); rmSync(home, {recursive:true, force:true}); });

  let interactions: unknown[] = [];
  let sourceReads = 0;
  const get = (await import('../src/app/api/observe/session/route')).GET;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    assert.equal(url.origin, origin);
    const authorization = new Headers(init?.headers).get('authorization');
    const username = (['alice', 'bob'] as const).find(user => authorization === 'Bearer ' + tokens[user]);
    assert.ok(username, 'Core requests must carry an authenticated credential');
    if (url.pathname === '/v1/auth/me') {
      return Response.json({principal_id:username, username, workspace_id:'w', workspaces:[{workspace_id:'w'}]});
    }
    assert.equal(url.pathname, '/v1/compat/observe/session-source');
    assert.equal(url.searchParams.get('workspace_id'), 'w');
    assert.equal(url.searchParams.has('user'), false);
    sourceReads++;
    if (username !== 'alice') return Response.json({error:'Forbidden'}, {status:403});
    if (url.searchParams.get('taskId') !== taskId) return Response.json({error:'Not found'}, {status:404});
    return Response.json({value:{
      collector:true, trace_id:'body-trace', source_revision:'1', annotation_revision:'1',
      owner_principal_id:'alice', can_write:false, execution:null, thread:null,
      session_json:JSON.stringify({taskId, user:'alice', startTime:'1970-01-01T00:00:00Z', interactions}),
    }});
  });
  return {
    request(user?: keyof typeof tokens, changes: Record<string,string> = {}) {
      const params = new URLSearchParams(query);
      for (const [key,value] of Object.entries(changes)) params.set(key, value);
      return get(new Request(sessionUrl + '?' + params, {headers:user ? {authorization:'Bearer ' + tokens[user]} : undefined}));
    },
    interactions(value: unknown[]) { interactions = value; },
    sourceReads: () => sourceReads,
  };
}

test('Body endpoint rejects a spoofed user query before looking up any Trace', async t => {
  const f = await fixture(t);
  const response = await f.request(undefined, {user:'alice'});
  assert.equal(response.status, 401);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(f.sourceReads(), 0);
});

test('Body endpoint rejects anonymous identity even when a Trace identifier is supplied', async t => {
  const f = await fixture(t);
  assert.equal((await f.request()).status, 401);
  assert.equal(f.sourceReads(), 0);
});

test('Body API checks Core authorization and request membership for all supported context shapes', async t => {
  const f = await fixture(t);
  const {saveHarnessBody} = await import('../src/lib/ingest/deepseek-harness-otel/body-store');
  saveHarnessBody('alice', {
    schemaVersion:1, sourceSessionId:'s', attemptId:attempt,
    expiresAt:new Date(Date.now()+60_000).toISOString(), items:[{itemId:'m', text:'private constraint'}],
  });

  for (const reference of [
    {membership:{bodyRef:attempt}},
    {dshContext:{details:{bodyRef:attempt}}},
    {contextEvents:[{sourceSessionId:'s', eventSequence:50, eventType:'compaction/summary',
      body:{contextBody:{source:'harness-native', sourceSessionId:'s', sourceEventSeq:50, kind:'compaction-summary', bodyRef:attempt}}}]},
  ]) {
    f.interactions([{role:'assistant', content:'response', harnessRequests:[{sourceSessionId:'s', ...reference}]}]);
    const owner = await f.request('alice');
    assert.equal(owner.status, 200);
    assert.equal(owner.headers.get('cache-control'), 'no-store');
    assert.ok(JSON.stringify(await owner.json()).includes('private constraint'));
    const foreign = await f.request('bob', {user:'alice'});
    assert.equal(foreign.status, 403);
    assert.ok(!(await foreign.text()).includes('private constraint'));
    assert.equal((await f.request('alice', {sourceSessionId:'other'})).status, 404);
    assert.equal((await f.request('alice', {contextRequestId:randomUUID()})).status, 404);
  }

  assert.equal((await f.request('alice', {taskId:'missing'})).status, 404);
  const expires = Date.now() + 120_000;
  t.mock.method(Date, 'now', () => expires);
  const expired = await f.request('alice');
  assert.equal(expired.status, 410);
  assert.equal(expired.headers.get('cache-control'), 'no-store');
  assert.ok(!(await expired.text()).includes('private constraint'));
});
