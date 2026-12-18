import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { ObservationTraceDetail } from '../../../../packages/core/observation/interfaces/trace-service';
import { createBuiltinEvaluatorRegistry } from '../../../../extensions/evaluation/evaluators';
import { createNativeWorkbench, matchWorkbenchTrace } from '../../../../packages/core/evaluation/application/workbench-native';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkbenchRecords } from '../../../../packages/core/evaluation/adapters/workbench-native-postgresql';
import { readSchemaPlan } from '../../../../packages/core/foundation/storage/schema/schema-plan';
import { migrateSqlite } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance';
import { createSqliteRunner } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session';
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
  let judgement = '{"score":0.85,"reason":"Checked"}';
  let judgeCalls = 0;
  const app = createNativeWorkbench({
    records: createWorkbenchRecords(runner),
    catalog: {
      async getSkill() { return { versions: [{ version: 2 }, { version: 3 }] }; },
      async getVersion(_context, _name, version) { return { fileContents: { 'SKILL.md': 'Pinned version ' + version } }; },
    },
    datasets: {
      async list() { return { items: [] }; },
      async get() { return { ...dataset, datasetKind: 'ideal_output', cases: [reference, { ...reference, id: 'unselected' }] }; },
    },
    evaluators: createBuiltinEvaluatorRegistry(),
    customEvaluators: {
      list: async () => [{ ...custom, required: ['output'], source: 'custom' }],
      resolve: async () => ({ id: custom.key, name: 'Rubric', version: custom.version, systemPrompt: rubric, userPrompt: '{{dataset_input}} / {{output}}' }),
      judge: async (_context, _prompt, _model, system) => {
        assert.equal(system, 'original rubric');
        judgeCalls++;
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
  assert.deepEqual(listed.evaluators.find(item => item.key === custom.key)?.eligiblePresets, ['use-case', 'skill-ab']);
  rubric = 'later revision';
  await app.service.startExperiment(context, created.experiment.id, 'start-comparison');
  for (let index = 0; index < 2; index++) assert.equal(await app.workOnce(context), true);
  assert.deepEqual(runs.map(({ prompt, version, files }) => [prompt, version, files['SKILL.md']]),
    [[reference.input, 2, 'Pinned version 2'], [reference.input, 3, 'Pinned version 3']]);
  const report = await app.service.reportExperiment(context, created.experiment.id);
  assert.equal(report.experiment.state, 'completed');
  assert.deepEqual(report.skillComparison, {
    versionA: 2, versionB: 3, casePairs: [{ caseA: 'order:a', caseB: 'order:b' }],
  });
  assert.equal(report.job?.totalCases, 2);
  assert.deepEqual((await app.service.listExperiments(context, asset)).experiments.map(item => item.id), [created.experiment.id]);
  assert.deepEqual((await app.service.listExperiments(context, { ...asset, version: 3 })).experiments, []);
  assert.deepEqual(report.results.map(row => row.status === 'scored' ? row.score : null), [100, 85, 0, 85]);
  const cases = await app.service.experimentCases(context, created.experiment.id);
  assert.deepEqual(cases.cases.map(row => [row.comparisonSide, row.actualOutput, row.traceId]),
    [['a', 'Shipped', traceFor(2)], ['b', 'Waiting', traceFor(3)]]);
  const targetResult = cases.results.find(row => row.caseId === 'order:a' && row.evaluator.key === custom.key)!;
  const siblings = cases.results.filter(row => row.id !== targetResult.id);
  for (const [index, answer] of ['invalid', '{"score":93}'].entries()) {
    judgement = answer;
    const key = 'rescore-' + index;
    await app.service.retryResult(context, created.experiment.id, targetResult.id, key);
    await app.service.retryResult(context, created.experiment.id, targetResult.id, key);
    assert.deepEqual((await app.service.experimentCases(context, created.experiment.id)).results, siblings);
    const before = judgeCalls;
    assert.equal(await app.workOnce(context), true);
    assert.equal(judgeCalls, before + 1);
    const after = (await app.service.experimentCases(context, created.experiment.id)).results;
    assert.deepEqual(after.filter(row => row.id !== targetResult.id), siblings);
    const replacement = after.find(row => row.id === targetResult.id)!;
    assert.equal(replacement.status, index ? 'scored' : 'unscored');
    assert.equal(replacement.score, index ? 93 : undefined);
    assert.equal(runs.length, 2);
  }
  assert.equal((await app.service.retryComparisonCase(context, created.experiment.id, cases.cases[1].id, 'rerun-b')).state, 'queued');
  assert.equal(await app.workOnce(context), true);
  assert.equal(runs.length, 3);
  assert.equal(runs[2].version, 3);
  assert.notEqual(runs[2].caseId, runs[1].caseId);
  const archived = await app.service.createExperiment(context, asset, {
    preset: 'use-case', traceSource: 'existing', dataset, evaluators: draft.evaluators,
    evidence: [{ caseId: reference.id, traceId, revision, spanId: '2'.repeat(16) }],
  }, 'selected-recorded-trace');
  await app.service.startExperiment(context, archived.experiment.id, 'score-recorded-trace');
  assert.equal(await app.workOnce(context), true);
  const recorded = await app.service.reportExperiment(context, archived.experiment.id);
  assert.equal(recorded.results[0].score, 100);
  assert.equal(recorded.results[1].reason, 'EXPERIMENT_CUSTOM_DATASET_INPUT_MISMATCH');
});
