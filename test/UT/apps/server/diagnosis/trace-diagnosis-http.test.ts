import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createTraceDiagnosisController } from '../../../../../apps/server/src/controllers/diagnosis/trace-diagnosis';
import { createProjectAccess, json } from '../../../../../apps/server/src/http/shared/project-request';
import { createTraceDiagnosisMock, mockTraceDiagnosisRoutes } from '../../../../../packages/core/diagnosis/adapters/trace-diagnosis-mock';
import { createErrorReporter, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { createBootstrapAccess } from '../../../../../packages/core/project-auth/adapters/credentials/bootstrap-token';

test('diagnosis REST supports progress, report reuse, forced reruns, skills, workflow alignment and imported reports', async () => {
  const project = 'debug-project';
  const token = 'trace-diagnosis-local-token';
  let now = Date.parse('2026-11-28T12:00:00Z');
  const service = createTraceDiagnosisMock({ now: () => now, pendingMs: 100, runningMs: 200 });
  const authorize = createProjectAccess(createBootstrapAccess({ projectId: project, token, principalId: 'debug-user' }));
  const reporter = createErrorReporter({ log() {} });
  const controller = createTraceDiagnosisController(service, authorize, 256, mockTraceDiagnosisRoutes);
  const server = createServer((req, res) => {
    const requestId = 'debug-http-test';
    void controller(req, res, new URL(req.url ?? '/', 'http://local'), requestId).then(handled => {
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
  const base = 'http://127.0.0.1:' + address.port + '/v1/projects/';
  const auth = { Authorization: 'Bearer ' + token };
  const subject = 'mock-trace-diagnosis-execution';
  const debug = '/diagnosis/executions/' + subject + '/trace-diagnosis';
  const match = '/diagnosis/executions/' + subject + '/analyze-match';
  const importReport = '/diagnosis/runs/from-trace';
  const fixture = '/observation/observation-data?executionId=' + subject;
  const get = (path: string, projectId = project) => fetch(base + projectId + path, { headers: auth });
  const send = (path: string, body: object, key?: string) => fetch(base + project + path, {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
    body: JSON.stringify(body),
  });
  const remove = () => fetch(base + project + debug, { method: 'DELETE', headers: auth });

  try {
    assert.equal((await fetch(base + project + debug)).status, 401);
    assert.equal((await get(debug, 'other-project')).status, 403);
    assert.equal((await get('/observation/observation-data?executionId=actual-execution')).status, 404);
    assert.equal((await (await get(fixture)).json()).items[0].executionId, subject);
    assert.equal((await (await get('/observation/observation-data?taskId=mock-trace-diagnosis-task')).json()).items[0].executionId, subject);
    assert.deepEqual(await (await get('/diagnosis/sessions?executionId=' + subject)).json(), { session: null, messages: [] });
    assert.deepEqual(await (await get(debug)).json(), { row: null, report: null });
    assert.equal((await send(debug, { force: false })).status, 400);
    const invalid = await send(debug, { force: 'false' }, 'invalid');
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).request_id, 'debug-http-test');
    assert.equal((await send(debug, { force: false, padding: 'x'.repeat(300) }, 'too-big')).status, 413);

    const accepted = await send(debug, { force: false }, 'submit');
    assert.equal(accepted.status, 202);
    const first = await accepted.json();
    assert.equal(first.row.status, 'pending');
    assert.ok(first.progress.events.length);
    assert.equal((await (await send(debug, { force: false }, 'submit')).json()).row.id, first.row.id);
    assert.equal((await send(debug, { force: true }, 'submit')).status, 409);
    assert.equal((await remove()).status, 409);
    now += 100;
    assert.equal((await (await get(debug)).json()).row.status, 'running');

    const skillsUrl = debug + '/skills-analysis';
    const skills = await send(skillsUrl, { force: false }, 'submit');
    assert.equal(skills.status, 202);
    assert.notEqual((await skills.json()).row.id, first.row.id);
    assert.deepEqual(await (await get(match)).json(), { analyzed: false });
    const comparison = await (await send(match, { mode: 'compare' })).json();
    assert.equal(comparison.mode, 'compare');
    assert.ok(comparison.match);
    const trajectory = await (await send(match, { mode: 'dynamic' })).json();
    assert.equal(trajectory.usedSkillName, undefined);
    assert.equal((await (await get(match)).json()).mode, 'dynamic');

    now += 400;
    const completed = await (await get(debug)).json();
    assert.equal(completed.row.status, 'done');
    assert.equal(completed.report.executionId, subject);
    assert.equal(completed.report.stats.llmCallCount, 0);
    assert.ok(completed.report.findings.length);
    assert.ok((await (await get(skillsUrl)).json()).skillsAnalysis.keyActionResults.length);
    const cached = await send(debug, { force: false }, 'reuse');
    assert.equal(cached.status, 200);
    assert.equal((await cached.json()).cached, true);

    const imported = await send(importReport, { executionId: subject, generatedAt: completed.report.generatedAt });
    assert.equal(imported.status, 201);
    const { runId } = await imported.json();
    const detailUrl = '/diagnosis/runs/' + runId;
    const diagnosis = await (await get(detailUrl)).json();
    assert.equal(diagnosis.state, 'completed');
    assert.ok(diagnosis.report.digest && diagnosis.findings.length);
    assert.deepEqual(diagnosis.debugReport, completed.report);
    assert.deepEqual(diagnosis.debugProgress, completed.progress);
    assert.equal((await (await send(importReport, { executionId: subject, generatedAt: completed.report.generatedAt })).json()).runId, runId);

    const forced = await send(debug, { force: true }, 'replace');
    assert.equal(forced.status, 202);
    assert.notEqual((await forced.json()).row.id, first.row.id);
    assert.equal((await (await send(debug, { force: false }, 'submit')).json()).row.id, first.row.id);
    assert.equal((await send(importReport, { executionId: subject, generatedAt: completed.report.generatedAt })).status, 409);
    now += 400;
    assert.equal((await remove()).status, 204);
    assert.deepEqual(await (await get(debug)).json(), { row: null, report: null });
    const afterDelete = await get(detailUrl);
    assert.equal(afterDelete.status, 200);
    const frozen = await afterDelete.json();
    assert.deepEqual(frozen.debugReport, completed.report);
    assert.deepEqual(frozen.debugProgress, completed.progress);
    assert.equal((await get(detailUrl, 'other-project')).status, 403);
    assert.equal((await send(debug, { force: false }, 'submit')).status, 409);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('diagnosis Mock isolates project and principal state for the same execution ID', async () => {
  const service = createTraceDiagnosisMock({ pendingMs: 0, runningMs: 0 });
  const context = { workspaceId: 'workspace-a', projectId: 'a', principalId: 'alice', requestId: 'request-1' };
  const otherPrincipal = { ...context, principalId: 'bob' };
  const otherProject = { ...context, projectId: 'b', workspaceId: 'workspace-b' };
  await service.submitDebug(context, 'execution-1', { force: false, key: 'once' });
  assert.ok((await service.getDebug(context, 'execution-1')).report);
  assert.equal((await service.getDebug(otherPrincipal, 'execution-1')).row, null);
  assert.equal((await service.getDebug(otherProject, 'execution-1')).row, null);
  await service.runAnalysisMatch(context, 'execution-1', 'compare');
  assert.deepEqual(await service.getAnalysisMatch(otherPrincipal, 'execution-1'), { analyzed: false });
  await service.deleteDebug(otherPrincipal, 'execution-1');
  assert.ok((await service.getDebug(context, 'execution-1')).row);
});
