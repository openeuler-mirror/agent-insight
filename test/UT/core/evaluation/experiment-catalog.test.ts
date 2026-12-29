import { strict as assert } from 'node:assert';
import { test, type TestContext } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSchemaPlan } from '../../../../packages/core/foundation/storage/schema/schema-plan';
import { migrateSqlite } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance';
import { createSqliteRunner } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session';
import { createExperimentListIndex } from '../../../../packages/core/evaluation/adapters/experiment-list-postgresql';
import { createWorkbenchRecords } from '../../../../packages/core/evaluation/adapters/workbench-native-postgresql';
import { createExperimentCatalog } from '../../../../packages/core/evaluation/application/experiment-catalog';
import { createDatasetService } from '../../../../packages/core/evaluation/application/datasets';
import { createDatasetTransactions } from '../../../../packages/core/evaluation/adapters/dataset-transactions';
import { createBuiltinEvaluatorRegistry } from '../../../../extensions/evaluation/evaluators';
import { createNativeWorkbench, workbenchCatalog } from '../../../../packages/core/evaluation/application/workbench-native';
import { createSourceReplay, compareSkillRuns, optimizationSource, replaySkillExperiment } from '../../../../packages/core/evaluation/application/optimization-source';
import { workbenchExperimentCommand } from '../../../../packages/core/evaluation/validation/workbench-evaluation-input';
import type { NativeWorkbenchExperiment } from '../../../../packages/core/evaluation/interfaces/internal/workbench-native-records';

async function experimentWorkspace(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'experiment-catalog-'));
  const database = join(directory, 'platform.sqlite');
  const plan = readSchemaPlan('packages/core/foundation/storage/schema/transactional/sqlite/upgrades');
  await migrateSqlite(database, plan);
  const runner = createSqliteRunner(database, plan);
  t.after(async () => { await runner.close(); await rm(directory, { recursive: true, force: true }); });
  const ctx = { projectId: 'project', workspaceId: 'project', principalId: 'owner', requestId: 'test' };
  const records = createWorkbenchRecords(runner);
  return { runner, ctx, records };
}

test('Skill experiments paginate, filter and group by actual optimization lineage within an owner', async t => {
  const { runner, ctx, records } = await experimentWorkspace(t);
  const index = createExperimentListIndex(runner, false, true);
  const catalog = createExperimentCatalog({ list: async () => [] }, undefined, index, workbenchCatalog(records));
  const dataset = { id: 'orders', revision: '1', digest: 'sha256:' + 'a'.repeat(64) };
  const evaluator = { key: 'exact-match', version: '1' };
  const row = { id: 'q', input: 'status', expectedOutput: 'ok' };
  const base: NativeWorkbenchExperiment = {
    id: 'wb-native-exp-base', name: 'Check 100%', asset: { name: 'order-skill', version: 2 },
    draft: { preset: 'use-case', name: 'Check', traceSource: 'generate', dataset, caseIds: ['q'], executionTarget: 'host:build' },
    dataset, templates: [row], evaluators: [evaluator], createdAt: new Date().toISOString(), runId: 'job',
    runtime: { key: 'host:build', version: '3', timeoutMs: 30000, files: { 'SKILL.md': 'secret prompt' },
      deviceSelection: { platform: 'opencode', clientId: 'host', agent: 'build', model: 'local/main' } },
    cases: [{ ...row, templateId: 'q', state: 'completed', results: [{ status: 'scored', caseId: 'q', evaluator, score: 80, minimum: 0, maximum: 100 }] }],
  };
  const add = async (record: NativeWorkbenchExperiment) =>
    records.createExperiment(ctx, record, { key: record.id, digest: 'b'.repeat(64) });
  await add(base);
  await add({ ...base, id: 'gone', deleted: true });
  for (const taskId of ['task-a', 'task-b']) for (const round of [1, 2]) {
    await add({ ...base, name: 'iteration', id: taskId + round,
      optimization: { taskId, round, sourceExperimentId: base.id, maxRounds: 2 } });
  }
  const page = { offset: 0, limit: 10 };
  const result = await catalog.listExperiments(ctx, { ...page, group: 'task' });
  assert.equal(result.total, 3);
  assert.deepEqual(result.items.map(e => e.id).sort(), [base.id, 'task-a2', 'task-b2'].sort());
  const full = await catalog.listExperiments(ctx);
  assert.equal(full.items.length, 5);
  const group = await catalog.listExperiments(ctx, { ...page, taskId: 'task-a' });
  assert.equal(group.items.length, 2);
  const filtered = await catalog.listExperiments(ctx, { ...page, search: '100%' });
  assert.equal(filtered.items.length, 1);
  const experiment = filtered.items[0];
  assert.equal(experiment.listSummary?.overallScore, 80);
  assert.ok('skill' in experiment && 'skill' in group.items[0]);
  assert.equal(experiment.skill?.failedCases, 1);
  assert.equal(group.items[0].skill?.failedCases, undefined);
  const replayed = { ...base, id: 'replay', replayedDraft: group.items[0].optimization };
  assert.equal(optimizationSource(replayed), undefined);
  assert.equal(experiment.plan.mode, 'device_execute_then_score');
  assert.equal(experiment.plan.deviceSelection.model, 'local/main');
  assert.deepEqual(experiment.plan.caseIds, ['q']);
  assert.ok(!JSON.stringify(result).includes('secret prompt'));
  assert.equal((await catalog.listExperiments(ctx, { ...page, offset: 8 })).total, 5);
  assert.equal((await catalog.listExperiments(ctx, { ...page, kind: 'dataset', group: 'task', limit: 1 })).total, 3);
  assert.equal((await catalog.listExperiments(ctx, { ...page, kind: 'trace' })).total, 0);
  assert.equal((await catalog.listExperiments(ctx, { ...page, kind: 'skill', limit: 1 })).total, 5);
  assert.equal((await catalog.listExperiments({ ...ctx, principalId: 'other' }, page)).total, 0);
});


export function verificationSource(): NativeWorkbenchExperiment {
  const dataset = { id: 'orders', revision: '1', digest: 'sha256:' + 'a'.repeat(64) };
  const evaluator = { key: 'exact', version: '1' };
  const templates = ['ok', 'no'].map(id => ({ id, input: id, expectedOutput: id }));
  return {
    id: 'wb-native-exp-base', name: 'Check', asset: { name: 'order-skill', version: 2 },
    draft: { preset: 'use-case', name: 'Check', traceSource: 'generate', dataset, caseIds: ['ok', 'no'], executionTarget: 'host:build' },
    dataset, templates, evaluators: [evaluator], createdAt: new Date().toISOString(), runId: 'job',
    runtime: { key: 'host:build', version: '3', timeoutMs: 30000, files: { 'SKILL.md': 'original' },
      deviceSelection: { platform: 'opencode', clientId: 'host', agent: 'build', model: 'local/main' } },
    cases: templates.map(item => ({ ...item, templateId: item.id, state: 'completed', runtimeTraceId: 'old', output: 'ok',
      results: [{ status: 'scored', caseId: item.id, evaluator, score: item.id === 'ok' ? 100 : 0, minimum: 0, maximum: 100 }] })),
  };
}

test('Only saved failed cases can become evidence. Verification replays all source cases and never carries stale output.', () => {
  const source = verificationSource();
  const draft = { id: 'legacy', title: 'Wrong state', change: 'Verify the state', category: 'business' as const, caseIds: ['no'] };
  assert.equal(optimizationSource(source)?.failed, 1);
  assert.equal('failedCases' in optimizationSource(source)!, false);
  const base = { ...source, findings: [draft, { ...draft, id: 'passing', caseIds: ['ok'] }] };
  assert.equal(optimizationSource(base)?.findings.length, 1);
  assert.equal(optimizationSource({ ...base, cancelled: true }), undefined);
  const input = { 'SKILL.md': 'fixed' };
  const round = { taskId: 'task-x', round: 2, maxRounds: 3, sourceExperimentId: base.id };
  const historical: NativeWorkbenchExperiment = { ...base, runtime: undefined,
    draft: { preset: 'use-case', name: 'Trace', traceSource: 'existing', dataset: source.dataset,
      caseIds: ['ok', 'no'], evidence: source.cases.map(item => ({
        caseId: item.id, traceId: 'old', revision: '1', spanId: 'span',
      })) } };
  assert.equal(optimizationSource(historical)?.failed, 1);
  assert.equal(optimizationSource(historical)?.findings.length, 1);
  assert.throws(() => replaySkillExperiment(historical, input, round));
  const candidate = replaySkillExperiment(base, input, round);
  assert.notEqual(candidate.id, base.id);
  assert.deepEqual(candidate.cases.map(c => c.id), ['ok', 'no']);
  assert.deepEqual(candidate.runtime, { ...base.runtime, files: input });
  assert.deepEqual(candidate.evaluators, base.evaluators);
  assert.equal(candidate.cases[0].runtimeTraceId, undefined);
  assert.equal(candidate.cases[0].output, undefined);
  assert.throws(() => compareSkillRuns(base, candidate));
  const swap = { ...candidate, cases: base.cases.map((row, i) => ({ ...row,
    results: row.results.map(result => ({ ...result, score: i === 0 ? 0 : 100 })) })) } as NativeWorkbenchExperiment;
  const diff = compareSkillRuns(base, { ...swap, cases: [...swap.cases].reverse() });
  assert.equal(diff.regressed, 1);
  assert.equal(diff.improved, 1);
  assert.equal(diff.passed, 1);
  assert.equal(diff.total, 2);
  assert.equal(optimizationSource(swap), undefined);
  assert.throws(() => compareSkillRuns(base, { ...swap, cases: [swap.cases[0], swap.cases[0]] }));
  assert.throws(() => compareSkillRuns(base, { ...swap, evaluators: [{ key: 'unrelated', version: '1' }] }));
});

test('Skill retests apply the same per-evaluator threshold and overall verdict to each run', () => {
  function experiment(score: number, verdict?: string) {
    const source = verificationSource();
    source.cases = source.cases.slice(0, 1).map(row => ({ ...row, results: [{
      status: 'scored', caseId: row.id, evaluator: source.evaluators[0], score, minimum: 0, maximum: 100,
      evidence: { verdict, points: [{ verdict: 'fail' }] },
    }] }));
    return source;
  }
  function candidate(score: number, verdict?: string) {
    const run = experiment(score, verdict);
    return { ...run, id: 'round', optimization: { sourceExperimentId: run.id, taskId: 'test', round: 1, maxRounds: 2 } };
  }
  const denied = experiment(100, 'fail');
  assert.equal(optimizationSource(denied)?.failed, 1);
  const legacy = compareSkillRuns(denied, candidate(80));
  assert.deepEqual([legacy.initial, legacy.passed, legacy.regressed], [1, 0, 1]);
  assert.equal('protectedDrops' in legacy, false);
  // A missing verdict cannot turn an explicit failure into a pass.
  assert.equal(compareSkillRuns(denied, candidate(100), 80).passed, 0);
  const fixed = compareSkillRuns(denied, candidate(80, 'pass'), 80);
  assert.deepEqual([fixed.initial, fixed.passed, fixed.improved, fixed.protectedDrops], [0, 1, 1, 1]);
  for (const [score, verdict] of [[100, 'fail'], [100, 'warn'], [100, 'unknown'], [100, undefined], [79, 'pass']] as const) {
    const run = compareSkillRuns(experiment(80, 'pass'), candidate(score, verdict), 80);
    assert.deepEqual([run.initial, run.passed, run.regressed, run.protectedDrops], [1, 0, 1, 1]);
    assert.deepEqual(run.failedCaseIds, ['ok']);
  }
  const below = compareSkillRuns(experiment(70, 'pass'), candidate(75, 'pass'), 80);
  assert.deepEqual([below.initial, below.passed, below.protectedDrops], [0, 0, 0]);
  assert.equal(compareSkillRuns(experiment(70, 'pass'), candidate(75, 'fail'), 80).protectedDrops, 1);
  assert.equal(compareSkillRuns(experiment(100, 'pass'), candidate(0, 'fail'), 0).passed, 0);
});

test('Skill retests preserve high individual scores across reordered cases and give the next round actionable drops', async t => {
  const { ctx, records } = await experimentWorkspace(t);
  const base = verificationSource();
  const judge = { key: 'process', version: '2' };
  base.evaluators = [...base.evaluators, judge];
  function scoredRows(retest: boolean) {
    return base.templates.map(({ id, input, expectedOutput }) => {
      const results = [
        { status: 'scored' as const, caseId: id, evaluator: base.evaluators[0], minimum: 0, maximum: 100,
          score: id === 'ok' ? retest ? 90 : 95 : retest ? 80 : 0 },
        { status: 'scored' as const, caseId: id, evaluator: judge, minimum: 1, maximum: 6,
          score: retest ? 5 : id === 'ok' ? 5.5 : 6, evidence: { verdict: 'pass' } },
      ];
      return { id, templateId: id, input, expectedOutput, state: 'completed' as const, results: retest ? results.reverse() : results };
    });
  }
  base.cases = scoredRows(false);
  const round = { taskId: 'task-x', round: 1, maxRounds: 2, sourceExperimentId: base.id };
  const run = { ...replaySkillExperiment(base, { 'SKILL.md': 'updated' }, round), cases: scoredRows(true).reverse() };
  for (const record of [base, run]) {
    await records.createExperiment(ctx, record, { key: record.id, digest: 'b'.repeat(64) });
  }
  const replay = createSourceReplay(records);
  const { digest } = await replay.source(ctx, base.id);
  const review = (protect: boolean) => replay.result(ctx, run.id, base.id, digest, async () => {}, 80, protect);
  const { score, failed } = await review(true);
  assert.deepEqual(score, { sourceExperimentId: base.id, experimentId: run.id, total: 2, initial: 1, passed: 2,
    improved: 1, regressed: 0, failedCaseIds: [], protectedDrops: 2, protectedCaseIds: ['no', 'ok'] });
  assert.equal(failed.length, 2);
  assert.deepEqual((failed[0] as { scores: unknown[] }).scores[0], { key: judge.key, version: '2', initial: 100,
    score: 80, initialVerdict: 'pass', verdict: 'pass', initialPassed: true, passed: true, protectedDrop: true });
  assert.deepEqual(await review(false), { score, failed: [] });
});

test('Skill diagnosis links only the matched case executions and dates saved findings without changing their identity', async t => {
  const record = verificationSource();
  const { ctx, records } = await experimentWorkspace(t);
  const failure = record.cases[1];
  const another = (id: string, traceId?: string) => ({ ...failure, id, runtimeTraceId: traceId,
    results: failure.results.map(result => ({ ...result, caseId: id })) });
  record.cases = [{ ...record.cases[0], runtimeTraceId: 'passing' }, failure, another('same', 'old'),
    another('next', 'fresh'), another('unrelated', 'other'), another('missing')];
  const legacy = { id: 'legacy', title: 'Wrong state', change: 'Verify the state', category: 'business' as const,
    caseIds: ['next', 'no', 'same', 'missing'], basis: 'The expected status was missing from the answer.' };
  const previous = { ...record, findings: [legacy] };
  const first = optimizationSource(previous)!.findings[0];
  assert.deepEqual(first, { ...legacy, traceIds: ['fresh', 'old'] });
  assert.deepEqual(optimizationSource({ ...previous, cases: record.cases.map(row => ({ ...row, runtimeTraceId: undefined })) })!.findings, [legacy]);
  const selected = { ...failure, selection: { traceId: 'selected', caseId: failure.id, revision: '1', spanId: 'span' } };
  assert.deepEqual(optimizationSource({ ...record, cases: [selected], findings: [{ ...legacy, caseIds: ['no'] }] })!.findings[0].traceIds, ['selected']);
  await records.createExperiment(ctx, previous, { key: record.id, digest: 'b'.repeat(64) });
  const replay = createSourceReplay(records);
  assert.deepEqual((await replay.source(ctx, record.id)).findings, [first]);
  const source = await replay.diagnosisSource(ctx, previous.id);
  assert.equal(source.traceSource, 'generate');
  assert.equal(source.failedCases.get('next'), 'fresh');
  assert.equal(source.failedCases.has('ok'), false);
  await assert.rejects(replay.diagnosisSource({ ...ctx, principalId: 'other' }, previous.id));
});

test('single experiments can explicitly isolate an empty Skill workspace, without creating optimization evidence for an absent Skill', async () => {
  const sample = verificationSource();
  const payload = { ...sample.draft, version: sample.asset.version, disableSkill: true };
  const read = (overrides: Record<string, unknown>) => workbenchExperimentCommand(sample.asset.name, { ...payload, ...overrides });
  const { draft } = read({});
  assert.equal(draft.disableSkill, true);
  assert.throws(() => read({ disableSkill: 'true' }));
  assert.throws(() => read({ preset: 'trigger' }));
  assert.throws(() => read({ preset: 'skill-ab' }));
  assert.throws(() => read({ traceSource: 'existing', evidence: [{caseId: 'ok', traceId: 't', revision: '1', spanId: 's'}] }));
  const disabled = { ...sample, draft };
  assert.equal(optimizationSource(disabled), undefined);
  const [experiment] = await workbenchCatalog({ listCatalog: async () => [disabled] })({
    projectId: 'project', workspaceId: 'project', principalId: 'owner', requestId: 'test',
  });
  assert.equal(experiment.skill?.disabled, true);
  assert.equal(experiment.skill?.failedCases, undefined);
});

test('Skill verification turns frozen traces into one pinned dataset per task and source, dispatches fresh cases and compares every score', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'skill-trace-replay-'));
  const database = join(directory, 'platform.sqlite');
  const plan = readSchemaPlan('packages/core/foundation/storage/schema/transactional/sqlite/upgrades');
  await migrateSqlite(database, plan);
  const runner = createSqliteRunner(database, plan);
  t.after(async () => { await runner.close(); await rm(directory, { recursive: true, force: true }); });
  const ctx = { projectId: 'project', workspaceId: 'project', principalId: 'owner', requestId: 'test' };
  const records = createWorkbenchRecords(runner);
  const datasets = createDatasetService(createDatasetTransactions(runner, ctx.projectId));
  const sample = verificationSource();
  const evaluator = { key: 'preset-text-exact-match', version: '1.0.0' };
  const sourceExperimentId = '4b9c1995-40da-456f-9557-59c914d6aa04';
  const target = { sourceExperimentId, agent: 'build', executionTarget: 'host:build', model: 'local/main', agentTimeoutSeconds: 81 };
  const device = { key: target.executionTarget, version: '3', platform: 'opencode', agent: 'build',
    models: ['local/main'], maxTimeoutSeconds: 90, supportsSkillSnapshot: true, supportsTriggerRouting: false,
    selection: { clientId: 'host', platform: 'opencode', agent: target.agent } };
  const targets = async () => [device];
  const files = { 'SKILL.md': 'updated instructions' };
  const cases = sample.cases.map((row, index) => ({ ...row,
    selection: { traceId: String(index).repeat(32), revision: 'd'.repeat(64), spanId: 'response', caseId: row.id,
      ...(index && { executionSpanId: 'child' }) },
    evaluationInputs: { evaluationFocus: 'shipping status' },
    results: row.results.map(value => ({ ...value, evaluator })),
  }));
  const replay = createSourceReplay(records, { datasets, targets, async readOrdinary(_ctx, id, asset, digest) {
    assert.equal(id, sourceExperimentId);
    assert.deepEqual(asset, sample.asset);
    assert.equal(digest, 'pinned');
    return { name: sample.name, cases, evaluators: [evaluator] };
  } });
  const config = { asset: sample.asset, target };
  const round = { taskId: 'task-a', sourceExperimentId, round: 1, maxRounds: 2 };
  await replay.validateTarget(ctx, target, sample.asset, 'pinned');
  for (const override of [{ agent: 'other' }, { executionTarget: 'missing' }, { model: 'offline' }, { agentTimeoutSeconds: 91 }]) {
    await assert.rejects(replay.validateTarget(ctx, { ...target, ...override }, sample.asset, 'pinned'));
  }
  assert.equal((await datasets.list(ctx, { limit: 10 })).items.length, 0);
  const id = await replay.start(ctx, round, 'pinned', files, undefined, config);
  const first = await records.getExperiment(ctx, id);
  const dataset = await datasets.get(ctx, first.dataset.id, first.dataset.revision);
  assert.equal(dataset.digest, first.dataset.digest);
  assert.deepEqual(dataset.cases.map(row => [row.input, row.expectedOutput, row.traceSource?.spanId]),
    [['ok', 'ok', undefined], ['no', 'no', 'child']]);
  assert.equal(dataset.cases[1].traceSource?.traceId, '1'.repeat(32));
  for (const item of first.cases) {
    assert.deepEqual(item.results, []);
    assert.equal(item.evaluationInputs?.evaluationFocus, 'shipping status');
    assert.equal(item.output ?? item.runtimeTraceId ?? item.selection ?? item.artifact, undefined);
  }
  const sent: string[] = [];
  const notUsed = () => { throw new Error('A replay cannot read the previous answer or a live Skill definition'); };
  type Services = Parameters<typeof createNativeWorkbench>[0];
  const worker = createNativeWorkbench({
    records, datasets, evaluators: createBuiltinEvaluatorRegistry(),
    evidence: { readOutputs: notUsed }, catalog: new Proxy({} as Services['catalog'], { get: notUsed }),
    observation: { getTraceDetail: notUsed, listIndexedTraceDetails: notUsed },
    reporter: { capture(error) { throw error; } },
    device: { targets, async execute(_ctx, input) {
      assert.deepEqual(input.skillExecution.skill, { ...sample.asset, files });
      assert.equal(input.timeoutMs, 81000);
      assert.deepEqual(input.deviceSelection, { ...device.selection, model: target.model });
      sent.push(input.prompt);
      return { text: input.prompt, traceId: 'a'.repeat(32), artifacts: [] };
    } },
  });
  for (const _ of cases) assert.ok(await worker.workOnce(ctx));
  assert.deepEqual(sent, ['ok', 'no']);
  const active = async () => {};
  const { score } = await replay.result(ctx, id, sourceExperimentId, 'pinned', active);
  assert.deepEqual([score.initial, score.passed, score.improved, score.regressed], [1, 2, 1, 0]);
  const threshold = await replay.result(ctx, id, sourceExperimentId, 'pinned', active, 80, true);
  assert.deepEqual(threshold, { score: { ...score, protectedDrops: 0, protectedCaseIds: [] }, failed: [] });
  const report = await worker.service.reportExperiment(ctx, id);
  assert.ok(report.results.every(result => result.traceId === 'a'.repeat(32)));
  for (const [index, attempt] of [[1, 'retry'], [2, undefined]] as const) {
    const run = await replay.start(ctx, { ...round, round: index }, 'pinned', files, attempt, config);
    assert.notEqual(run, id);
    assert.deepEqual((await records.getExperiment(ctx, run)).dataset, first.dataset);
  }
  assert.equal((await datasets.list(ctx, { limit: 10 })).items.length, 1);
  cases[1].expectedOutput = 'tampered';
  await assert.rejects(replay.result(ctx, id, sourceExperimentId, 'pinned', active));
  cases[1].expectedOutput = 'no';
  const native = { ...sample, runtime: undefined, cases, evaluators: [evaluator],
    draft: { preset: 'use-case' as const, traceSource: 'existing' as const, evidence: cases.map(row => row.selection) } };
  await records.createExperiment(ctx, native, { key: native.id, digest: 'c'.repeat(64) });
  const source = await replay.source(ctx, native.id);
  assert.equal(source.traceSource, 'existing');
  assert.equal((await replay.diagnosisSource(ctx, native.id)).failedCases.get('no'), '1'.repeat(32));
  const nativeTarget = { ...target, sourceExperimentId: native.id };
  const second = await replay.start(ctx, { ...round, sourceExperimentId: native.id }, source.digest, files, undefined,
    { asset: sample.asset, target: nativeTarget });
  assert.notEqual((await records.getExperiment(ctx, second)).dataset.id, first.dataset.id);
  assert.equal((await datasets.list(ctx, { limit: 10 })).items.length, 2);
});
