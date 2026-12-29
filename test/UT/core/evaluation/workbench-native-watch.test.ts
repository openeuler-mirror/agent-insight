import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { ObservationTraceDetail } from '../../../../packages/core/observation/interfaces/trace-service';
import { createBuiltinEvaluatorRegistry } from '../../../../extensions/evaluation/evaluators';
import { createNativeWorkbench, matchWorkbenchTrace } from '../../../../packages/core/evaluation/application/workbench-native';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkbenchRecords } from '../../../../packages/core/evaluation/adapters/workbench-native-postgresql';
import { createAgentEvaluationVersionStorage } from '../../../../packages/core/evaluation/adapters/agent-evaluation-version-storage';
import { workbenchExperimentCommand } from '../../../../packages/core/evaluation/validation/workbench-evaluation-input';
import { readSchemaPlan } from '../../../../packages/core/foundation/storage/schema/schema-plan';
import { migrateSqlite } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance';
import { createSqliteRunner } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
const asset = { name: 'order-skill', version: 2 };
const reference = { id: 'order', input: 'Where is order 9?', expectedOutput: 'Shipped' };
const traceId = 'a'.repeat(32);
const revision = 'b'.repeat(64);
function detail(version: number, role = 'assistant') {
  return {
    traceId, revision, status: 'success', startedAt: '2026-11-29T12:00:00.000Z', rootSpanId: '1'.repeat(16),
    spans: [
      { spanId: '1'.repeat(16), attributes: { input: 'Where is order 9?', 'skill.name': asset.name, 'skill.version': version } },
      { spanId: '2'.repeat(16), parentSpanId: '1'.repeat(16), attributes: { role, content: 'Shipped' } },
    ],
  } as unknown as ObservationTraceDetail;
}
test('Watch Mode matches exact Skill version and a unique pinned case with a real output span', () => {
  assert.deepEqual(matchWorkbenchTrace(detail(2), asset, [reference]), {
    caseId: 'order', traceId, revision, spanId: '2'.repeat(16),
  });
  assert.equal(matchWorkbenchTrace(detail(1), asset, [reference]), undefined);
  assert.equal(matchWorkbenchTrace(detail(2, 'user'), asset, [reference]), undefined);
  assert.equal(matchWorkbenchTrace(detail(2), asset, [reference, { ...reference, id: 'duplicate' }]), undefined);
  assert.equal(matchWorkbenchTrace({ ...detail(2), status: 'running' }, asset, [reference]), undefined);
});

test('Workbench A/B scores only the selected case using both pinned Skill versions', async t => {
  const context = { projectId: 'project', workspaceId: 'project', principalId: 'owner', requestId: 'test' };
  const dataset = { id: 'orders', revision: '1', digest: 'sha256:' + revision };
  const runs: Array<{ prompt: string; version: number; files: Readonly<Record<string, string>>; caseId: string }> = [];
  const traceFor = (version: number) => String(version).repeat(32);
  const target = { key: 'host-build', version: '3', platform: 'opencode', hostname: 'local', agent: 'build',
    models: ['local/main'], maxTimeoutSeconds: 300, maxConcurrency: 1, supportsSkillSnapshot: true, supportsTriggerRouting: false,
    selection: { clientId: 'host', platform: 'opencode', agent: 'build' } };
  const directory = await mkdtemp(join(tmpdir(), 'workbench-ab-test-'));
  const database = join(directory, 'platform.sqlite');
  const plan = readSchemaPlan('packages/core/foundation/storage/schema/transactional/sqlite/upgrades');
  await migrateSqlite(database, plan);
  const runner = createSqliteRunner(database, plan);
  t.after(async () => { await runner.close(); await rm(directory, { recursive: true, force: true }); });
  const custom = { key: 'rubric', version: 'v2' };
  let rubric = 'original rubric';
  let prompt = '{{dataset_input}} / {{output}}';
  let judgement = '{"score":0.85,"reason":"Checked"}';
  let judgeFailure = false;
  let judgeCalls = 0;
  const agentVersions = createAgentEvaluationVersionStorage(runner);
  let dispatchFailed = false;
  let skillFilePrefix = 'Pinned version ';
  let traceCalls = 0;
  const evaluators = createBuiltinEvaluatorRegistry();
  async function verifyReplay<R>(invoke: () => Promise<R>, differentTarget?: () => Promise<R>) {
    let unavailable = true;
    Object.assign(evaluators, { sandbox: { async prepare() {
      if (unavailable) throw new Error('grading unavailable');
      return 'ready';
    } } });
    try {
      await assert.rejects(invoke(), /grading unavailable/);
      assert.equal(await app.workOnce(context), false);
      unavailable = false;
      const [first, concurrent] = await Promise.all([invoke(), invoke()]);
      assert.deepEqual(concurrent, first);
      unavailable = true;
      assert.deepEqual(await invoke(), first);
      if (differentTarget) await assert.rejects(differentTarget(),
        (error: unknown) => error instanceof ApplicationError && error.definition.code === 'WORKBENCH_IDEMPOTENCY_CONFLICT');
      return first;
    } finally {
      Reflect.deleteProperty(evaluators, 'sandbox');
    }
  }
  const app = createNativeWorkbench({
    reporter: { capture: () => ({ response: { code: 'EXPERIMENT_SKILL_DISPATCH_FAILED', message: 'Dispatch failed', error_id: 'error-1' } }) },
    triggerActivity: { listConfigurations: async () => ['llm'], selectConfiguration: async () => 'llm', detect: async () => true },
    agentVersions,
    records: createWorkbenchRecords(runner),
    benchmark: {
      async listDatasets() {
        return ['ready', 'preparing'].map(status => ({ ...dataset, id: 'harbor-' + status, name: 'SWE-bench',
          caseCount: 2, benchmark: { adapterKey: 'harbor', status } }));
      },
      async listExperiments(_ctx, _ids, skill) {
        assert.equal(skill?.name, asset.name);
        return [true, false].map(compare => ({
          id: 'benchmark-native-' + compare, name: 'Skill run', state: 'completed', createdAt: '2020-01-01T00:00:00Z',
          plan: { caseIds: ['id1', 'id2'], agentSkill: { ...asset, compare } },
        }));
      },
    },
    catalog: {
      async getSkill() { return { versions: [{ version: 2 }, { version: 3 }] }; },
      async getVersion(_context, name, version) {
        return { name, version, content: skillFilePrefix + version, skill: { digest: 'sha256:' + 'a'.repeat(64) }, fileContents: { 'SKILL.md': skillFilePrefix + version } };
      },
    },
    datasets: {
      async list() { return { items: [] }; },
      async get() { return { ...dataset, datasetKind: 'ideal_output', cases: [{ ...reference, values: { should_trigger: true } }, { ...reference, id: 'unselected', values: { should_trigger: false } }] }; },
    },
    evaluators,
    customEvaluators: {
      list: async () => [{ ...custom, required: ['output'], source: 'custom' }],
      resolve: async () => ({ id: custom.key, name: 'Rubric', version: custom.version, systemPrompt: rubric, userPrompt: prompt }),
      recordTrace: async (scope, entry) => {
        assert.equal(scope.principalId, 'owner');
        assert.ok(entry.caseId);
        return (++traceCalls).toString(16).padStart(32, '0');
      },
      judge: async (_context, _prompt, _model, system) => {
        assert.equal(system, 'original rubric');
        judgeCalls++;
        if (judgeFailure) throw new ApplicationError({ code: 'MODEL_COMPLETION_INVALID_RESPONSE',
          category: 'upstream-failure', safeMessage: 'The model did not return a complete message.', retryable: false });
        return judgement;
      },
    },
    evidence: { async readOutputs(_context, source) {
      return { outputs: new Map([[source.spanId, 'Shipped']]), input: 'Different question',
        artifact: { ...dataset, projectId: context.projectId, sizeBytes: 10 } };
    } },
    observation: {},
    device: {
      async targets() { return [target]; },
      async execute(_context, input) {
        if (dispatchFailed) throw new Error('delivery');
        assert.equal(input.timeoutMs, 300_000);
        assert.equal(input.deviceSelection.model, 'local/main');
        assert.ok(input.skillExecution.skill);
        const { version, files } = input.skillExecution.skill;
        runs.push({ prompt: input.prompt, version, files, caseId: input.caseId });
        return { text: version === 2 ? 'Shipped' : 'Waiting', traceId: traceFor(version), artifacts: [] };
      },
    },
  } as Parameters<typeof createNativeWorkbench>[0]);
  const draft = {
    preset: 'skill-ab' as const, traceSource: 'generate' as const, dataset, caseIds: [reference.id], compareVersion: 3, executionTarget: target.key, model: 'local/main',
    evaluators: [{ key: 'preset-text-exact-match', version: '1.0.0' }, custom],
  };
  await assert.rejects(app.service.createExperiment(context, asset, { ...draft, agentTimeoutSeconds: 301 }, 'comparison-oversized'),
    /timeout exceeds the execution target limit/);
  const created = await app.service.createExperiment(context, asset, { ...draft, agentTimeoutSeconds: 300, executionConcurrency: 1 }, 'comparison');
  assert.equal(created.experiment.caseCount, 1);
  assert.deepEqual(created.selectedCaseIds, [reference.id]);
  const listed = await app.service.listExperiments(context, asset);
  assert.deepEqual(listed.datasets.map(item => [item.id, item.datasetKind, item.eligiblePresets]), [['harbor-ready', 'benchmark', ['use-case', 'skill-ab']]]);
  assert.deepEqual(listed.experiments.slice(1).map(item => [item.preset, item.caseCount]), [['skill-ab', 2], ['use-case', 2]]);
  assert.deepEqual(listed.evaluators.find(item => item.key === custom.key)?.eligiblePresets, ['use-case', 'skill-ab']);
  rubric = 'later revision';
  await verifyReplay(() => app.service.startExperiment(context, created.experiment.id, 'start-comparison'));
  for (let index = 0; index < 2; index++) assert.equal(await app.workOnce(context), true);
  assert.deepEqual(runs.map(({ prompt, version, files }) => [prompt, version, files['SKILL.md']]),
    [[reference.input, 2, 'Pinned version 2'], [reference.input, 3, 'Pinned version 3']]);
  const report = await app.service.reportExperiment(context, created.experiment.id);
  assert.equal(report.experiment.state, 'completed');
  assert.deepEqual(report.skillComparison, {
    versionA: 2, versionB: 3, casePairs: [{ caseA: 'order:a', caseB: 'order:b' }],
  });
  assert.equal(report.job?.totalCases, 2);
  assert.deepEqual((await app.service.listExperiments(context, asset)).experiments.map(item => item.id),
    [created.experiment.id, 'benchmark-native-true', 'benchmark-native-false']);
  assert.deepEqual((await app.service.listExperiments(context, { ...asset, version: 3 })).experiments, []);
  assert.deepEqual(report.results.map(row => row.status === 'scored' ? row.score : null), [100, 85, 0, 85]);
  const cases = await app.service.experimentCases(context, created.experiment.id);
  assert.deepEqual(cases.cases.map(row => [row.comparisonSide, row.actualOutput, row.traceId]),
    [['a', 'Shipped', traceFor(2)], ['b', 'Waiting', traceFor(3)]]);
  const targetResult = cases.results.find(row => row.caseId === 'order:a' && row.evaluator.key === custom.key)!;
  assert.match(targetResult.evaluationTraceId!, /^[a-f0-9]{32}$/);
  assert.notEqual(targetResult.evaluationTraceId, cases.results.find(row => row.caseId === 'order:b' && row.evaluator.key === custom.key)?.evaluationTraceId);
  const siblings = cases.results.filter(row => row.id !== targetResult.id);
  for (const [index, answer] of ['invalid', '{"score":93}'].entries()) {
    judgement = answer;
    const key = 'rescore-' + index;
    await verifyReplay(() => app.service.retryResult(context, created.experiment.id, targetResult.id, key),
      () => app.service.retryResult(context, created.experiment.id, siblings[0].id, key));
    assert.deepEqual((await app.service.experimentCases(context, created.experiment.id)).results, siblings);
    const before = judgeCalls;
    assert.equal(await app.workOnce(context), true);
    assert.equal(judgeCalls, before + 1);
    const after = (await app.service.experimentCases(context, created.experiment.id)).results;
    assert.deepEqual(after.filter(row => row.id !== targetResult.id), siblings);
    const replacement = after.find(row => row.id === targetResult.id)!;
    assert.equal(replacement.status, index ? 'scored' : 'unscored');
    assert.equal(replacement.score, index ? 93 : undefined);
    assert.equal(replacement.traceId, targetResult.traceId);
    if (index) assert.notEqual(replacement.evaluationTraceId, targetResult.evaluationTraceId);
    assert.equal(runs.length, 2);
  }
  const rerun = (index: number) => app.service.retryComparisonCase(context, created.experiment.id, cases.cases[index].id, 'rerun-b');
  assert.equal((await verifyReplay(() => rerun(1), () => rerun(0))).state, 'queued');
  assert.equal(await app.workOnce(context), true);
  assert.equal(runs.length, 3);
  assert.equal(runs[2].version, 3);
  assert.notEqual(runs[2].caseId, runs[1].caseId);
  const archived = await app.service.createExperiment(context, asset, {
    preset: 'use-case', traceSource: 'existing', dataset, evaluators: draft.evaluators,
    evidence: [{ caseId: reference.id, traceId, revision, spanId: '2'.repeat(16), executionSpanId: '1'.repeat(16) }],
  }, 'selected-recorded-trace');
  await app.service.startExperiment(context, archived.experiment.id, 'score-recorded-trace');
  assert.equal(await app.workOnce(context), true);
  const recorded = await app.service.reportExperiment(context, archived.experiment.id);
  assert.equal(recorded.results[0].score, 100);
  assert.equal(recorded.results[1].reason, 'EXPERIMENT_CUSTOM_DATASET_INPUT_MISMATCH');
  const scoped = await app.readCaseEvidence(context, archived.experiment.id, reference.id);
  assert.equal(scoped.detail.cases[0].executionSpanId, '1'.repeat(16));

  const direct = {
    preset: 'use-case', traceSource: 'existing', evidence: [{ caseId: traceId, traceId, revision, spanId: '2'.repeat(16) }],
  } as const;
  await assert.rejects(app.service.createExperiment(context, asset, { ...direct, evaluators: [draft.evaluators[0]] },
    'missing-reference'), /result evaluators/);
  rubric = 'original rubric';
  prompt = '{{input}} / {{output}}';
  const noDataset = await app.service.createExperiment(context, asset, { ...direct, evaluators: [custom] }, 'only-trace');
  await app.service.startExperiment(context, noDataset.experiment.id, 'score-only-trace');
  assert.equal(await app.workOnce(context), true);
  const history = await app.service.experimentCases(context, noDataset.experiment.id);
  assert.deepEqual(history.cases.map(row => [row.input, row.actualOutput, row.expectedOutput, row.datasetCaseId]),
    [['Different question', 'Shipped', '', undefined]]);
  assert.equal(history.results[0].status, 'scored');
  assert.equal(history.cases[0].traceId, traceId);
  assert.equal(history.cases[0].executionSpanId, '2'.repeat(16));
  assert.equal(history.results[0].traceId, traceId);
  const prior = await app.readCaseEvidence(context, noDataset.experiment.id, traceId);
  assert.equal(prior.pinned?.revision, revision);
  assert.equal(prior.pinned?.traceId, traceId);
  assert.equal(prior.detail.cases[0].executionSpanId, undefined, 'diagnose the frozen Trace, not just the output span');
  assert.equal((await app.service.experimentCases(context, noDataset.experiment.id)).cases[0].executionSpanId, '2'.repeat(16));
  assert.equal(prior.skill, undefined, 'a selected Trace does not prove this Skill was executed');
  assert.match(history.results[0].evaluationTraceId!, /^[a-f0-9]{32}$/);
  judgeFailure = true;
  const failedJudge = await app.service.createExperiment(context, asset, { ...direct, evaluators: [custom] }, 'failed-judge-trace');
  await app.service.startExperiment(context, failedJudge.experiment.id, 'score-failed-judge-trace');
  assert.equal(await app.workOnce(context), true);
  const failedPage = await app.service.experimentCases(context, failedJudge.experiment.id);
  assert.equal(failedPage.cases[0].state, 'failed');
  assert.equal(failedPage.cases[0].progress?.evaluators[0].state, 'failed');
  assert.equal(failedPage.results[0].failureCode, 'MODEL_COMPLETION_INVALID_RESPONSE');
  assert.equal(failedPage.results[0].reason, 'The model did not return a complete message.');
  judgeFailure = false;
  const withAnswer = await app.service.createExperiment(context, asset, {
    ...direct, evidence: [{ ...direct.evidence[0], referenceOutput: 'Shipped' }], evaluators: [draft.evaluators[0]],
  }, 'trace-with-answer');
  await app.service.startExperiment(context, withAnswer.experiment.id, 'score-with-answer');
  assert.equal(await app.workOnce(context), true);
  const fromTrace = await app.service.reportExperiment(context, withAnswer.experiment.id);
  assert.equal(fromTrace.experiment.plan.dataset, undefined);
  assert.equal(fromTrace.experiment.plan.mode, 'score_only');
  assert.equal(fromTrace.experiment.plan.evidence[0].referenceOutput, 'Shipped');
  assert.equal(fromTrace.results[0].score, 100);
  assert.equal(runs.length, 3);

  await t.test('trigger scoring keeps the fixed evaluator and also runs selected built-ins', async () => {
    const created = await app.service.createExperiment(context, asset, {
      preset: 'trigger', traceSource: 'generate', dataset, caseIds: ['order', 'unselected'],
      executionTarget: 'model-trigger', model: 'llm', evaluators: [draft.evaluators[0]],
    }, 'trigger-plus');
    await app.service.startExperiment(context, created.experiment.id, 'start-trigger');
    for (let i = 0; i < 2; i++) assert.equal(await app.workOnce(context), true);
    const scored = await app.service.experimentCases(context, created.experiment.id);
    assert.deepEqual(scored.results.map(row => [row.evaluator.key, row.score]), [
      ['preset-skill-trigger', 100], ['preset-text-exact-match', 100],
      ['preset-skill-trigger', 0], ['preset-text-exact-match', 0],
    ]);
    const evidence = await app.readCaseEvidence(context, created.experiment.id, 'unselected');
    assert.equal(evidence.trigger?.description, 'Pinned version 2');
    assert.deepEqual(evidence.skill, { ...asset, digest: 'sha256:' + 'a'.repeat(64) });
    assert.equal(evidence.detail.cases[0].traceId, undefined);
    assert.equal(evidence.detail.cases[0].actualOutput, 'trigger');
    skillFilePrefix = 'Different description ';
    const changed = await app.readCaseEvidence(context, created.experiment.id, 'unselected');
    skillFilePrefix = 'Pinned version ';
    assert.equal(changed.skill, undefined);
    assert.deepEqual(changed.trigger, evidence.trigger);

    const records = createWorkbenchRecords(runner);
    const round = { taskId: 'task', round: 1, maxRounds: 1, sourceExperimentId: 'base' };
    for (const replay of [false, true]) {
      await records.changeExperiment(context, created.experiment.id, undefined, current => ({ experiment: {
        ...current, optimization: replay ? undefined : round, replayedDraft: replay ? round : undefined,
      }, result: null }));
      const candidate = await app.readCaseEvidence(context, created.experiment.id, 'unselected');
      assert.deepEqual(candidate.trigger, evidence.trigger);
      assert.equal(candidate.skill, undefined);
    }
  });

  await t.test('case diagnosis uses the saved result IDs and only the exact delivered Skill files', async () => {
    const { experiment } = await app.service.createExperiment(context, asset, { preset: 'use-case', traceSource: 'generate',
      dataset, caseIds: [reference.id], executionTarget: target.key, model: 'local/main', agentTimeoutSeconds: 300,
      evaluators: [draft.evaluators[0]] }, 'diagnosis');
    await app.service.startExperiment(context, experiment.id, 'start-diagnosis');
    assert.equal(await app.workOnce(context), true);
    const evidence = await app.readCaseEvidence(context, experiment.id, reference.id);
    assert.equal(evidence.detail.cases[0].traceId, traceFor(asset.version));
    assert.match(evidence.detail.results[0].id, /^[a-f0-9]{64}$/);
    assert.deepEqual(evidence.detail, await app.service.experimentCases(context, experiment.id, reference.id));
    assert.deepEqual(evidence.skill, { ...asset, digest: 'sha256:' + 'a'.repeat(64) });
    assert.equal(JSON.stringify(evidence).includes('Pinned version'), false);
    skillFilePrefix = 'Changed version ';
    assert.equal((await app.readCaseEvidence(context, experiment.id, reference.id)).skill, undefined);
    skillFilePrefix = 'Pinned version ';
  });

  await t.test('failed Skill delivery exposes the execution error and leaves every score empty', async () => {
    dispatchFailed = true;
    const created = await app.service.createExperiment(context, asset, { preset: 'use-case', traceSource: 'generate',
      dataset, caseIds: [reference.id], executionTarget: target.key, model: 'local/main', evaluators: draft.evaluators }, 'dispatch');
    await app.service.startExperiment(context, created.experiment.id, 'start-dispatch');
    assert.equal(await app.workOnce(context), true);
    const failed = await app.service.experimentCases(context, created.experiment.id);
    assert.equal(failed.cases[0].state, 'failed');
    assert.deepEqual(failed.cases[0].failure, { code: 'EXPERIMENT_SKILL_DISPATCH_FAILED', message: 'Dispatch failed', errorId: 'error-1' });
    assert.deepEqual(failed.results.map(row => row.status), ['unscored', 'unscored']);
    dispatchFailed = false;
  });

  await t.test('a device run keeps the selected Agent version independently of the pinned Skill', async () => {
    const versions = await agentVersions.listVersions(context, { platform: 'opencode', agentName: 'build' });
    const { id, revision, digest } = versions.versions[0];
    const agentVersion = { id, revision, digest };
    const payload = { preset: 'use-case', traceSource: 'generate', version: asset.version, dataset, caseIds: [reference.id],
      executionTarget: target.key, model: 'local/main', evaluators: [draft.evaluators[0]], agentVersion };
    const parse = (changes: Record<string, unknown>) => workbenchExperimentCommand(asset.name, { ...payload, ...changes }).draft;
    const selected = parse({});
    assert(selected.traceSource === 'generate');
    assert.deepEqual(selected.agentVersion, agentVersion);
    assert.throws(() => parse({ agentVersion: { ...agentVersion, digest: 'invalid' } }));
    assert.throws(() => parse({ preset: 'trigger' }));
    assert.throws(() => parse({ traceSource: 'existing', evidence: [{ caseId: reference.id, traceId, revision, spanId: 'span' }] }));
    const other = await agentVersions.listVersions(context, { platform: 'opencode', agentName: 'other' });
    await assert.rejects(app.service.createExperiment(context, asset, parse({ agentVersion: other.versions[0] }), 'wrong-agent'),
      /unavailable for this Agent/);
    const pinned = await app.service.createExperiment(context, asset, selected, 'pinned');
    const copy = await app.service.copyExperiment(context, pinned.experiment.id, 'rerun');
    for (const experimentId of [pinned.experiment.id, copy.id]) {
      const { experiment } = await app.service.reportExperiment(context, experimentId);
      assert.equal(experiment.skill?.version, asset.version);
      assert(experiment.plan.mode === 'device_execute_then_score');
      assert.deepEqual(experiment.plan.agentVersion, agentVersion);
    }
    const unrecorded = await app.service.createExperiment(context, asset, parse({ agentVersion: undefined }), 'unrecorded');
    const { experiment } = await app.service.reportExperiment(context, unrecorded.experiment.id);
    assert(experiment.plan.mode === 'device_execute_then_score');
    assert.equal(experiment.plan.agentVersion, undefined);
  });
});

for (const preset of ['use-case', 'skill-ab', 'trigger'] as const) {
  test('Workbench ' + preset + ' refills a bounded execution pool and saves out-of-order results', { timeout: 8000 }, async t => {
    const context = { projectId: 'project', workspaceId: 'project', principalId: 'owner', requestId: 'test' };
    const directory = await mkdtemp(join(tmpdir(), 'workbench-concurrency-'));
    const database = join(directory, 'platform.sqlite');
    const plan = readSchemaPlan('packages/core/foundation/storage/schema/transactional/sqlite/upgrades');
    await migrateSqlite(database, plan);
    const runner = createSqliteRunner(database, plan);
    t.after(async () => { await runner.close(); await rm(directory, { recursive: true, force: true }); });
    const dataset = { id: 'orders', revision: '1', digest: 'sha256:' + revision };
    const cases = ['one', 'two', 'three'].map((id, i) => ({
      id, input: id, expectedOutput: id, values: { should_trigger: i !== 1 },
    }));
    const calls: string[] = [];
    const gate = () => ({ started: Promise.withResolvers<void>(), done: Promise.withResolvers<void>() });
    let gates = Array.from({ length: 3 }, gate);
    let failSecond = false;
    const links = new Map<string, string>();
    let lookup: ReturnType<typeof gate> | undefined;
    const records = createWorkbenchRecords(runner);
    let active = 0;
    let peak = 0;
    async function run(label: string) {
      const current = gates[calls.length];
      calls.push(label);
      peak = Math.max(peak, ++active);
      current?.started.resolve();
      await current?.done.promise;
      active--;
    }
    const app = createNativeWorkbench({
      records, observation: {}, evidence: {},
      catalog: { async getVersion() { return { fileContents: { 'SKILL.md': 'Lookup orders' } }; } },
      datasets: { async get() { return { ...dataset, cases }; } },
      evaluators: createBuiltinEvaluatorRegistry(),
      reporter: { capture(error) {
        if (!(error instanceof Error && error.message === 'test device failure')) throw error;
        return { response: { code: 'DEVICE_FAILED', message: 'test device failure' } };
      } },
      device: {
        async targets() { return [{ key: 'device', version: '5', maxConcurrency: 2, selection: { agent: 'build' } }]; },
        async execute(_context, input) {
          assert.equal(input.parallelCases, true);
          await run(input.prompt + ':' + input.skillExecution.skill!.version);
          if (failSecond && input.prompt === 'two') throw new Error('test device failure');
          assert.equal(input.needsTrace, false);
          const sourceTrial = { ...dataset, id: input.caseId, projectId: context.projectId, sizeBytes: 10 };
          links.set(sourceTrial.id, input.caseId.slice(0, 32));
          return { text: input.prompt, sourceTrial, traceUnavailable: true, artifacts: [] };
        },
        async resolveSourceTrace(owner, source) {
          assert.equal(owner.principalId, 'owner');
          lookup?.started.resolve();
          await lookup?.done.promise;
          return links.get(source.id);
        },
      },
      triggerActivity: {
        async selectConfiguration() { return 'model'; },
        async detect(_context, input) { await run(input.query); return input.query !== 'two'; },
      },
    } as Parameters<typeof createNativeWorkbench>[0]);
    const draft = { preset, traceSource: 'generate' as const, dataset, caseIds: cases.map(item => item.id),
      executionConcurrency: 2, ...(preset === 'skill-ab' && { compareVersion: 3 }),
      ...(preset === 'trigger' ? { executionTarget: 'model-trigger', model: 'model' } :
        { executionTarget: 'device', evaluators: [{ key: 'preset-text-exact-match', version: '1.0.0' }] }) };
    await assert.rejects(app.service.createExperiment(context, asset, { ...draft, executionConcurrency: preset === 'trigger' ? 101 : 3 }, 'too-wide'),
      /concurrency/);
    const { experiment: { id } } = await app.service.createExperiment(context, asset, draft, 'parallel');
    await app.service.startExperiment(context, id, 'start');
    const work = app.workOnce(context);
    t.after(() => gates.forEach(gate => gate.done.resolve()));
    await gates[1].started.promise;
    assert.equal(calls.length, 2);
    assert.equal(await app.workOnce(context), false);
    const states = async () => (await app.service.experimentCases(context, id)).cases.map(item => item.state);
    assert.deepEqual((await states()).slice(0, 3), ['running', 'running', 'queued']);
    gates[1].done.resolve();
    await gates[2].started.promise;
    // The answer slot can be reused while the previous answer is being graded.
    const mid = (await app.service.experimentCases(context, id)).cases;
    assert.equal(mid[2].state, 'running');
    if (preset !== 'trigger') assert.equal(mid[1].actualOutput, mid[1].input);
    for (let attempt = 0; attempt < 50 && (await states())[1] === 'running'; attempt++) {
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.deepEqual((await states()).slice(0, 3), ['running', 'completed', 'running']);
    gates[0].done.resolve();
    gates[2].done.resolve();
    assert.equal(await work, true);
    assert.equal(peak, 2);
    assert.deepEqual(calls, cases.flatMap(item => preset === 'trigger' ? [item.id] :
      preset === 'skill-ab' ? [item.id + ':2', item.id + ':3'] : [item.id + ':2']));
    const report = await app.service.reportExperiment(context, id);
    assert.equal(report.job?.completedCases, calls.length);
    assert.deepEqual(report.results.map(item => item.score), calls.map(() => 100));
    if (preset !== 'trigger') {
      assert.equal(report.traceLinksPending, true);
      const before = await app.service.experimentCases(context, id);
      assert.ok(before.cases.every(row => !row.traceId && row.progress?.traceLinkPending));
      assert.ok(!JSON.stringify(before).includes('sourceTrial'));
      const raw = await records.getExperiment(context, id);
      for (let i = 0; i < Math.ceil(calls.length / 4); i++) {
        assert.equal(await app.workOnce({ ...context, principalId: 'worker' }), true);
      }
      const linked = await app.service.experimentCases(context, id);
      const final = await app.service.reportExperiment(context, id);
      assert.equal(final.traceLinksPending, undefined);
      assert.equal(new Set(linked.cases.map(row => row.traceId)).size, raw.cases.length);
      for (const row of linked.cases) {
        const original = raw.cases.find(entry => entry.id === row.id)!;
        assert.equal(row.traceId, links.get(original.sourceTrial!.id));
        assert.equal(row.progress?.traceLinkPending, undefined);
        assert.equal(row.progress?.traceId, row.traceId);
        assert.equal(final.results.find(result => result.caseId === row.id)?.traceId, row.traceId);
      }
      assert.equal(calls.length, raw.cases.length);
      assert.equal(await app.workOnce(context), false);

      // Simulate rows written before Workbench tracked pending links.
      await records.changeExperiment(context, id, undefined, current => ({ experiment: { ...current,
        cases: current.cases.map((row, index) => index ? row : { ...row, runtimeTraceId: undefined, progress: undefined }) }, result: null }));
      assert.equal((await app.service.reportExperiment(context, id)).traceLinksPending, true);
      if (preset === 'skill-ab') {
        // A late lookup must never publish the previous A answer after a group rerun.
        lookup = gate();
        const oldLookup = app.workOnce(context);
        await lookup.started.promise;
        try {
          await app.service.retryComparisonCase(context, id, linked.cases[0].id, 'replace-a');
        } finally {
          lookup.done.resolve();
        }
        await oldLookup;
        const rerun = await app.service.experimentCases(context, id);
        assert.equal(rerun.cases[0].traceId, undefined);
        assert.equal(rerun.cases[0].actualOutput, undefined);
        assert.deepEqual(rerun.cases[1], linked.cases[1]);
        assert.equal(await app.workOnce(context), true);
        assert.equal(await app.workOnce(context), true);
        const refreshed = await app.service.experimentCases(context, id);
        assert.match(refreshed.cases[0].traceId!, /^[a-f0-9]{32}$/);
        assert.notEqual(refreshed.cases[0].traceId, linked.cases[0].traceId);
        assert.deepEqual(refreshed.cases[1], linked.cases[1]);
      } else {
        assert.equal(await app.workOnce(context), true);
        assert.equal((await app.service.experimentCases(context, id)).cases[0].traceId, linked.cases[0].traceId);
        // Exhausted links stay closed even on repeated reads.
        await records.changeExperiment(context, id, undefined, current => ({ experiment: { ...current,
          cases: current.cases.map((row, index) => index ? row : { ...row, runtimeTraceId: undefined,
            traceLink: { caseId: row.id, source: row.sourceTrial!, due: 1, deadline: 2 } }) }, result: null }));
        assert.equal(await app.workOnce(context), true);
        assert.equal((await app.service.reportExperiment(context, id)).traceLinksPending, undefined);
        assert.equal((await app.service.experimentCases(context, id)).cases[0].traceId, undefined);
        assert.equal(await app.workOnce(context), false);
        await app.service.retryResult(context, id, linked.results[0].id, 'rescore-after-timeout');
        assert.equal(await app.workOnce(context), true);
        assert.equal((await app.service.experimentCases(context, id)).cases[0].traceId, linked.cases[0].traceId);
        assert.equal(calls.length, raw.cases.length);
      }
    }
    if (preset === 'use-case') {
      failSecond = true;
      const copy = await app.service.copyExperiment(context, id, 'one-failure');
      await app.workOnce(context);
      const after = await app.service.experimentCases(context, copy.id);
      assert.deepEqual(after.cases.map(item => item.state), ['completed', 'failed', 'completed']);
      assert.deepEqual(after.cases.map(item => item.actualOutput), ['one', undefined, 'three']);
    }
    if (preset === 'trigger') {
      calls.length = 0;
      gates = [gate(), gate()];
      const copy = await app.service.copyExperiment(context, id, 'cancel');
      const cancelled = app.workOnce(context);
      await gates[1].started.promise;
      await app.service.cancelExperiment(context, copy.id);
      gates.forEach(gate => gate.done.resolve());
      await cancelled;
      assert.equal(calls.length, 2);
      assert.equal((await app.service.reportExperiment(context, copy.id)).experiment.state, 'cancelled');
    }
  });
}
