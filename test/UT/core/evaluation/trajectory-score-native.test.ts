import { executionProjection } from '../../../../packages/core/observation/application/indexed-observation';
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createTrajectoryCustomEvaluatorResolver, judgeCustomTrajectory } from '../../../../packages/core/evaluation/application/trajectory-custom-evaluators';
import { evaluateNativeTrajectory, trajectoryQuality, taskCompletion } from '../../../../packages/core/evaluation/application/trajectory-judge';
import { createNativeTrajectory } from '../../../../packages/core/evaluation/application/trajectory-native';
import type { CustomEvaluator } from '../../../../packages/core/evaluation/interfaces/custom-evaluator-service';
import type {
  StoredTrajectoryRun, TrajectoryEntry, TrajectoryRecords,
} from '../../../../packages/core/evaluation/interfaces/internal/trajectory-records';
import type { ObservationTraceDetail } from '../../../../packages/core/observation/interfaces/trace-service';

const context = { projectId: 'p', workspaceId: 'p', principalId: 'actor', requestId: 'unit' };
const evidence = { caseInput: 'Get order status', output: 'Sent', expectedOutput: 'Sent',
  referenceTrajectory: 'Look up the order', evaluationFocus: 'Correct status', steps: [{ index: 1, kind: 'tool', name: 'db.lookup' }], omittedSteps: 0 };
const response = { dimensionScores: { completeness: 0.8, toolChoice: 0.6, redundancy: 0.5 },
  resultEvaluationScore: 0, reasonText: 'One tool was sufficient', deviationSteps: [], rootCauseStep: null };

test('native judges use real model dimensions, weighting, genuine zero, and booked reference', async () => {
  const result = await evaluateNativeTrajectory(context, [trajectoryQuality, taskCompletion], evidence, async (ctx, prompt) => {
    assert.equal(ctx.principalId, 'actor');
    assert.match(prompt, /db\.lookup/u);
    assert.match(prompt, /Correct status/u);
    assert.match(prompt, /Look up the order/u);
    return JSON.stringify(response);
  });
  assert.equal(result.trajectoryScore, 0.67);
  assert.equal(result.resultEvaluationScore, 0);
  assert.equal(result.dimensionScores?.toolChoice, 0.6);
});

test('native judges reject malformed or invented model evidence', async () => {
  await assert.rejects(evaluateNativeTrajectory(context, [trajectoryQuality], evidence, async () =>
    JSON.stringify({ ...response, dimensionScores: { ...response.dimensionScores, toolChoice: 2 } })), (error: unknown) => (error as { definition?: { code?: string } }).definition?.code === 'TRAJECTORY_INVALID_JUDGE_RESULT');
  await assert.rejects(evaluateNativeTrajectory(context, [trajectoryQuality], evidence, async () =>
    JSON.stringify({ ...response, deviationSteps: [{ stepIndex: 9, severity: 'low', deviation: 'phantom' }] })), (error: unknown) => (error as { definition?: { code?: string } }).definition?.code === 'TRAJECTORY_INVALID_JUDGE_RESULT');
});

test('retains either valid builtin score for experiment retries while strict callers still reject partial results', async () => {
  const evaluators = [trajectoryQuality, taskCompletion];
  const attempts = { retainPartial: true };
  const judge = (data: unknown) => async () => JSON.stringify(data);
  const withoutTrajectory = { ...response, dimensionScores: null };
  const withoutResult = { ...response, resultEvaluationScore: null };
  const resultOnly = await evaluateNativeTrajectory(context, evaluators, evidence, judge(withoutTrajectory), attempts);
  assert.equal(resultOnly.resultEvaluationScore, 0);
  assert.equal(resultOnly.trajectoryScore, undefined);
  assert.equal(resultOnly.invalidPart?.dimension, 'trajectory');
  const trajectoryOnly = await evaluateNativeTrajectory(context, evaluators, evidence, judge(withoutResult), attempts);
  assert.equal(trajectoryOnly.trajectoryScore, .67);
  assert.equal(trajectoryOnly.resultEvaluationScore, undefined);
  assert.equal(trajectoryOnly.invalidPart?.dimension, 'result');
  const invalidJudge = (error: unknown) => (error as { definition?: { code?: string } }).definition?.code === 'TRAJECTORY_INVALID_JUDGE_RESULT';
  await assert.rejects(evaluateNativeTrajectory(context, evaluators, evidence, judge(withoutTrajectory)), invalidJudge);
  await assert.rejects(evaluateNativeTrajectory(context, [trajectoryQuality], evidence, judge(withoutTrajectory), attempts), invalidJudge);
  await assert.rejects(evaluateNativeTrajectory(context, evaluators, evidence,
    judge({ ...withoutResult, dimensionScores: null }), attempts), invalidJudge);
});

test('pins a published custom evaluator across instances, append, and report without leaking its prompt', async () => {
  const traceId = 'a'.repeat(32);
  const spanId = 'b'.repeat(16);
  const timestamp = '2026-11-29T00:00:00.000Z';
  const summary = { id: traceId, name: 'order', status: 'success' as const, timestamp, revision: 'c'.repeat(64), spanCount: 1 };
  const trace: ObservationTraceDetail = {
    ...summary, trace: summary, traceId, startedAt: timestamp, rootSpanId: spanId, interactions: { items: [] },
    spans: [{ traceId, spanId, name: 'order', startTimeUnixNano: '1', endTimeUnixNano: '2',
      attributes: { query: 'Get order status', output: 'Sent' } }],
  };
  const runs = new Map<string, { kind: 'standalone' | 'experiment'; run: StoredTrajectoryRun; entries: TrajectoryEntry[] }>();
  const operations = new Map<string, string>();
  const records: Partial<TrajectoryRecords> = {
    async operation(_context, _kind, key) { return operations.get(key); },
    async submit(_context, kind, run, entries, key, _digest, append) {
      if (append) runs.get(run.runId)!.entries.push(...entries);
      else runs.set(run.runId, { kind, run: structuredClone(run), entries: [...entries] });
      operations.set(key, run.runId);
      return run.runId;
    },
    async run(_context, _kind, id) { return runs.get(id)?.run; },
    async watchers() { return []; },
    async listRuns() { return { metadata: [...runs.values()].map(item => item.run), hasMore: false }; },
    async entries(_context, _kind, query) { return runs.get(query.runId ?? '')?.entries ?? []; },
    async claim() {
      for (const { kind, run, entries } of runs.values()) {
        const next = entries.find(item => item.row.status === 'pending');
        if (next) return { ...next, definition: run, token: 'attempt', kind, owner: 'actor' };
      }
    },
    async finish(_context, claim, row) {
      const entry = runs.get(claim.definition.runId)!.entries.find(item => item.row.id === row.id)!;
      entry.row = row;
      return true;
    },
  };
  let version = 2;
  let lookedUp = 0;
  const custom: CustomEvaluator = { id: 'rubric-a', name: 'Rubric', description: '', category: 'traj', status: 'ready',
    evaluatorType: 'LLM', llmConfig: { systemPrompt: 'Pinned rubric {{ input }}', model: 'model-id' } };
  const create = () => createNativeTrajectory({
    executionProjection,
    records: records as TrajectoryRecords,
    observation: { getTraceDetail: async () => trace, listIndexedTraceDetails: async () => ({ items: [] }) },
    datasets: { async get() { throw new Error('unexpected dataset read'); } },
    async resolveTasks() { return new Map(); },
    customEvaluator: createTrajectoryCustomEvaluatorResolver({
      async versions(ctx, id) {
        assert.equal(ctx.principalId, 'actor');
        assert.equal(id, custom.id);
        lookedUp += 1;
        return { revision: '1', readOnly: false, versions: [], publishedVersion: version,
          selected: { id: 'v' + version, version, evaluator: version === 2 ? custom : { ...custom, name: 'New draft' } } };
      },
      async readSavedSkill() { throw new Error('unexpected Skill read'); },
    }, async () => { throw new Error('unexpected library Skill read'); }),
    async judge(ctx, prompt, model) {
      assert.equal(ctx.principalId, 'actor');
      if (!model) return JSON.stringify(response);
      assert.equal(model, 'model-id');
      assert.ok(prompt.includes('Pinned rubric Get order status'), prompt);
      return JSON.stringify({ score: 0, reason: 'The case earned zero' });
    },
  });
  const draft = { taskTitle: 'Custom', evaluators: [taskCompletion, custom.id], input: { mode: 'traces' as const, taskIds: [traceId] } };
  const main = create();
  const standalone = await main.standalone.submit(context, draft, 'standalone');
  const experiment = await main.experiments.submit(context, draft, 'experiment');

  version = 3;
  const other = create();
  assert.deepEqual(await other.standalone.submit(context, draft, 'standalone'), standalone);
  await other.standalone.submit(context, { ...draft, evaluatorRunId: standalone.evaluatorRunId }, 'append');
  assert.equal(lookedUp, 2);
  for (let pending = 0; pending < 3; pending++) {
    assert.equal(await other.workOnce({ ...context, principalId: 'worker' }), true);
  }
  const result = (await other.standalone.listResults(context, { runId: standalone.evaluatorRunId })).results[0];
  assert.equal(result.resultEvaluationScore, 0);
  assert.equal(result.customEvaluationScore, 0);
  assert.deepEqual(result.customEvaluations, [{ evaluatorId: 'rubric-a', evaluatorName: 'Rubric',
    evaluatorVersion: 'v2', score: 0, reason: 'The case earned zero' }]);
  const report = await other.experiments.report(context, experiment.experimentId);
  assert.ok(report.results.some(item => item.evaluator.key === 'rubric-a' && item.evaluator.version === 'v2'
    && item.status === 'scored' && item.score === 0));
  assert.ok(report.experiment.plan.evaluators.some(item => item.key === 'rubric-a' && item.version === 'v2'));
  assert.doesNotMatch(JSON.stringify(await other.standalone.listRuns(context, {})), /Pinned rubric|systemPrompt/);
});

test('custom trajectory rubric uses paired evidence, Skill files and declared scoring points', async () => {
  const evaluator = { id: 'custom', version: 'v2', name: 'Rubric',
    systemPrompt: 'Compare {{ dataset_input }} against {{reference_output}}' };
  const unmatched = await judgeCustomTrajectory(context, evaluator, evidence, async () => assert.fail('unexpected judge call'));
  assert.equal(unmatched.score, null);
  assert.equal(unmatched.errorCode, 'TRAJECTORY_REFERENCE_NOT_FOUND');
  const paired = { ...evidence, datasetInput: 'Matched case' };
  await assert.rejects(judgeCustomTrajectory(context, evaluator, paired, async () =>
    '{"score":101,"reason":"Out of range"}'), (error: unknown) => (
    error as { definition?: { code?: string } }).definition?.code === 'TRAJECTORY_INVALID_JUDGE_RESULT');
  const bundle = { projectId: context.projectId, id: 'frozen-skill', revision: '1', digest: 'sha256:' + 'a'.repeat(64), sizeBytes: 24 } as const;
  const withSkill = { ...evaluator, criteria: [{ label: 'Reviewed' }], skills: [{ name: 'checks', rubric: 'Read and validate', bundle }] };
  const actions: string[] = [];
  const result = await judgeCustomTrajectory(context, withSkill, paired, async (_context, prompt) => {
    assert.match(prompt, /Compare Matched case against Sent/u);
    if (!prompt.includes('Attachment marker')) return '{"skillAction":"read","skill":"checks","path":"reference.txt"}';
    if (!prompt.includes('Script marker')) return '{"skillAction":"run","skill":"checks","path":"scripts/verify.py"}';
    return JSON.stringify({ score: 85, reason: 'Checked the record', points: [
      { label: 'Reviewed', score: 85, reason: 'Script confirmed the result' }, { label: 'Unconfigured', score: 100, reason: 'Ignored' },
    ] });
  }, async (_context, ref, operation, path, input) => {
    assert.equal(ref, bundle);
    assert.equal(JSON.parse(input).datasetInput, 'Matched case');
    actions.push(operation + ' ' + path);
    return operation === 'read' ? 'Attachment marker' : 'Script marker';
  });
  assert.equal(result.score, 0.85);
  assert.deepEqual(actions, ['read reference.txt', 'run scripts/verify.py']);
  assert.deepEqual(result.points, [{ label: 'Reviewed', score: 85, reason: 'Script confirmed the result' }]);
});
