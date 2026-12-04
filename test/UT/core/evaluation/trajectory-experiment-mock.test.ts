import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTrajectoryExperimentMock, isTrajectoryExperimentMockId } from '../../../../packages/core/evaluation/adapters/trajectory-experiment-mock';
import { parseTrajectoryExperimentDraft } from '../../../../packages/core/evaluation/validation/trajectory-evaluation-input';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';

const owner = { projectId: 'demo', principalId: 'owner', requestId: 'req-1' };
const other = { ...owner, principalId: 'other' };
const body = {
  taskTitle: 'Agent Trace trajectory', skillName: 'sample', skillVersion: 0,
  evaluators: ['preset-agent-trace-quality'],
  input: { mode: 'traces', taskIds: ['archive-task'] },
};
const hasCode = (code: string) => (error: unknown) => error instanceof ApplicationError && error.definition.code === code;

test('experiment trajectory validates distinct request modes and protects the ordinary experiment IDs', async () => {
  assert.throws(() => parseTrajectoryExperimentDraft({ ...body, input: { mode: 'empty', watchedAgent: 'a' } }),
    hasCode('TRAJECTORY_INVALID_INPUT'));
  assert.throws(() => parseTrajectoryExperimentDraft({
    ...body, input: { mode: 'pairs', dataset: { id: 'd', revision: '1', digest: 'sha256:x' }, pairs: [{ caseId: 'c', executionId: 'x' }] },
  }), hasCode('TRAJECTORY_INVALID_INPUT'));
  assert.equal(isTrajectoryExperimentMockId('existing-real-experiment'), false);
  const mock = createTrajectoryExperimentMock();
  const draft = parseTrajectoryExperimentDraft({ ...body, input: { mode: 'empty' } });
  const { experimentId } = await mock.submit(owner, draft, 'empty');
  assert.ok(isTrajectoryExperimentMockId(experimentId));
  assert.deepEqual(await mock.listResults(owner, { runId: experimentId }), { results: [] });
  assert.equal((await mock.listRuns(other, {})).runs.length, 0);
  assert.equal((await mock.listRuns({ ...owner, projectId: 'second' }, {})).runs.length, 0);
  await assert.rejects(mock.report(other, experimentId), hasCode('TRAJECTORY_RUN_NOT_FOUND'));
});

test('experiment trajectory supports append, cancellation, retry, result projection and case deletion', async () => {
  let now = 1_000_000;
  const mock = createTrajectoryExperimentMock({ now: () => now, pendingMs: 10, runningMs: 20 });
  const draft = parseTrajectoryExperimentDraft(body);
  const { experimentId } = await mock.submit(owner, draft, 'submission-1');
  assert.equal((await mock.submit(owner, draft, 'submission-1')).experimentId, experimentId);
  await assert.rejects(mock.submit(owner, { ...draft, taskTitle: 'Changed' }, 'submission-1'),
    hasCode('TRAJECTORY_IDEMPOTENCY_CONFLICT'));

  const list = await mock.listRuns(owner, { skillVersion: 0, skillName: 'sample' });
  assert.equal(list.runs[0].traceCount, 1);
  const [first] = (await mock.listResults(owner, { runId: experimentId })).results;
  assert.ok(first.caseId);
  assert.equal(first.status, 'pending');
  assert.equal((await mock.cancel(owner, experimentId)).job?.state, 'cancelled');
  now += 100;
  assert.equal((await mock.listResults(owner, { runId: experimentId })).results[0].status, 'cancelled');
  const retry = await mock.retryCase(owner, experimentId, first.caseId!, 'retry');
  assert.deepEqual(await mock.retryCase(owner, experimentId, first.caseId!, 'retry'), retry);
  now += 100;
  const report = await mock.report(owner, experimentId);
  assert.equal(report.job?.state, 'completed');
  assert.equal(report.results[0].status, 'scored');
  assert.equal(report.results[0].caseId, first.caseId);
  const paired = parseTrajectoryExperimentDraft({
    ...body, experimentId, input: { mode: 'pairs', dataset: { id: 'd', revision: '7', digest: 'sha256:fixed' }, pairs: [{ caseId: 'original-case', taskId: 'another-task' }] },
  });
  await mock.submit(owner, paired, 'append');
  const [second] = (await mock.listResults(owner, { runId: experimentId })).results;
  assert.notEqual(second.caseId, 'original-case');
  assert.equal(second.datasetId, 'd');
  now += 100;
  assert.equal((await mock.readCases(owner, experimentId, second.caseId!)).cases.length, 1);
  assert.deepEqual(await mock.deleteCase(owner, experimentId, first.caseId!), { deleted: true, experimentDeleted: false });
  assert.deepEqual(await mock.deleteRun(owner, experimentId), { deleted: true, cancellationPending: false });
  await assert.rejects(mock.report(owner, experimentId), hasCode('TRAJECTORY_RUN_NOT_FOUND'));
});
