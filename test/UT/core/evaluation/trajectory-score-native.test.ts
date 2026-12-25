import { createBuiltinEvaluatorRegistry } from '../../../../extensions/evaluation/evaluators';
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
const artifact = { id: 'pinned', revision: '1', digest: 'sha256:' + 'a'.repeat(64) };
const traceInput = { caseId: 'order', taskInput: evidence.caseInput, output: evidence.output, reference: evidence.expectedOutput,
  referencePoints: ['Shipped'], trajectory: { traceId: 'trace', artifact } };
const spans = [
  { traceId: 'trace', spanId: 'root', startTimeUnixNano: '1', name: 'Agent', attributes: { kind: 'agent' } },
  { traceId: 'trace', spanId: 'model', parentSpanId: 'root', startTimeUnixNano: '2', name: 'Reply',
    attributes: { role: 'assistant', content: 'Sent' } },
];
function registry(invalid: readonly string[] = []) {
  return createBuiltinEvaluatorRegistry({ async judge(_ctx, request) {
    if (request.sessionTitle === 'trace-quality-evaluator') {
      if (invalid.includes(trajectoryQuality)) return '{}';
      assert.match(request.user, /Sent/u);
      return JSON.stringify({ dimension_scores: { tool_choice: 0.9, redundancy: 0.5 }, reason_text: 'Valid path' });
    }
    if (invalid.includes(taskCompletion)) return '{}';
    return JSON.stringify({ reason: 'No match', result_issues: [{ kind: 'extra_content', summary: 'Invented tracking ID', severity: 'high', is_skill_attributable: true }], key_point_findings: [{ content: 'Shipped', score: 0, coverage_status: 'missing' }] });
  } });
}

test('native scoring uses the registered presets, genuine zeros and per-point evidence', async () => {
  const result = await evaluateNativeTrajectory(context, [trajectoryQuality, taskCompletion], traceInput, spans, registry(), false);
  assert.equal(result.trajectoryScore, 0.818);
  assert.equal(result.resultEvaluationScore, 0);
  assert.equal(result.dimensionScores?.toolChoice, 1);
  assert.ok(result.rawAnalysis?.evaluators);
  const raw = result.rawAnalysis?.resultEvaluation as { result_issues: Array<{ summary: string; is_skill_attributable: boolean }> };
  assert.equal(raw.result_issues[0].summary, 'Invented tracking ID');
  assert.equal(raw.result_issues[0].is_skill_attributable, false);
});

test('rejects incomplete judge output in strict mode and retains a valid sibling during experiment retries', async () => {
  const keys = [trajectoryQuality, taskCompletion];
  for (const key of keys) {
    await assert.rejects(evaluateNativeTrajectory(context, keys, traceInput, spans, registry([key]), false));
    const partial = await evaluateNativeTrajectory(context, keys, traceInput, spans, registry([key]), true);
    assert.equal(partial.invalidPart?.dimension, key === taskCompletion ? 'result' : 'trajectory');
    if (key === taskCompletion) assert.equal(partial.trajectoryScore, 0.818);
    else assert.equal(partial.resultEvaluationScore, 0);
  }
  await assert.rejects(evaluateNativeTrajectory(context, keys, traceInput, spans, registry(keys), true));
});

test('pins a published custom evaluator across instances, append, and report without leaking its prompt', async () => {
  const traceId = 'a'.repeat(32);
  const spanId = 'b'.repeat(16);
  const timestamp = '2026-11-29T00:00:00.000Z';
  const summary = { id: traceId, name: 'order', status: 'success' as const, timestamp, revision: 'c'.repeat(64), spanCount: 1 };
  const trace: ObservationTraceDetail = {
    ...summary, trace: summary, traceId, startedAt: timestamp, rootSpanId: spanId, interactions: { items: [] },
    spans: [{ traceId, spanId, name: 'order', startTimeUnixNano: '1', endTimeUnixNano: '2',
      attributes: { query: 'Get order status', output: 'Sent', skill: 'order' } }],
  };
  const runs = new Map<string, { kind: 'standalone' | 'experiment'; run: StoredTrajectoryRun; entries: TrajectoryEntry[] }>();
  const operations = new Map<string, string>();
  let legacyPins = 0;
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
    async pinSkills(_context, claim, skills) {
      const entry = runs.get(claim.definition.runId)!.entries.find(item => item.row.id === claim.row.id)!;
      assert.equal(entry.frozenSkills, undefined);
      entry.frozenSkills = structuredClone(skills);
      legacyPins++;
      return true;
    },
  };
  let version = 2;
  let lookedUp = 0;
  let expectedJudgeInput = 'Get order status';
  let customAnswer = JSON.stringify({ score: 0, reason: 'The case earned zero' });
  const capturedRubrics: (string | undefined)[] = [];
  const custom: CustomEvaluator = { id: 'rubric-a', name: 'Rubric', description: '', category: 'traj', status: 'ready',
    evaluatorType: 'LLM', llmConfig: { systemPrompt: 'Pinned rubric {{ input }}', model: 'model-id' } };
  const create = () => createNativeTrajectory({
    executionProjection,
    async freezeSkills() { return [{ name: 'order', version, content: 'Rubric revision ' + version, actions: [] }]; },
    evaluators: createBuiltinEvaluatorRegistry({
      async readSkill() { throw new Error('worker must use the snapshot'); },
      async judge(_scope, request) {
        if (request.sessionTitle === 'task-completion-key-points') return '{"root_causes":[]}';
        capturedRubrics.push(request.user.match(/Rubric revision (\d+)/)?.[1]);
        return JSON.stringify({ reason: 'No match', key_point_findings: [{ content: 'Shipping', score: 0 }] });
      },
    }),
    async freeze() { return { traceId, revision: trace.revision, artifact }; },
    async readFrozenSpans() { return trace.spans; },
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
    async judge(ctx, prompt, model, system) {
      assert.equal(ctx.principalId, 'actor');
      if (system?.startsWith('Identify the output')) {
        const candidates = JSON.parse(prompt).outputs;
        assert.equal(candidates[0].text, 'Order A arrived on Tuesday');
        return '{"index":0}';
      }
      assert.equal(model, 'model-id');
      assert.equal(system, 'Pinned rubric ' + expectedJudgeInput);
      assert.doesNotMatch(prompt, /Pinned rubric/);
      return customAnswer;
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
  assert.deepEqual(capturedRubrics.sort(), ['2', '2', '3']);
  assert.equal(result.resultEvaluationScore, 0);
  assert.equal(result.customEvaluationScore, 0);
  assert.deepEqual(result.customEvaluations, [{ evaluatorId: 'rubric-a', evaluatorName: 'Rubric',
    evaluatorVersion: 'v2', score: 0, reason: 'The case earned zero' }]);
  const report = await other.experiments.report(context, experiment.experimentId);
  assert.ok(report.results.some(item => item.evaluator.key === 'rubric-a' && item.evaluator.version === 'v2'
    && item.status === 'scored' && item.score === 0));
  assert.ok(report.experiment.plan.evaluators.some(item => item.key === 'rubric-a' && item.version === 'v2'));
  assert.doesNotMatch(JSON.stringify(await other.standalone.listRuns(context, {})), /Pinned rubric|systemPrompt/);
  const legacyEntry = runs.get(standalone.evaluatorRunId)!.entries[0];
  delete legacyEntry.frozenSkills;
  for (version of [4, 5]) {
    legacyEntry.row = { ...legacyEntry.row, status: 'pending' };
    assert.equal(await other.workOnce({ ...context, principalId: 'worker' }), true);
  }
  assert.equal(legacyPins, 1);
  assert.deepEqual(capturedRubrics.slice(-2), ['4', '4']);
  for (const [answer, expected] of [
    ['{"score":0.8,"reason":"ok"}', 0.8], ['{"score":80}', 0.8], ['{"overall_score":80,"reason":"ok"}', 0.8],
    ['before ```json\n{"final_score":"1"}\n``` after', 1], ['score: 1/100', 0.01],
    ['因此，应该给出[96]是合理的评分', 0.96], ['{"评分":120}', 1], ['{"rating":-5}', 0],
    ['因此，订单中共有2件商品。评分：85/100', 0.85], ['因此，订单中共有2件商品。', null], ['评分：85/100', 0.85],
    ['因此，应该给出[96]是合理的评分。评分：85/100', 0.85],
    ['Score: 85. The response is correct.', 0.85], ['评分：85/100.5', null],
    ['物流评分：20/100。最终评分：85/100。', 0.85], ['分项评分：20/100。总评分：85/100。', 0.85],
    ['最终评分：1%', 0.01], ['评分：1/100', 0.01], ['评分：0.5％', 0.005],
    ['评分：1 分（满分 100 分）', 0.01], ['评分：1星（满分5星）', null], ['评分：1/5', null],
    ['评分：1分（满分5分）', null], ['物流评分：20/100。', null], ['评分：20。评分：85。', null],
    ['Delivery score: 20/100. Final score: 85/100.', 0.85], ['2 observations without a score', null],
  ] as const) {
    customAnswer = answer;
    legacyEntry.row = { ...legacyEntry.row, status: 'pending' };
    assert.equal(await other.workOnce(context), true);
    const row = (await other.standalone.listResults(context, { runId: standalone.evaluatorRunId })).results
      .find(item => item.id === legacyEntry.row.id)!;
    assert.equal(row.customEvaluationScore, expected, answer);
    assert.equal(row.customEvaluations?.[0].score, expected, answer);
    if (expected === null) assert.equal(row.customEvaluations?.[0].errorCode, 'TRAJECTORY_INVALID_JUDGE_RESULT');
    const experimentEntry = runs.get(experiment.experimentId)!.entries[0];
    experimentEntry.row = { ...experimentEntry.row, status: 'pending' };
    assert.equal(await other.workOnce(context), true);
    const result = (await other.experiments.report(context, experiment.experimentId)).results.find(item => item.evaluator.key === custom.id)!;
    assert.equal(result.status === 'scored' ? result.score : null, expected, answer);
  }
  // Older paired records could copy the dataset input into caseInput when the Trace had no input.
  legacyEntry.evidence = { ...legacyEntry.evidence!, caseInput: 'Unrelated case', datasetInput: 'Unrelated case' };
  legacyEntry.row = { ...legacyEntry.row, status: 'pending' };
  assert.equal(await other.workOnce(context), true);
  assert.equal(legacyEntry.row.customEvaluationScore, null);
  assert.equal(legacyEntry.row.customEvaluations?.[0].errorCode, 'EXPERIMENT_CUSTOM_DATASET_INPUT_MISMATCH');

  const delivered = await other.standalone.submit(context, { ...draft, evaluators: [custom.id] }, 'deliverable');
  const deliveredRun = runs.get(delivered.evaluatorRunId)!;
  const pinned = deliveredRun.run.customEvaluators![0];
  deliveredRun.run.customEvaluators = [{ ...pinned, systemPrompt: 'Pinned rubric {{ output }}' }];
  trace.spans.push({ traceId, spanId: 'd'.repeat(16), parentSpanId: spanId, name: 'render-result',
    startTimeUnixNano: '1', endTimeUnixNano: '2', attributes: { kind: 'llm', output: 'Order A arrived on Tuesday' } });
  expectedJudgeInput = 'Order A arrived on Tuesday';
  customAnswer = '{"score":89,"reason":"Reviewed the actual answer"}';
  assert.equal(await other.workOnce(context), true);
  assert.equal(deliveredRun.entries[0].row.customEvaluationScore, 0.89);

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
  const result = await judgeCustomTrajectory(context, withSkill, paired, async (ctx, prompt, _model, _system, tools) => {
    assert.match(prompt, /Compare Matched case against Sent/u);
    assert.ok(!prompt.includes(bundle.digest));
    assert.deepEqual(tools?.map(tool => tool.name), ['read_skill', 'run_skill']);
    const invoke = (i: number, skill: string, path: string) => tools![i].invoke(ctx, { skill, path }, { readOnly: false });
    await assert.rejects(invoke(1, 'other', 'scripts/verify.py'));
    assert.equal((await invoke(0, 'checks', 'reference.txt')).output, 'Attachment marker');
    assert.equal((await invoke(1, 'checks', 'scripts/verify.py')).output, 'Script marker');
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

test('recorded trajectory judges gate paired tasks and withhold unrequested references through Skill calls', async () => {
  const expectedOutput = 'reference-canary';
  const pair = { ...evidence, caseInput: 'Replayed: Get  order status', datasetInput: 'Get order status', expectedOutput };
  const evaluator = { id: 'custom', version: 'v2', name: 'Rubric', systemPrompt: 'Review {{output}}', userPrompt: 'Task {{input}}',
    skills: [{ name: 'review', rubric: 'Inspect the output', bundle: { ...artifact, projectId: context.projectId, sizeBytes: 24 } }] };
  const skip = async () => assert.fail('Mismatched pair must not invoke the judge');
  for (const caseInput of ['Different task', '']) {
    const result = await judgeCustomTrajectory(context, evaluator, { ...pair, caseInput }, skip, undefined, 'recorded');
    assert.equal(result.score, null);
    assert.equal(result.errorCode, 'EXPERIMENT_CUSTOM_DATASET_INPUT_MISMATCH');
  }
  await assert.rejects(judgeCustomTrajectory(context, evaluator, pair, async () => '{"score":80}', undefined, 'recorded'),
    /必须返回有效的 verdict、summary 和 score/);
  let calls = 0;
  const result = await judgeCustomTrajectory(context, evaluator, pair, async (ctx, prompt, _model, system, tools) => {
    assert.equal(system, 'Review Sent');
    assert.ok(prompt.includes('Task ' + pair.caseInput));
    assert.ok(!prompt.includes(expectedOutput));
    assert.ok(!prompt.includes(pair.referenceTrajectory));
    calls++;
    assert.equal((await tools![0].invoke(ctx, { skill: 'review', path: 'file' }, { readOnly: false })).output, 'observation');
    return '{"score":0.8,"verdict":"pass","summary":"Verified","points":[{"label":"Observed","score":0.8,"evidence":{"md":"Tool output"}}]}';
  }, async (_ctx, _bundle, _op, _path, input) => {
    assert.ok(!input.includes(expectedOutput));
    assert.ok(!input.includes('expectedOutput'));
    assert.deepEqual(JSON.parse(input).steps, pair.steps);
    return 'observation';
  }, 'recorded');
  assert.equal(result.score, 0.8);
  assert.equal(calls, 1);
  assert.deepEqual(result.output?.points, [{ label: 'Observed', score: 80, evidence: { md: 'Tool output' } }]);
  await judgeCustomTrajectory(context, { ...evaluator, userPrompt: '{{reference_output}}' }, pair, async (_, prompt) => {
    assert.ok(prompt.includes(expectedOutput));
    return '{"score":80,"verdict":"pass","summary":"Verified"}';
  }, undefined, 'recorded');
});
