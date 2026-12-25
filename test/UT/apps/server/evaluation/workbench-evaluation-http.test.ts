import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createWorkbenchEvaluationController } from '../../../../../apps/server/src/controllers/evaluation/workbench-evaluation';
import { createProjectAccess, json } from '../../../../../apps/server/src/http/shared/project-request';
import { createWorkbenchEvaluationMock, workbenchMockIds, workbenchMockSkillName } from '../../../../../packages/core/evaluation/adapters/workbench-evaluation-mock';
import { createErrorReporter, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { createBootstrapAccess } from '../../../../../packages/core/project-auth/adapters/credentials/bootstrap-token';

test('workbench mock uses existing browser contracts and shared resource routes', async () => {
  let clock = 1_000_000;
  const token = 'workbench-unit-token';
  const authorize = createProjectAccess(createBootstrapAccess({ projectId: 'demo', token, principalId: 'tester' }));
  const controller = createWorkbenchEvaluationController(createWorkbenchEvaluationMock({ now: () => clock, delayMs: 300 }), authorize,
    4 * 1024 ** 2, { ids: workbenchMockIds, skillName: workbenchMockSkillName });
  const reporter = createErrorReporter({ log() {} });
  const server = createServer((req, res) => {
    const requestId = 'test-request';
    void controller(req, res, new URL(req.url ?? '/', 'http://local'), requestId).then(matched => {
      if (!matched) json(res, 404, { code: 'ROUTE_NOT_FOUND' });
    }).catch(error => {
      const { category, response } = reporter.capture(error, { requestId, module: 'workbench', instanceId: 'test' });
      json(res, httpStatusForError(category), response);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port + '/v1/projects/';
  async function call(path: string, method = 'GET', body?: object, key?: string, expected = 200, project = 'demo', signed = true) {
    const response = await fetch(base + project + path, {
      method, headers: {
        ...(signed ? { Authorization: 'Bearer ' + token } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(key ? { 'Idempotency-Key': key } : {}),
      }, body: body && JSON.stringify(body),
    });
    assert.equal(response.status, expected, path + ' ' + await response.clone().text());
    return response.json();
  }

  try {
    const removed = '/optimization/skill-workbench/sessions';
    await call('/optimization/skill-sessions?kind=workbench', 'GET', undefined, undefined, 404);
    await call(removed, 'POST', { title: 'Old workspace' }, undefined, 404);
    await call(removed + '/old', 'GET', undefined, undefined, 404);
    await call(removed + '/old/upload', 'POST', {}, undefined, 404);
    await call(removed + '/old/optimization', 'POST', { action: 'repair-static-quality' }, undefined, 404);
    const skillPath = '/evaluation/skill-workbench/skills/' + workbenchMockSkillName;
    const staticPath = skillPath + '/versions/1/evaluations';
    await call(staticPath + '?sessionId=old', 'GET', undefined, undefined, 400);
    await call(staticPath, 'POST', { formalAsset: false, sessionId: 'old' }, 'draft', 400);
    await call(staticPath, 'GET', undefined, undefined, 401, 'demo', false);
    await call(staticPath, 'GET', undefined, undefined, 403, 'other');
    assert.equal((await call(staticPath)).gate.state, 'not_started');
    const accepted = await call(staticPath, 'POST', { formalAsset: true }, 'static-one', 202);
    assert.equal(accepted.kind, 'running');
    const duplicate = await call(staticPath, 'POST', { formalAsset: true }, 'static-one', 202);
    assert.equal(accepted.task.id, duplicate.task.id);
    const conflict = await call(staticPath, 'POST', { formalAsset: true, force: true }, 'static-one', 409);
    assert.equal(conflict.request_id, 'test-request');
    assert.ok(conflict.error_id && conflict.code);
    clock += 300;
    const completed = await call(staticPath);
    assert.equal(completed.gate.state, 'passed');
    assert.ok(completed.evaluation.scores.scores);

    const { dataset } = await call(skillPath + '/trigger-datasets', 'POST', {}, 'trigger-one', 201);
    const stored = await call('/evaluation/datasets/' + dataset.id + '?revision=' + dataset.revision);
    assert.equal(stored.digest, dataset.digest);
    const triggers = skillPath + '/trigger-datasets';
    const named = await call(triggers, 'POST', { datasetName: '  物流异常回归  ' }, 'named', 201);
    assert.equal(named.dataset.name, '物流异常回归');
    assert.equal((await call('/evaluation/datasets/' + named.dataset.id)).name, '物流异常回归');
    assert.equal((await call(triggers, 'POST', { datasetName: '物流异常回归' }, 'named', 201)).dataset.id, named.dataset.id);
    await call(triggers, 'POST', { datasetName: '另一个名字' }, 'named', 409);
    const versioned = await call(triggers, 'POST', { skillVersion: 2 }, 'pinned-version', 201);
    assert.deepEqual((await call('/evaluation/datasets/' + versioned.dataset.id)).tags, ['skill-trigger', 'skill-version:2']);
    await call(triggers, 'POST', { skillVersion: 1 }, 'pinned-version', 409);
    await call(triggers, 'POST', { skillVersion: 3 }, 'missing-version', 404);
    await call(triggers, 'POST', { skillVersion: 0 }, 'no-version', 400);
    await call(triggers, 'POST', { skillVersion: '2' }, 'not-number', 400);
    await call(triggers, 'POST', { datasetName: ' ' }, 'blank-name', 400);
    await call(triggers, 'POST', { datasetName: 'x'.repeat(51) }, 'long-name', 400);
    assert.deepEqual(stored.cases.map((item: { values: { should_trigger: boolean } }) => item.values.should_trigger), [true, false]);
    const experimentsPath = skillPath + '/experiments';
    const { executionTargets } = await call(experimentsPath + '?version=1');
    const target = executionTargets[0];
    const draft = {
      version: 1, preset: 'trigger', traceSource: 'generate', name: 'Test',
      dataset: { id: dataset.id, revision: dataset.revision, digest: dataset.digest }, model: target.models[0],
      executionTarget: target.key, caseIds: stored.cases.map((item: { id: string }) => item.id),
    };
    await call(experimentsPath, 'POST', { ...draft, sessionId: 'old' }, 'create-draft', 400);
    const created = await call(experimentsPath, 'POST', draft, 'create-one', 201);
    assert.deepEqual(created.selectedCaseIds, draft.caseIds);
    const taskPath = '/diagnosis/grayscale-tasks/' + created.grayscaleTaskId;
    const experimentPath = '/evaluation/experiments/' + created.experiment.id;
    await call(taskPath, 'POST', { action: 'start', caseIds: draft.caseIds }, 'start-one', 202);
    assert.equal((await call(experimentPath + '/report')).job.state, 'running');
    clock += 300;
    const report = await call(experimentPath + '/report');
    assert.equal(report.job.state, 'completed');
    assert.equal(report.results.length, 2);
    assert.equal((await call(experimentPath)).cases.length, 2);
    const reused = await call(experimentsPath + '?version=1&reuseFromExperimentId=' + created.experiment.id);
    assert.equal(reused.reusableDraft.dataset.digest, dataset.digest);
    assert.equal(reused.experiments[0].status, 'completed');
    const loadedTask = await call(taskPath);
    assert.equal(loadedTask.caseStatesJson[draft.caseIds[0]].a.status, 'pass');
    await call(taskPath, 'POST', {
      action: 'retry-execution', caseId: draft.caseIds[0], side: 'a', runIndex: 1,
    }, 'retry-one', 202);
    assert.equal((await call(taskPath)).caseStatesJson[draft.caseIds[1]].a.status, 'pass');
    clock += 300;
    assert.equal((await call(experimentPath + '/report')).results.length, 2);

    const selectedTrace = {
      caseId: 'trace-1', traceId: 'trace-1', revision: 'rev-1', spanId: 'span-1',
      referenceOutput: 'Expected order status\nsecond line',
    };
    const existing = await call(experimentsPath, 'POST', {
      version: 1, preset: 'use-case', traceSource: 'existing',
      evidence: [selectedTrace], watchMode: true,
    }, 'create-from-trace', 201);
    assert.equal(existing.grayscaleTaskId, undefined);
    const scorePath = '/evaluation/experiments/' + existing.experiment.id;
    await call(scorePath + '/runs', 'POST', undefined, 'score-trace', 202);
    clock += 300;
    const scored = await call(scorePath + '/report');
    assert.equal(scored.results[0].traceId, selectedTrace.traceId);
    assert.equal(scored.experiment.plan.evidence[0].revision, selectedTrace.revision);
    assert.equal(scored.experiment.plan.evidence[0].referenceOutput, selectedTrace.referenceOutput);
    await call(experimentsPath, 'POST', {
      version: 1, preset: 'use-case', traceSource: 'existing',
      evidence: [{ ...selectedTrace, referenceOutput: 'not\0text' }],
    }, 'invalid-reference', 400);
    assert.equal((await call(scorePath)).watchMode, true);
    assert.equal((await call('/evaluation/datasets/' + scored.experiment.plan.dataset.id)).caseCount, 1);

    const copy = await call(scorePath + '/copies', 'POST', undefined, 'copy-trace', 202);
    assert.notEqual(copy.id, existing.experiment.id);
    const copied = await call('/evaluation/experiments/' + copy.id + '/report');
    assert.equal(copied.experiment.plan.evidence[0].traceId, selectedTrace.traceId);

    const watchPath = '/evaluation/experiments/' + copy.id;
    assert.equal((await call(watchPath)).watchMode, true);
    await call(watchPath, 'PATCH', { watchMode: true }, undefined, 400);
    assert.equal((await call(watchPath, 'PATCH', { watchMode: false })).watchMode, false);
    assert.equal((await call(watchPath, 'PATCH', { name: 'Stopped copy' })).name, 'Stopped copy');
    clock += 3_000;
    const afterWatch = await call(scorePath + '/report');
    assert.equal(afterWatch.results.length, 2);
    assert.equal(afterWatch.job.totalCases, 2);
    assert.equal(afterWatch.job.completedCases, 2);
    assert.equal(afterWatch.experiment.plan.evidence[0].revision, selectedTrace.revision);
    const observed = afterWatch.experiment.plan.evidence[1];
    assert.match(observed.traceId, /^[0-9a-f]{32}$/);
    const tracePath = '/observation/traces/' + observed.traceId;
    const trace = await call(tracePath);
    assert.equal(trace.traceId, observed.traceId);
    assert.equal(trace.revision, observed.revision);
    assert.equal(trace.spans[0].spanId, observed.spanId);
    await call(tracePath, 'GET', undefined, undefined, 403, 'other');
    const unknownWatchTrace = '/observation/traces/' + workbenchMockIds.watchTrace + 'a'.repeat(16);
    assert.equal((await call(unknownWatchTrace, 'GET', undefined, undefined, 404)).code, 'ROUTE_NOT_FOUND');
    assert.equal((await call('/evaluation/datasets/' + afterWatch.experiment.plan.dataset.id)).caseCount, 2);
    assert.equal((await call(scorePath + '/report')).results.length, 2);
    assert.equal((await call(watchPath + '/report')).results.length, 1);
    assert.equal((await call(watchPath)).watchMode, false);
    const rescanned = await call(scorePath + '/rescan', 'POST', undefined, 'rescan-trace');
    assert.deepEqual(rescanned, { added: 0, reused: 1 });
    const newCase = { ...observed, caseId: selectedTrace.caseId, referenceOutput: 'Reviewed expected output' };
    const appended = await call(watchPath + '/cases', 'POST', { cases: [newCase] }, 'append-observed', 201);
    assert.deepEqual(appended, { added: 1, reused: 0, evaluating: true });
    assert.deepEqual(await call(watchPath + '/cases', 'POST', { cases: [newCase] }, 'append-observed', 201), appended);
    clock += 300;
    const managed = await call(watchPath);
    const extra = managed.cases.find((row: { id: string }) => row.id.startsWith('appended-'));
    assert.equal(extra.expectedOutput, 'Reviewed expected output');
    assert.equal(extra.actualOutput, 'Delivered');
    const result = managed.results.find((row: { caseId: string }) => row.caseId === extra.id);
    const retry = await call(watchPath + '/results/' + encodeURIComponent(result.id) + '/retry', 'POST', undefined, 'retry-result', 202);
    assert.equal(retry.state, 'queued');
    assert.equal((await call(watchPath)).results.find((item: { id: string }) => item.id === result.id).status, 'unscored');
    clock += 300;
    assert.equal((await call(watchPath)).results.find((item: { id: string }) => item.id === result.id).status, 'scored');
    const deleting = await call(scorePath + '/copies', 'POST', undefined, 'delete-demo', 202);
    const deletingPath = '/evaluation/experiments/' + deleting.id;
    const deletion = await call(deletingPath, 'DELETE');
    assert.equal(deletion.cancellationPending, true);
    const cancellations = '/evaluation/experiments/cancellations';
    assert.equal((await call(cancellations)).items[0].experimentId, deleting.id);
    clock += 300;
    assert.deepEqual((await call(cancellations)).items, []);
    await call(deletingPath, 'GET', undefined, undefined, 404);
    await call('/evaluation/experiments/ordinary-experiment', 'PATCH', { watchMode: false }, undefined, 404);

    const gray = await call('/diagnosis/grayscale-tasks', 'POST', {
      taskName: 'Compare task', taskDescription: 'Pinned Trace', skillName: workbenchMockSkillName, versionA: 1, versionB: 2,
      evaluators: [{ key: 'workbench-mock-evaluator', version: '1' }], autoEval: false,
      source: { kind: 'trace', traces: [{ traceId: observed.traceId, revision: observed.revision }] },
    }, 'new-gray-task', 201);
    const taskList = await call('/diagnosis/debug-tasks?kind=grayscale');
    assert.equal(taskList.items[0].id, gray.id);
    assert.equal(taskList.items[0].configJson.taskDescription, 'Pinned Trace');
    const grayPath = '/diagnosis/grayscale-tasks/' + gray.id;
    assert.equal((await call(grayPath)).caseStatesJson[observed.traceId].a.status, 'pending');
    await call(grayPath, 'POST', { action: 'start', caseIds: [observed.traceId] }, 'gray-start', 202);
    clock += 300;
    assert.equal((await call(grayPath)).caseStatesJson[observed.traceId].b.status, 'executed');
    await call(grayPath, 'POST', { action: 'evaluate', caseIds: [observed.traceId] }, 'gray-evaluate', 202);
    clock += 300;
    const graded = await call(grayPath);
    assert.equal(graded.caseStatesJson[observed.traceId].a.status, 'pass');
    assert.equal(graded.caseStatesJson[observed.traceId].b.output, 'Delivered');

    const grayWithoutDescription = await call('/diagnosis/grayscale-tasks', 'POST', {
      taskName: 'Compare without description', taskDescription: '', skillName: workbenchMockSkillName, versionA: null, versionB: 2,
      evaluators: [{ key: 'workbench-mock-evaluator', version: '1' }], autoEval: false,
      source: { kind: 'trace', traces: [{ traceId: observed.traceId, revision: observed.revision }] },
    }, 'gray-task-no-description', 201);
    assert.equal(grayWithoutDescription.taskName, 'Compare without description');

    const blockedStatic = skillPath + '/versions/2/evaluations';
    assert.equal((await call(blockedStatic)).gate.state, 'not_started');
    await call(blockedStatic, 'POST', { formalAsset: true }, 'static-blocked', 202);
    clock += 300;
    const blocked = await call(blockedStatic);
    assert.equal(blocked.gate.state, 'blocked');
    assert.equal(blocked.gate.highIssueCount, 1);
    assert.equal(blocked.evaluation.issues[0].severity, 'high');
    await call(blockedStatic, 'POST', { formalAsset: true, force: true }, 'static-blocked-rerun', 202);

    await call('/evaluation/experiments/real-experiment/report', 'GET', undefined, undefined, 404);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
