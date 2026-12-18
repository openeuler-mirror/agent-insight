import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTrajectoryEvaluationMock } from '../../../../packages/core/evaluation/adapters/trajectory-evaluation-mock';
import type { TrajectoryDraft } from '../../../../packages/core/evaluation/interfaces/trajectory-evaluation-service';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import type { CallContext } from '../../../../packages/core/foundation/common/context/call-context';

const owner: CallContext = { projectId: 'first-project', principalId: 'alice', requestId: 'request-a' };
const anotherProject = { ...owner, projectId: 'second-project' };
const anotherUser = { ...owner, principalId: 'bob' };
const start = (taskIds = ['task/a']): TrajectoryDraft => ({
  taskTitle: '轨迹评测',
  skillName: 'example',
  skillVersion: 0,
  evaluators: ['preset-agent-trace-quality'],
  input: { mode: 'traces', taskIds },
});
const errorCode = (expected: string) => (error: unknown) => error instanceof ApplicationError && error.definition.code === expected;

test('scope separates visibility and idempotency, and an append freezes the original run configuration', async () => {
  const service = createTrajectoryEvaluationMock();
  const draft = start();
  const [first, retry] = await Promise.all([
    service.submit(owner, draft, 'same-key'), service.submit({ ...owner, requestId: 'request-b' }, draft, 'same-key'),
  ]);
  assert.deepEqual(first, retry);
  assert.notEqual((await service.submit(anotherProject, draft, 'same-key')).evaluatorRunId, first.evaluatorRunId);
  assert.deepEqual(await service.listRuns(anotherUser, { includeRunId: first.evaluatorRunId }), { runs: [], hasMore: false, nextOffset: null });
  assert.deepEqual((await service.listResults(anotherProject, { runId: first.evaluatorRunId })).results, []);
  await assert.rejects(service.submit(owner, start(['task/b']), 'same-key'), errorCode('TRAJECTORY_IDEMPOTENCY_CONFLICT'));

  await service.submit(owner, { ...start(['task/a', 'task/b']), taskTitle: 'Changed', evaluators: ['different'],
    evaluatorRunId: first.evaluatorRunId }, 'append');
  assert.deepEqual(
    (await service.listResults(owner, { runId: first.evaluatorRunId })).results.map(row => row.taskId),
    ['task/b', 'task/a'],
  );
  const { runs } = await service.listRuns(owner, { skillName: 'example', skillVersion: 0, scope: 'skill-case-analysis' });
  assert.equal(runs.length, 1);
  assert.equal(runs[0].taskTitle, draft.taskTitle);
  assert.deepEqual(runs[0].evaluatorIds, draft.evaluators);
  await assert.rejects(service.submit(anotherUser, { ...draft, evaluatorRunId: first.evaluatorRunId }, 'append'),
    errorCode('TRAJECTORY_RUN_NOT_FOUND'));
});

test('transitions to terminal states on the injected clock and never deletes part of a busy selection', async () => {
  let now = 1_774_000_000_000;
  const service = createTrajectoryEvaluationMock({ now: () => now, pendingMs: 10, runningMs: 20 });
  const { evaluatorRunId: runId } = await service.submit(owner, start(), 'create');
  const [row] = (await service.listResults(owner, { runId })).results;
  assert.equal(row.status, 'pending');
  assert.equal(row.trajectoryScore, null);
  assert.equal((await service.listRuns(owner, {})).runs[0].runningCount, 1);
  await assert.rejects(service.deleteRun(owner, runId), errorCode('TRAJECTORY_BUSY'));
  await assert.rejects(service.deleteResult(owner, { resultId: row.id, runId }), errorCode('TRAJECTORY_BUSY'));
  now += 10;
  assert.equal((await service.getResult(owner, row.id)).status, 'running');
  now += 20;
  const result = await service.getResult(owner, row.id);
  assert.equal(result.status, 'done');
  assert.ok((result.trajectoryScore ?? 0) > 0 && result.trajectoryScore! <= 1);
  assert.equal(result.updatedAt, new Date(now).toISOString());
  assert.deepEqual(await service.deleteResult(anotherUser, { resultId: row.id, runId }), { deleted: 0 });
  assert.deepEqual(await service.deleteResult(owner, { resultId: row.id, runId: 'wrong-run' }), { deleted: 0 });
  assert.deepEqual(await service.deleteResult(owner, { resultId: row.id, runId }), { deleted: 1 });
  await assert.rejects(service.getResult(owner, row.id), errorCode('TRAJECTORY_RESULT_NOT_FOUND'));
  assert.deepEqual(await service.deleteRun(owner, runId), { deletedResults: 0, deletedEvaluations: 0, deletedSkillIssues: 0 });
});

test('empty watch configuration has no pending result and retains the agent through disable and re-enable', async () => {
  const service = createTrajectoryEvaluationMock();
  const draft: TrajectoryDraft = { ...start(), input: { mode: 'empty', watchedAgent: 'example-agent' } };
  const { evaluatorRunId } = await service.submit(owner, draft, 'watch-create');
  assert.equal((await service.listRuns(owner, { autoWatchOnly: true })).runs[0].watchedAgent, 'example-agent');
  assert.deepEqual(await service.listResults(owner, { runId: evaluatorRunId }), { results: [] });
  const { autoWatch } = await service.setAutoWatch(owner, { evaluatorRunId, autoWatch: false });
  assert.equal(autoWatch, false);
  assert.deepEqual((await service.listRuns(owner, { autoWatchOnly: true })).runs, []);
  assert.equal((await service.setAutoWatch(owner, { evaluatorRunId, autoWatch: true })).watchedAgent, 'example-agent');
  assert.deepEqual(await service.deleteRun(owner, evaluatorRunId), { deletedResults: 0, deletedEvaluations: 0, deletedSkillIssues: 0 });
  const { evaluatorRunId: empty } = await service.submit(owner, { ...start(), input: { mode: 'empty' } }, 'empty-create');
  await assert.rejects(service.setAutoWatch(owner, { evaluatorRunId: empty, autoWatch: true }),
    errorCode('TRAJECTORY_WATCH_AGENT_REQUIRED'));
});

test('validates wire-shaped drafts and refuses duplicate or malformed append work', async () => {
  const service = createTrajectoryEvaluationMock();
  const pair = { dataset: { id: 'dataset/a', revision: 'v1', digest: 'value' },
    pairs: [{ caseId: 'case/a', executionId: 'exec/a', taskId: 'task/a' }] };
  const malformed = [
    undefined, {}, { ...start(), evaluators: [] }, { ...start(), skillVersion: -1 },
    { ...start(), input: { mode: 'unrecognized' } }, { ...start(), input: { mode: 'traces', taskIds: ['x', 'x'] } },
    { ...start(), input: { mode: 'pairs', ...pair } },
    { ...start(), input: { mode: 'traces', taskIds: ['x'], referenceDatasets: [{}] } },
  ];
  for (const draft of malformed) {
    await assert.rejects(service.submit(owner, draft as TrajectoryDraft, 'same'), errorCode('TRAJECTORY_INVALID_INPUT'));
  }
  const { evaluatorRunId } = await service.submit(owner, start(), 'same');
  await assert.rejects(service.submit(owner, { ...start(), evaluatorRunId }, 'duplicate'), errorCode('TRAJECTORY_NO_NEW_TARGETS'));
  await assert.rejects(service.deleteResult(owner, { runId: evaluatorRunId }), errorCode('TRAJECTORY_INVALID_INPUT'));
  await assert.rejects(service.setAutoWatch(owner, { evaluatorRunId, autoWatch: 'true' as unknown as boolean }),
    errorCode('TRAJECTORY_INVALID_INPUT'));
});

test('paginates without losing an explicitly requested visible run and can select the latest by dataset case', async () => {
  const service = createTrajectoryEvaluationMock();
  const dataset = { id: 'dataset/a', revision: 'v1', digest: 'value' };
  const first = await service.submit(owner, { ...start(), input: { mode: 'pairs', dataset,
    pairs: [{ caseId: 'case/a', executionId: 'exec/a' }, { caseId: 'case/a', taskId: 'task/a' }] } }, 'one');
  const second = await service.submit(owner, start(['task/b']), 'two');
  const runs = await service.listRuns(owner, { limit: 1, includeRunId: first.evaluatorRunId });
  assert.equal(runs.nextOffset, 1);
  assert.equal(runs.hasMore, true);
  assert.deepEqual(runs.runs.map(row => row.runId), [first.evaluatorRunId, second.evaluatorRunId]);
  const latest = await service.listResults(owner, { runId: first.evaluatorRunId, datasetId: dataset.id, latestByCase: true });
  assert.equal(latest.results.length, 1);
  assert.equal(latest.results[0].taskId, 'task/a');
  assert.equal((await service.listRuns(owner, { includeRunId: first.evaluatorRunId, latestByCase: true })).runs
    .find(row => row.runId === first.evaluatorRunId)?.traceCount, 1);
});

test('keeps the finished result when a second match still prevents bulk deletion', async () => {
  let now = 1_774_000_000_000;
  const service = createTrajectoryEvaluationMock({
    now: () => now, pendingMs: 10, runningMs: 20,
    evidence: (_context, target) => ({
      traceId: 'archived-control',
      agent: 'test-agent',
      failure: { errorCode: 'TRAJECTORY_FIXTURE_FAILED', userMessage: target.taskId ?? 'fixture', retryable: true },
    }),
  });
  const first = await service.submit(owner, start(), 'first');
  now += 30;
  const second = await service.submit(owner, start(), 'second');
  await assert.rejects(service.deleteResult(owner, { taskId: 'task/a' }), errorCode('TRAJECTORY_BUSY'));
  const snapshot = (await service.listResults(owner, { taskId: 'task/a' })).results;
  assert.deepEqual(snapshot.map(row => row.status), ['pending', 'failed']);
  assert.deepEqual(snapshot.map(row => row.evaluatorRunId), [second.evaluatorRunId, first.evaluatorRunId]);
  const failed = await service.getResult(owner, snapshot[1].id);
  assert.equal(failed.traceId, 'archived-control');
  assert.equal(failed.diagnostic?.errorCode, 'TRAJECTORY_FIXTURE_FAILED');
  assert.deepEqual(await service.deleteResult(owner, { runId: first.evaluatorRunId, taskId: 'task/a' }), { deleted: 1 });
});

test('uses run-wide deduplication on append and allows failed targets back into the same run', async () => {
  let now = 1_774_000_000_000;
  let fail = true;
  const dataset = { id: 'dataset/a', revision: 'v1', digest: 'first' };
  const service = createTrajectoryEvaluationMock({
    now: () => now, pendingMs: 10, runningMs: 20,
    evidence: () => fail ? { failure: { errorCode: 'TRAJECTORY_MOCK_FAILED', userMessage: '评测失败。' } } : undefined,
  });
  const { evaluatorRunId } = await service.submit(owner, {
    ...start(), input: { mode: 'pairs', dataset, pairs: [{ caseId: '1', taskId: 'task/a' }, { caseId: '2', taskId: 'task/a' }] },
  }, 'first');
  const append: TrajectoryDraft = {
    ...start(), evaluatorRunId, input: { mode: 'pairs', dataset, pairs: [{ caseId: '3', taskId: 'task/a' }] },
  };
  await assert.rejects(service.submit(owner, append, 'append'), errorCode('TRAJECTORY_NO_NEW_TARGETS'));
  now += 30;
  fail = false;
  await service.submit(owner, append, 'append');
  now += 30;
  const { results } = await service.listResults(owner, { runId: evaluatorRunId });
  assert.deepEqual(results.map(row => [row.caseId, row.status]), [['3', 'done'], ['2', 'failed'], ['1', 'failed']]);
  await assert.rejects(service.submit(owner, { ...append, input: { mode: 'pairs', dataset, pairs: [{ caseId: '4', taskId: 'task/a' }] } },
    'done'), errorCode('TRAJECTORY_NO_NEW_TARGETS'));
});

test('keeps the chosen evaluation dataset revisions and digest separate when appending paired results', async () => {
  const service = createTrajectoryEvaluationMock();
  const firstDataset = { id: 'dataset/a', revision: 'v1', digest: 'first' };
  const nextDataset = { id: 'dataset/a', revision: 'v2', digest: 'second' };
  const { evaluatorRunId } = await service.submit(owner, {
    ...start(), input: { mode: 'pairs', dataset: firstDataset, pairs: [{ caseId: 'case/a', taskId: 'task/a' }] },
  }, 'first');
  await service.submit(owner, {
    ...start(), evaluatorRunId, input: { mode: 'pairs', dataset: nextDataset, pairs: [{ caseId: 'case/a', taskId: 'task/b' }] },
  }, 'append');
  const { results } = await service.listResults(owner, { runId: evaluatorRunId, latestByCase: true });
  assert.deepEqual(results.map(row => [row.taskId, row.rawAnalysis?.dataset]), [['task/b', nextDataset], ['task/a', firstDataset]]);
  assert.equal((await service.listRuns(owner, { latestByCase: true })).runs[0].traceCount, 2);
});
