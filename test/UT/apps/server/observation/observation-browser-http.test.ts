import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createObservationBrowserController } from '../../../../../apps/server/src/controllers/observation/observation-browser';
import { createProjectAccess, json } from '../../../../../apps/server/src/http/shared/project-request';
import { createErrorReporter, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { createTraceTagMock } from '../../../../../packages/core/observation/adapters/trace-tags-mock';
import { createObservationBrowserMock } from '../../../../../packages/core/observation/adapters/observation-browser-mock';
import { createBootstrapAccess } from '../../../../../packages/core/project-auth/adapters/credentials/bootstrap-token';

test('routes filter, paginate, edit and remove sample records; fleet reads reflect the same records', async () => {
  const projectId = 'browser-test';
  const token = 'browser-mock-token';
  const traceId = '8e'.repeat(16);
  const now = new Date('2026-11-28T08:00:00Z');
  const timestamp = new Date(+now - 20_000).toISOString();
  const trace = { id: traceId, traceId, revision: 'latest', spanCount: 2, name: 'Imported control trace',
    status: 'success' as const, timestamp, startedAt: timestamp };
  const observation = { async listTraces() { return { items: [trace] }; } };
  const traceTags = createTraceTagMock({ findExecution: async (_context, id) => id === traceId ? trace : undefined });
  const tagContext = { projectId, workspaceId: projectId, principalId: 'test-operator', requestId: 'test-setup' };
  const firstTag = await traceTags.createTag(tagContext, { name: 'v1', kind: 'version', description: null, color: '#abcdef' });
  const secondTag = await traceTags.createTag(tagContext, { name: 'v2', kind: 'version', description: null, color: '#abcdef' });
  await traceTags.addExecutionTags(tagContext, traceId, [firstTag.id, secondTag.id]);
  const app = createObservationBrowserMock({ observation, traceTags, now: () => +now });
  const controller = createObservationBrowserController(app, createProjectAccess(createBootstrapAccess({
    projectId, token, principalId: 'test-operator',
  })), 4096);
  const reporter = createErrorReporter({ log() {} });
  const server = createServer((req, res) => {
    const requestId = 'observed-request';
    void controller(req, res, new URL(req.url ?? '/', 'http://localhost'), requestId).then(handled => {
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
  const base = 'http://127.0.0.1:' + address.port + '/v1/projects/' + projectId + '/observation';
  async function request(resource: string, expected = 200, method = 'GET', body?: unknown) {
    const response = await fetch(base + resource, { method, headers: { Authorization: 'Bearer ' + token,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    return data;
  }
  try {
    const before = await request('/observation-data?fields=light&limit=1');
    assert.equal(before.items.length, 1);
    assert.ok(before.nextCursor);
    const second = await request('/observation-data?fields=light&limit=1&cursor=' + encodeURIComponent(before.nextCursor));
    assert.notEqual(second.items[0].executionId, before.items[0].executionId);
    const numbered = await request('/observation-data?fields=light&limit=1&page=2');
    assert.deepEqual(numbered.items, second.items);
    assert.equal((await request('/observation-data?limit=1&page=0', 400)).code, 'OBSERVATION_FILTER_INVALID');
    assert.equal((await request('/observation-data?limit=1&page=2&cursor=' + encodeURIComponent(before.nextCursor), 400)).code,
      'OBSERVATION_FILTER_INVALID');
    assert.equal((await request('/observation-data?fields=light&limit=1&query=change&cursor=' + encodeURIComponent(before.nextCursor), 400)).code,
      'OBSERVATION_CURSOR_INVALID');
    const filters = JSON.stringify([{ column: 'toolCallErrorCount', operator: '>', value: 0 }]);
    const badRun = (await request('/observation-data?filters=' + encodeURIComponent(filters))).items[0];
    assert.equal(badRun.executionId, 'mock-trace-diagnosis-execution');
    assert.ok(badRun.output);
    const scopedAgents = new URLSearchParams({ scope: 'main' });
    scopedAgents.append('agentNames', 'different-agent');
    scopedAgents.append('agentNames', badRun.agentName);
    scopedAgents.append('agentHarnesses', badRun.framework ?? badRun.platform ?? '');
    assert.deepEqual((await request('/observation-data?' + scopedAgents)).items.map((row: { executionId: string }) => row.executionId),
      [badRun.executionId, 'mock-observation-reviewed']);
    scopedAgents.set('agentHarnesses', 'different-harness');
    assert.equal((await request('/observation-data?' + scopedAgents)).items.length, 0);
    assert.equal((await request('/observation-data?agentHarnesses=', 400)).code, 'OBSERVATION_FILTER_INVALID');
    assert.equal((await request('/observation-data?fields=light&executionId=' + badRun.executionId)).items[0].output, undefined);
    assert.equal((await request('/observation-data?view=experiment&traceId=' + traceId)).items[0].traceRevision, 'latest');
    assert.equal((await request('/observation-data?timeFrom=2027-01-01T00:00:00Z')).items.length, 0);

    const facet = '/observation-data?facet=values&column=';
    assert.deepEqual(await request(facet + 'skill&scope=all&limit=1'), { values: [{ value: 'sample-review', count: 3 }] });
    assert.deepEqual(await request(facet + 'subagentType&scope=all'), { values: [{ value: 'worker', count: 1 }] });
    assert.deepEqual(await request(facet + 'model&scope=all'), { values: [{ value: 'mock-observation-model', count: 2 }] });
    assert.deepEqual(await request(facet + 'subagentType&scope=main'), { values: [] });
    assert.equal((await request(facet + 'user', 400)).code, 'OBSERVATION_FILTER_INVALID');

    await request('/data', 200, 'PATCH', { executionId: badRun.executionId, label: 'Needs review' });
    assert.equal((await request('/observation-data?executionId=' + badRun.executionId)).items[0].label, 'Needs review');
    assert.equal((await request('/data', 200, 'DELETE', { executionId: badRun.executionId })).count, 1);
    assert.equal((await request('/observation-data?executionId=' + badRun.executionId)).items.length, 0);
    await request('/data', 404, 'DELETE', { executionId: traceId });
    const versions = await request('/version-analysis/compare');
    assert.equal(versions.summary.versionTagCount, 2);
    assert.equal(versions.summary.traceCount, 1);
    assert.equal(versions.summary.avgTokens, null);
    const question = versions.questions[0].key;
    assert.equal((await request('/version-analysis/tags/' + firstTag.id + '/traces?questionKey=' + encodeURIComponent(question))).traces[0].traceId, traceId);
    assert.equal((await request('/observation-data?tagIds=' + firstTag.id)).items[0].traceId, traceId);
    assert.equal((await request('/task-insight?range=all', 404)).code, 'ROUTE_NOT_FOUND');
    const agents = await request('/agents?agentType=main&sort=nameAsc');
    const agent = agents.items.find((item: { name: string }) => item.name === 'Mock Agent');
    assert.ok(agent);
    assert.ok((await request('/dashboard/stats?agentOwnership=user')).health.totalAgents >= 1);
    assert.ok((await request('/fleet/trends?window=1w')).kpi.current.traces >= 1);
    assert.ok((await request('/fleet/breakdowns?window=1d')).performance.latHist.length);
    assert.equal((await request('/fleet/reliability?window=1d&agent=Mock+Agent')).kpi.faultTraces, 0);
    assert.equal((await request('/fleet/agent?window=1d&name=Mock+Agent')).found, true);
    assert.equal((await request('/task-stats?taskId=mock-observation-reviewed-task')).tokens, 280);
    assert.equal((await request('/agents/' + agent.id, 200, 'DELETE')).deletedTraces, 1);
    assert.equal((await request('/task-stats?taskId=mock-observation-reviewed-task')).found, false);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
