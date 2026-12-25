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
    const { sessions } = await call('/optimization/skill-sessions?kind=workbench');
    assert.equal(sessions.length, 2);
    const repairFixture = sessions.find((item: { id: string }) => item.id === workbenchMockIds.session + 'static-repair');
    assert.equal(repairFixture.workVersion, 2);
    const sessionPath = '/optimization/skill-workbench/sessions/' + sessions[0].id;
    const { session } = await call(sessionPath, 'PATCH', { activeView: 'evaluation' });
    assert.equal(session.activeView, 'evaluation');
    assert.ok(session.files['SKILL.md']);
    const skillPath = '/evaluation/skill-workbench/skills/' + session.skillName;
    const staticPath = skillPath + '/versions/' + session.workVersion + '/evaluations';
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
    assert.equal((await call(sessionPath)).session.tasks[0].status, 'completed');

    const { dataset } = await call(skillPath + '/trigger-datasets', 'POST', {}, 'trigger-one', 201);
    const stored = await call('/evaluation/datasets/' + dataset.id + '?revision=' + dataset.revision);
    assert.equal(stored.digest, dataset.digest);
    assert.deepEqual(stored.cases.map((item: { values: { should_trigger: boolean } }) => item.values.should_trigger), [true, false]);
    const experimentsPath = skillPath + '/experiments';
    const { executionTargets } = await call(experimentsPath + '?version=' + session.workVersion);
    const target = executionTargets[0];
    const draft = {
      version: session.workVersion, sessionId: session.id, preset: 'trigger', traceSource: 'generate', name: 'Test',
      dataset: { id: dataset.id, revision: dataset.revision, digest: dataset.digest }, model: target.models[0],
      executionTarget: target.key, caseIds: stored.cases.map((item: { id: string }) => item.id),
    };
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
    const reused = await call(experimentsPath + '?version=' + session.workVersion + '&reuseFromExperimentId=' + created.experiment.id);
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
      version: session.workVersion, sessionId: session.id, preset: 'use-case', traceSource: 'existing',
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
      version: session.workVersion, sessionId: session.id, preset: 'use-case', traceSource: 'existing',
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
      taskName: 'Compare task', taskDescription: 'Pinned Trace', skillName: session.skillName, versionA: 1, versionB: 2,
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
      taskName: 'Compare without description', taskDescription: '', skillName: session.skillName, versionA: null, versionB: 2,
      evaluators: [{ key: 'workbench-mock-evaluator', version: '1' }], autoEval: false,
      source: { kind: 'trace', traces: [{ traceId: observed.traceId, revision: observed.revision }] },
    }, 'gray-task-no-description', 201);
    assert.equal(grayWithoutDescription.taskName, 'Compare without description');


    const repairSessionPath = '/optimization/skill-workbench/sessions/' + repairFixture.id;
    const repairStatic = skillPath + '/versions/2/evaluations';
    const repairPath = repairSessionPath + '/optimization';
    assert.equal((await call(repairStatic)).gate.state, 'not_started');
    await call(repairStatic, 'POST', { formalAsset: true }, 'static-blocked', 202);
    clock += 300;
    const blocked = await call(repairStatic);
    assert.equal(blocked.gate.state, 'blocked');
    assert.equal(blocked.gate.highIssueCount, 1);
    assert.equal(blocked.evaluation.issues[0].severity, 'high');
    const command = { action: 'repair-static-quality', staticEvaluationId: blocked.evaluation.id };
    await call(repairPath, 'POST', command, undefined, 400);
    await call(repairPath, 'POST', { ...command, extraneous: true }, 'repair-extra', 400);
    await call(repairPath, 'POST', command, 'repair-unsigned', 401, 'demo', false);
    await call(repairPath, 'POST', command, 'repair-foreign', 403, 'other');
    await call(sessionPath + '/optimization', 'POST', command, 'repair-other', 409);
    const repair = await call(repairPath, 'POST', command, 'repair-one', 202);
    assert.equal(repair.task.status, 'running');
    assert.equal(repair.session.optSessionId, repair.optSessionId);
    const replay = await call(repairPath, 'POST', command, 'repair-one', 202);
    assert.equal(replay.reused, true);
    assert.equal(replay.optSessionId, repair.optSessionId);
    assert.equal((await call(repairPath)).optimization.id, repair.optSessionId);
    const optimizationPath = '/optimization/skill-opt';
    assert.equal((await call(optimizationPath + '/sessions/' + repair.optSessionId)).session.iterations.length, 0);
    assert.equal((await call(optimizationPath + '/plan?sessionId=' + repair.optSessionId)).plan.status, 'running');
    const candidatesPath = '/optimization/skill-workbench/skills/' + session.skillName + '/optimizations?version=2';
    assert.equal((await call(candidatesPath)).records[0].status, 'optimizing');
    clock += 300;
    assert.equal((await call(candidatesPath)).records[0].status, 'retesting');
    clock += 300;
    const candidate = (await call(candidatesPath)).records[0];
    assert.equal(candidate.status, 'retest_passed');
    assert.equal(candidate.hasRetestableSource, true);
    assert.ok(candidate.diff.some((file: { path: string; before: string; after: string }) =>
      file.path === 'SKILL.md' && file.before !== file.after));
    assert.ok((await call(optimizationPath + '/sessions/' + repair.optSessionId)).session.iterations[0].files['SKILL.md']);
    const { plan } = await call(optimizationPath + '/plan?sessionId=' + repair.optSessionId);
    assert.equal(plan.status, 'applied');
    assert.equal(plan.items[0].id, blocked.evaluation.issues[0].id);
    assert.equal((await call(repairSessionPath)).session.tasks.find((item: { id: string }) => item.id === repair.task.id).status, 'completed');
    await call(repairPath, 'POST', { ...command, staticEvaluationId: 'updated' }, 'repair-one', 409);
    const { sessions: repairs } = await call('/optimization/skill-sessions?kind=opt&skillName=' + session.skillName + '&baseVersion=2');
    assert.equal(repairs[0].id, repair.optSessionId);
    const issuePath = '/optimization/skill-library/' + session.skillName + '/optimization-points?version=2';
    assert.equal((await call(issuePath)).issues[0].id, blocked.evaluation.issues[0].id);
    const candidatePath = candidatesPath.split('?')[0] + '/' + candidate.id;
    await call(candidatePath + '/retest', 'POST', { extraneous: true }, undefined, 400);
    const retest = await call(candidatePath + '/retest', 'POST');
    assert.equal(retest.passed, true);
    assert.ok(retest.candidateScore > retest.sourceScore);
    assert.equal((await call(candidatePath + '/abandon', 'POST', {})).record.status, 'abandoned');
    await call(candidatePath + '/retest', 'POST', {}, undefined, 409);
    await call(repairPath, 'GET', undefined, undefined, 404);
    await call(repairStatic, 'POST', { formalAsset: true, force: true }, 'static-blocked-rerun', 202);
    await call(repairPath, 'POST', command, 'repair-stale-version', 409);

    await call('/evaluation/experiments/real-experiment/report', 'GET', undefined, undefined, 404);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
