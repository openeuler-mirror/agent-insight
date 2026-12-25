import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createDiagnosisController } from '../../../../../apps/server/src/controllers/diagnosis/diagnosis';
import { createProjectAccess, json } from '../../../../../apps/server/src/http/shared/project-request';
import { createDiagnosisMock } from '../../../../../packages/core/diagnosis/adapters/diagnosis-mock';
import { createErrorReporter, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { createBootstrapAccess } from '../../../../../packages/core/project-auth/adapters/credentials/bootstrap-token';
import { createDiagnosisClient } from '../../../../../apps/web/src/lib/api/modules/diagnosis/diagnosis';
import { readServerEvents } from '../../../../../apps/web/src/lib/api/shared/event-stream';
import { createFaultHistoryClient } from '../../../../../apps/web/src/lib/api/modules/observation/fault-history';

test('diagnosis Mock follows run lifecycle and persists idempotent conversation replies through REST and the shared SSE decoder', async () => {
  const projectId = 'diagnosis-mock-test';
  const token = 'diagnosis-test-private-token';
  const executionId = 'mock-trace-diagnosis-execution';
  const spanId = 'aaaaaaaaaaaaaaaa';
  let now = 1_700_000_000_000;
  const service = createDiagnosisMock({ executionId, spanIds: [spanId], now: () => now, delayMs: 300 });
  const authorize = createProjectAccess(createBootstrapAccess({ projectId, token, principalId: 'mock-principal' }));
  const controller = createDiagnosisController(service, authorize, 1024);
  const reporter = createErrorReporter({ log() {} });
  const server = createServer((req, res) => {
    const requestId = 'diagnosis-test-request';
    void controller(req, res, new URL(req.url ?? '/', 'http://localhost'), requestId).then(handled => {
      if (!handled) json(res, 404, { code: 'ROUTE_NOT_FOUND' });
    }).catch(error => {
      const { category, response } = reporter.capture(error, { requestId, module: 'diagnosis', instanceId: 'test' });
      json(res, httpStatusForError(category), response);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const transport: typeof fetch = (path, init) => fetch('http://127.0.0.1:' + address.port + path, {
    ...init, headers: { Authorization: 'Bearer ' + token, ...init?.headers },
  });
  function post(path: string, data: unknown, key?: string, project = projectId) {
    return transport('/v1/projects/' + project + '/diagnosis/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
      body: JSON.stringify(data),
    });
  }

  try {
    const evidence = { artifact: { id: 'trace-snapshot', revision: 'v1', digest: 'sha256:fixture' }, traceId: 'fixture-trace' };
    const accepted = await post('runs', { evidence: [evidence] }, 'run');
    assert.equal(accepted.status, 202);
    const { id } = await accepted.json();
    assert.equal((await (await post('runs', { evidence: [evidence] }, 'run')).json()).id, id);
    assert.equal((await post('runs', { evidence: [{ ...evidence, traceId: 'different-trace' }] }, 'run')).status, 409);
    const diagnosis = createDiagnosisClient(transport);
    assert.equal((await diagnosis.getRun(projectId, id)).state, 'queued');
    now += 120;
    assert.equal((await diagnosis.getRun(projectId, id)).state, 'running');
    now += 210;
    const report = await diagnosis.getRun(projectId, id);
    assert.equal(report.state, 'completed');
    assert.deepEqual(report.evidence, [evidence]);
    assert.ok(report.report?.digest.startsWith('sha256:'));
    assert.equal((await transport('/v1/projects/' + projectId + '/diagnosis/runs/mock-trace-diagnosis-owned')).status, 404);
    assert.equal((await post('runs/from-trace', {})).status, 404);
    assert.equal((await post('runs', { evidence: [evidence] }, 'run', 'wrong-project')).status, 403);

    const history = createFaultHistoryClient(transport);
    assert.deepEqual(await history.session(projectId, executionId), { session: null, messages: [] });
    const session = await history.ensureSession(projectId, executionId);
    assert.equal((await history.ensureSession(projectId, executionId)).id, session.id);
    assert.equal((await post('sessions', { executionId, runtimeSessionId: 'external' })).status, 403);
    async function ask(question: object, key: string, onText: (part: string) => void) {
      const response = await post('streams', question, key);
      assert.equal(response.status, 200);
      let sessionId: unknown;
      for await (const frame of readServerEvents(response, 'The diagnosis stream was interrupted.')) {
        const body = JSON.parse(frame.data);
        assert.notEqual(frame.event, 'error', JSON.stringify(body));
        if (frame.event === 'text') { assert.equal(typeof body.delta, 'string'); onText(body.delta); }
        if (frame.event === 'done') sessionId = body.sessionId;
      }
      assert.equal(typeof sessionId, 'string');
      return sessionId;
    }
    const question = { executionId, sessionId: session.id, message: 'What happened?', spanIds: [spanId] };
    const parts: string[] = [];
    assert.equal(await ask(question, 'ask', part => parts.push(part)), session.id);
    assert.ok(parts.length > 1);
    const replayed: string[] = [];
    await ask(question, 'ask', part => replayed.push(part));
    assert.deepEqual(replayed, parts);
    assert.equal((await post('streams', { ...question, message: 'different' }, 'ask')).status, 409);
    assert.equal((await post('streams', { ...question, spanIds: ['foreign-span'] }, 'bad-span')).status, 404);
    assert.equal((await post('streams', { ...question, sessionId: 'foreign-session' }, 'bad-session')).status, 404);
    await ask({ ...question, message: 'How can I verify it?' }, 'next', () => {});
    const stored = await history.session(projectId, executionId);
    assert.equal(stored.messages.length, 4);
    assert.deepEqual(stored.messages.map(message => message.role), ['user', 'assistant', 'user', 'assistant']);
    assert.equal(stored.messages[1].content, parts.join(''));
    assert.deepEqual(stored.messages[0].spanIds, [spanId]);

    assert.equal((await post('sessions', { executionId, action: 'new' })).status, 400);
    const created = await history.createSession(projectId, executionId, 'new-tab');
    assert.notEqual(created.id, session.id);
    assert.equal((await history.createSession(projectId, executionId, 'new-tab')).id, created.id);
    const latest = await history.session(projectId, executionId, undefined, { includeHistory: true });
    assert.equal(latest.session?.id, created.id);
    assert.deepEqual(latest.messages, []);
    assert.deepEqual(latest.sessions?.map(item => item.id), [created.id, session.id]);
    await ask({ ...question, sessionId: created.id, message: 'Independent second conversation' }, 'ask', () => {});
    const withSummaries = await history.session(projectId, executionId, undefined, {
      includeHistory: true, includeSummaries: true, sessionId: created.id,
    });
    assert.deepEqual(withSummaries.sessions?.map(({ id, title, messageCount }) => ({ id, title, messageCount })), [
      { id: created.id, title: 'Independent second conversation', messageCount: 2 },
      { id: session.id, title: 'What happened?', messageCount: 4 },
    ]);
    assert.ok(latest.sessions?.every(item => !Object.hasOwn(item, 'messageCount')));
    const historical = await history.session(projectId, executionId, undefined, { sessionId: session.id });
    assert.deepEqual(historical.messages, stored.messages);
    assert.equal((await history.session(projectId, executionId)).session?.id, session.id);
    assert.equal((await history.session(projectId, executionId, undefined, { sessionId: created.id })).messages[0].content, 'Independent second conversation');
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});


test('diagnosis execution REST returns one filtered page and total with authorized, bounded query parameters', async t => {
  const { createDiagnosisExecutionController } = await import('../../../../../apps/server/src/controllers/diagnosis/diagnosis-executions');
  const { createDiagnosisExecutionQueries } = await import('../../../../../packages/core/diagnosis/application/diagnosis-execution-queries');
  const owner = { projectId: 'p', workspaceId: 'p', principalId: 'owner', requestId: 'r' };
  let reads = 0; const queries: unknown[] = [];
  const service = createDiagnosisExecutionQueries({ records: {
    async executionIndexBatch(context) { assert.equal(context.principalId,'owner'); reads++; return {from:'1',to:'1',revision:'1',entries:[]}; },
    async acknowledgeExecutionIndex() { throw new Error('Unexpected index write'); },
  }, async analyzerKeys() { return ['fixture']; }, browser: { executionSets:{async append(){throw new Error('Unexpected append');}}, async listExecutions(context, query) { assert.equal(context.principalId, 'owner'); queries.push(query); return { items: [] }; },
    async getTraceListStatistics(_context, query) { queries.push(query); return { total: 700, failedCount: 0, avgLatencyMs: 0, toolErrorRate: 0 }; } } });
  const authorize = createProjectAccess(createBootstrapAccess({ projectId: 'p', token: 'diagnosis-pagination-token', principalId: 'owner' }));
  const controller = createDiagnosisExecutionController(service, authorize);
  const reporter = createErrorReporter({ log() {} });
  const server = createServer((req, res) => void controller(req, res, new URL(req.url!, 'http://test'), 'r').then(handled => { if (!handled) json(res, 404, {}); }).catch(error => {
    const captured = reporter.capture(error, { requestId: 'r', module: 'diagnosis' }); json(res, httpStatusForError(captured.category), captured.response);
  }));
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const path = 'http://127.0.0.1:' + address.port + '/v1/projects/p/diagnosis/executions';
  const response = await fetch(path + '?diagnosis=unreviewed&page=2&limit=10&agentName=agent&scope=subagent', { headers: { Authorization: 'Bearer diagnosis-pagination-token' } });
  assert.equal(response.status, 200); assert.deepEqual(await response.json(), { items: [], total: 700 }); assert.equal(reads, 1);
  assert.equal(queries.length, 2); assert.deepEqual(queries[0], queries[1]);
  const query = queries[0] as { page: number; limit: number; excludeExecutionIds?: string[]; excludeExecutionSets: {keys:string[];revision:string}; scope: string };
  assert.equal(query.page, 2); assert.equal(query.limit, 10); assert.equal(query.scope, 'subagent'); assert.equal(query.excludeExecutionIds,undefined); assert.equal(query.excludeExecutionSets.revision,'1'); assert.equal(query.excludeExecutionSets.keys.length,1);
  assert.equal((await fetch(path)).status, 401); assert.equal(reads, 1);
  for (const query of ['diagnosis=invalid', 'limit=0', 'page=0', 'page=2&cursor=bad']) {
    assert.equal((await fetch(path + '?' + query, { headers: { Authorization: 'Bearer diagnosis-pagination-token' } })).status, 400);
  }
  await service.list(owner, { limit: 10, diagnosis: 'all' }); assert.equal(reads, 1, 'The ordinary list must not read diagnosis state');
});


test('unreviewed REST cursors retain their first-page membership version across changes and service instances', async t => {
  const { createDiagnosisExecutionController } = await import('../../../../../apps/server/src/controllers/diagnosis/diagnosis-executions');
  const { createDiagnosisExecutionQueries } = await import('../../../../../packages/core/diagnosis/application/diagnosis-execution-queries');
  const { createClickHouseTraceBrowserIndex } = await import('../../../../../packages/core/observation/adapters/clickhouse-browser-index');
  const owner = { projectId: 'p', workspaceId: 'p', principalId: 'owner', requestId: 'r' };
  let revision = '0', reads = 0;
  const analyticalReads: { revision: string; aggregate: boolean }[] = [];
  const facts = ['01', '02'].map((id, index) => ({
    trace_key: id.repeat(16), execution_key: id.repeat(16), timestamp_ms: 200 - index * 100,
    page_value: 200 - index * 100, summary_revision: 'trace-revision', span_count:1,
    ownership: 'user', is_subagent: false, trace_status: 'success', score_status: 'success', anomaly: 'normal',
  }));
  const index = createClickHouseTraceBrowserIndex({
    async read(_context, work) { return work({ async query() { return []; } }); },
    async transaction() { throw new Error('Unexpected transaction'); },
  }, { async execute(sql, params = {}) {
    const aggregate = sql.includes('count() AS total');
    analyticalReads.push({ revision: params.set_revision, aggregate });
    const visible = params.set_revision === '0' ? facts : facts.slice(0, 1);
    if (aggregate) return JSON.stringify({ total: visible.length, failed: 0, avg_ms: 0, tools: 0, tool_errors: 0 });
    const anchor = /timestamp_ms < \{(p\d+):Float64\}/.exec(sql);
    return visible.filter(row => !anchor || row.timestamp_ms < Number(params[anchor[1]])).map(row => JSON.stringify(row)).join('\n');
  } }, context => context.principalId, {
    async current() { return { epoch: '1', generation: 'fixture' }; }, async isCurrent() { return true; },
  });
  const options = { records: {
    async executionIndexBatch() { reads++; return { from: revision, to: revision, revision, entries: [] }; },
    async acknowledgeExecutionIndex() { throw new Error('Unexpected acknowledgement'); },
  }, async analyzerKeys() { return ['fixture']; }, browser: {
    executionSets: index.executionSets, listExecutions: index.page, getTraceListStatistics: index.statistics,
  } };
  const service = createDiagnosisExecutionQueries(options);
  const controller = createDiagnosisExecutionController(service, createProjectAccess(createBootstrapAccess({
    projectId: 'p', token: 'diagnosis-cursor-token', principalId: 'owner',
  })));
  const reporter = createErrorReporter({ log() {} });
  const server = createServer((req, res) => void controller(req, res, new URL(req.url!, 'http://test'), 'r')
    .then(handled => { if (!handled) json(res, 404, {}); }).catch(error => {
      const captured = reporter.capture(error, { requestId: 'r', module: 'diagnosis' });
      json(res, httpStatusForError(captured.category), captured.response);
    }));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  async function request(cursor?: string, extra: Record<string, string> = {}, status = 200) {
    const query = new URLSearchParams({ diagnosis: 'unreviewed', limit: '1', ...(cursor && {cursor}), ...extra });
    const response = await fetch('http://127.0.0.1:' + address.port + '/v1/projects/p/diagnosis/executions?' + query, {
      headers: { Authorization: 'Bearer diagnosis-cursor-token' },
    });
    const body = await response.json(); assert.equal(response.status, status, JSON.stringify(body)); return body;
  }
  const first = await request(); assert.equal(first.total, 2); assert.ok(first.nextCursor);
  const before = await request(first.nextCursor); assert.equal(before.total, 2);
  assert.equal(before.items[0].executionId, facts[1].execution_key);
  revision = '1'; // A new diagnosis excludes the second execution from the latest set.
  const after = await request(first.nextCursor); assert.deepEqual(after, before);
  assert.equal(reads, 1, 'Cursor continuation must not fetch the latest membership version');
  const latest = await request(); assert.equal(latest.total, 1); assert.equal(reads, 2);
  assert.deepEqual(await request(first.nextCursor), before, 'An old cursor survives publication of newer membership');
  assert.deepEqual(JSON.parse(JSON.stringify(await createDiagnosisExecutionQueries(options).list(owner, {
    diagnosis: 'unreviewed', limit: 1, cursor: first.nextCursor,
  }))), before, 'The snapshot can be resumed by an independent service instance');
  assert.ok(analyticalReads.some(query => query.revision === '1'));
  assert.ok(analyticalReads.filter(query => query.revision === '0').some(query => query.aggregate));
  for (const extra of [{limit: '2'}, {agentName: 'changed'}, {diagnosis: 'all'}]) await request(first.nextCursor, extra, 400);
  const forged = JSON.parse(Buffer.from(first.nextCursor, 'base64url').toString('utf8')); forged.revision = '1';
  await request(Buffer.from(JSON.stringify(forged)).toString('base64url'), {}, 400);
  for (const cursor of ['bad', Buffer.from(JSON.stringify({...forged, revision: '-1'})).toString('base64url')])
    await request(cursor, {}, 400);
  await assert.rejects(createDiagnosisExecutionQueries(options).list({...owner,principalId:'other'}, {
    diagnosis:'unreviewed',limit:1,cursor:first.nextCursor,
  }), error => (error as {definition?:{code:string}}).definition?.code === 'OBSERVATION_CURSOR_INVALID');
});
