import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createExperimentFeedbackController } from '../../../../../apps/server/src/controllers/evaluation/experiment-feedback';
import { createTrajectoryExperimentController } from '../../../../../apps/server/src/controllers/evaluation/trajectory-evaluation';
import { createWorkbenchEvaluationController } from '../../../../../apps/server/src/controllers/evaluation/workbench-evaluation';
import { createProjectAccess, json } from '../../../../../apps/server/src/http/shared/project-request';
import { createExperimentFeedbackMock } from '../../../../../packages/core/evaluation/adapters/experiment-feedback-mock';
import { createTrajectoryExperimentMock, isTrajectoryExperimentMockId } from '../../../../../packages/core/evaluation/adapters/trajectory-experiment-mock';
import { createWorkbenchEvaluationMock, workbenchMockIds, workbenchMockSkillName } from '../../../../../packages/core/evaluation/adapters/workbench-evaluation-mock';
import { createErrorReporter, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { createBootstrapAccess } from '../../../../../packages/core/project-auth/adapters/credentials/bootstrap-token';

test('experiment feedback uses owned case and result IDs, persists in the management view and preserves machine scores', async () => {
  let clock = 1_000_000;
  const workbench = createWorkbenchEvaluationMock({ now: () => clock, delayMs: 300 });
  const trajectory = createTrajectoryExperimentMock({ now: () => clock, pendingMs: 10, runningMs: 20 });
  const authorize = createProjectAccess(createBootstrapAccess({
    projectId: 'demo', token: 'feedback-unit-token', principalId: 'tester',
  }));
  const feedback = createExperimentFeedbackMock((context, id, caseId) => isTrajectoryExperimentMockId(id)
    ? trajectory.readCases(context, id, caseId) : workbench.experimentCases(context, id, caseId));
  const feedbackController = createExperimentFeedbackController(feedback, authorize, 1024,
    id => id.startsWith(workbenchMockIds.experiment) || isTrajectoryExperimentMockId(id));
  const trajectoryController = createTrajectoryExperimentController(trajectory, authorize, 16 * 1024, {
    matchesId: isTrajectoryExperimentMockId, readDataset: trajectory.readDataset,
  }, feedback);
  const workbenchController = createWorkbenchEvaluationController(workbench, authorize, 16 * 1024, {
    ids: workbenchMockIds, skillName: workbenchMockSkillName,
  }, feedback);
  const reporter = createErrorReporter({ log() {} });
  const server = createServer((req, res) => {
    const requestId = 'test-request';
    const url = new URL(req.url ?? '/', 'http://local');
    void (async () => {
      if (await feedbackController(req, res, url, requestId)) return;
      if (await workbenchController(req, res, url, requestId)) return;
      if (await trajectoryController(req, res, url, requestId)) return;
      json(res, 404, { code: 'ROUTE_NOT_FOUND' });
    })().catch(error => {
      const { category, response } = reporter.capture(error, { requestId, module: 'evaluation', instanceId: 'test' });
      json(res, httpStatusForError(category), response);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  async function call(path: string, expect = 200, method = 'GET', body?: object, project = 'demo', auth = true) {
    const response = await fetch('http://127.0.0.1:' + address.port + '/v1/projects/' + project + path, {
      method, headers: {
        ...(auth ? { Authorization: 'Bearer feedback-unit-token' } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        'Idempotency-Key': 'test-feedback-' + method,
      }, body: body && JSON.stringify(body),
    });
    assert.equal(response.status, expect, path + ' ' + await response.clone().text());
    return response.status === 204 ? undefined : await response.json();
  }

  try {
    const { sessions } = await call('/optimization/skill-sessions?kind=workbench');
    const session = sessions[0];
    const skill = '/evaluation/skill-workbench/skills/' + session.skillName;
    const { dataset } = await call(skill + '/trigger-datasets', 201, 'POST', {});
    const stored = await call('/evaluation/datasets/' + dataset.id + '?revision=' + dataset.revision);
    const { executionTargets } = await call(skill + '/experiments?version=' + session.workVersion);
    const created = await call(skill + '/experiments', 201, 'POST', {
      version: session.workVersion, sessionId: session.id, preset: 'trigger', traceSource: 'generate',
      dataset: { id: dataset.id, revision: dataset.revision, digest: dataset.digest },
      model: executionTargets[0].models[0], executionTarget: executionTargets[0].key,
      caseIds: stored.cases.map((row: { id: string }) => row.id),
    });
    const exp = '/evaluation/experiments/' + created.experiment.id;
    await call(exp + '/runs', 202, 'POST');
    clock += 300;
    const management = await call(exp);
    const { id: caseId } = management.cases[0];
    const original = management.results.find((row: { caseId: string }) => row.caseId === caseId);
    assert.equal(original.status, 'scored');
    const result = exp + '/results/' + encodeURIComponent(original.id);
    const adjust = { humanScore: 87.46, humanReason: '  Evidence reviewed  ' };
    assert.equal((await call(result, 401, 'PATCH', adjust, 'demo', false)).request_id, 'test-request');
    await call(result, 403, 'PATCH', adjust, 'different-project');
    await call(exp + '/results/unknown', 404, 'PATCH', adjust);
    for (const invalid of [{ humanScore: 110, humanReason: 'incorrect' }, { humanScore: 80, humanReason: '  ' },
      { humanScore: 80, humanReason: 'ok', author: 'spoof' }, { humanScore: null, humanReason: 'ok' }]) {
      await call(result, 400, 'PATCH', invalid);
    }
    const updated = await call(result, 200, 'PATCH', adjust);
    assert.equal(updated.humanScore, 87.5);
    assert.equal(updated.score, original.score);
    assert.equal(updated.humanReason, 'Evidence reviewed');
    assert.equal(updated.humanBy, 'tester');
    assert.ok(updated.humanAt);
    const readBack = await call(exp + '?caseId=' + encodeURIComponent(caseId));
    assert.deepEqual(readBack.results.find((row: {id: string}) => row.id === original.id), updated);
    const cleared = await call(result, 200, 'PATCH', { humanScore: null });
    assert.equal(cleared.score, original.score);
    assert.equal(cleared.humanBy, null);
    assert.equal(cleared.humanReason, null);
    assert.equal(cleared.humanAt, null);

    const comments = exp + '/comments';
    const experimentNote = await call(comments, 201, 'POST', { body: 'Experiment note' });
    const caseNote = await call(comments, 201, 'POST', { body: 'Case note', caseId });
    const resultNote = await call(comments, 201, 'POST', { body: 'Result note', resultId: original.id });
    assert.equal(experimentNote.author, 'tester');
    assert.equal(experimentNote.canDelete, true);
    assert.deepEqual((await call(comments)).items, [experimentNote]);
    assert.deepEqual((await call(comments + '?' + new URLSearchParams({ caseId }))).items, [caseNote]);
    assert.deepEqual((await call(comments + '?' + new URLSearchParams({ resultId: original.id }))).items, [resultNote]);
    await call(comments + '?caseId=a&resultId=b', 400);
    await call(comments + '?caseId=a&caseId=b', 400);
    await call(comments + '?caseId=unknown', 404);
    await call(comments, 400, 'POST', { body: '  ' });
    await call(comments, 400, 'POST', { body: 'Invalid', caseId, resultId: original.id });
    await call(comments, 404, 'POST', { body: 'Foreign', resultId: 'unknown' });
    await call(comments + '/' + resultNote.id, 204, 'DELETE');
    assert.deepEqual((await call(comments + '?' + new URLSearchParams({ resultId: original.id }))).items, []);
    await call(comments + '/' + resultNote.id, 404, 'DELETE');
    assert.equal((await call('/evaluation/experiments/unowned/comments', 404)).code, 'ROUTE_NOT_FOUND');

    const { experimentId } = await call('/evaluation/experiments/eval-traces', 202, 'POST', {
      taskTitle: 'Feedback for trajectory',
      evaluators: ['preset-agent-trace-quality'],
      input: { mode: 'traces', taskIds: ['feedback-trajectory-task'] },
    });
    clock += 100;
    const trajectoryPath = '/evaluation/experiments/' + experimentId;
    const trajectoryResult = (await call(trajectoryPath)).results[0];
    assert.equal(trajectoryResult.status, 'scored');
    const lookupPath = '/evaluation/experiments/eval-results';
    const byTask = await call(lookupPath + '?taskId=feedback-trajectory-task&limit=1');
    assert.equal(byTask.results[0]?.evaluatorRunId, experimentId);
    const missingExecution = await call(lookupPath + '?executionId=' + 'a'.repeat(32) + '&limit=1');
    assert.deepEqual(missingExecution.results, []);
    const mismatch = await call(trajectoryPath + '/results/' + encodeURIComponent(original.id), 404, 'PATCH', adjust);
    assert.equal(mismatch.code, 'EXPERIMENT_FEEDBACK_TARGET_NOT_FOUND');
    const trajectoryAdjusted = await call(trajectoryPath + '/results/' + encodeURIComponent(trajectoryResult.id), 200, 'PATCH', adjust);
    assert.deepEqual((await call(trajectoryPath + '?caseId=' + encodeURIComponent(trajectoryResult.caseId))).results, [trajectoryAdjusted]);
    assert.deepEqual((await call(trajectoryPath + '/comments')).items, []);
    const differentPrincipal = { projectId: 'demo', principalId: 'another', requestId: 'second-request' };
    await assert.rejects(feedback.deleteComment(differentPrincipal, experimentId, experimentNote.id), { name: 'ApplicationError' });
    assert.equal((await feedback.withScoreAdjustments(differentPrincipal, experimentId, [trajectoryResult]))[0].humanScore, null);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
