import type { HarborPreparationResult } from '../../../../packages/core/foundation/device-protocol/benchmark-execution';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createExperimentCatalog } from '../../../../packages/core/evaluation/application/experiment-catalog';
import type { WorkspaceContext } from '../../../../packages/core/foundation/common/context/call-context';
import type { ArtifactRef } from '../../../../packages/core/foundation/common/shared-interfaces/artifact-ref';
import type { ArtifactStore } from '../../../../packages/core/foundation/storage';
import { ApplicationError, httpStatusForError } from '../../../../packages/core/foundation/common/errors/runtime';
import type { BenchmarkEnvironment, BenchmarkManifest } from '../../../../packages/core/evaluation/interfaces/benchmark-service';
import type {
  FrozenReliabilityConfig, HarborBenchmark, ReliabilityCatalog, ReliabilityEvidence,
} from '../../../../packages/core/evaluation/interfaces/harbor-benchmark';
import type {
  BenchmarkCaseLocator, NativeBenchmarkCase, NativeBenchmarkExperiment, NativeBenchmarkRecords, NativeHarborPreparation,
  NativePreparationRecord,
} from '../../../../packages/core/evaluation/interfaces/internal/benchmark-native-records';
import { createBuiltinEvaluatorRegistry } from '../../../../extensions/evaluation/evaluators';
import { createHarborAdditionalWorker, queueHarborAdditionalEvaluation } from '../../../../packages/core/evaluation/application/harbor-additional-evaluation';
import { createNativeBenchmark } from '../../../../packages/core/evaluation/application/benchmark-native';
import { freezeReliabilityConfig, supportsHarborReliability } from '../../../../packages/core/evaluation/application/harbor-reliability-catalog';
import { reliabilitySummary, type SlotRecord } from '../../../../packages/core/evaluation/application/harbor-reliability-metrics';
import { reliabilityClassConditions, reliabilitySlots, slotCaseId } from '../../../../packages/core/evaluation/application/harbor-reliability-slots';
import { parseBenchmarkDraft } from '../../../../packages/core/evaluation/validation/benchmark-input';

interface FixtureCase {
  name: string;
  config: FrozenReliabilityConfig;
  records: SlotRecord[];
  expected: {
    OUTC: { value: number | null; observed: number; required: number };
    TRAJ_D: { value: number | null; observed: number; required: number };
    TRAJ_S: { value: number | null; observed: number; required: number };
    RES: { value: number | null; observed: number; required: number };
    ACC: { value: number | null; observed: number; required: number };
    PAIR_AGREEMENT: { value: number | null; observed: number; required: number };
    ALL_REPEATS_CORRECT: { value: number | null; observed: number; required: number };
    C_AGG: number | null;
    R_AGG: number | null;
    reliability: number | null;
    conditions: Record<string, { ratio: number | null; tasks: number; baseline: number | null; perturbed: number | null }>;
    [klass: string]: unknown;
  };
}

function assertClose(actual: number | null, expected: number | null, label: string) {
  if (expected === null) {
    assert.equal(actual, null, `${label} should be null`);
    return;
  }
  assert.equal(typeof actual, 'number', `${label} should be a number`);
  assert.ok(Math.abs(actual! - expected) <= 1e-12, `${label}: expected ${expected}, got ${actual}`);
}

const catalog: ReliabilityCatalog = {
  version: 'sha256:' + 'a'.repeat(64),
  classes: [
    { key: 'FAULT', label: 'API 运行异常', defaults: ['tool-timeout', 'empty-result'] },
    { key: 'STRUCT', label: '工具结果异常', defaults: ['text-envelope', 'line-numbers'] },
  ],
  conditions: [
    { name: 'tool-timeout', class: 'FAULT', hook: 'tool.before', summary: 'Timeout tool call' },
    { name: 'empty-result', class: 'FAULT', hook: 'tool.after', summary: 'Empty tool output' },
    { name: 'tool-error', class: 'FAULT', hook: 'tool.before', summary: 'Error tool call' },
    { name: 'text-envelope', class: 'STRUCT', hook: 'tool.after', summary: 'Wrap text' },
    { name: 'line-numbers', class: 'STRUCT', hook: 'tool.after', summary: 'Add line numbers' },
  ],
  defaults: { baselineRepeats: 2, perturbedRepeats: 1, perturbTools: ['*'], maxInjections: 1 },
};

const context: WorkspaceContext = {
  projectId: 'default', workspaceId: 'default', principalId: 'owner', requestId: 'req-reliability-ut',
};

const manifest: BenchmarkManifest = {
  id: 'harbor-fixture',
  name: 'Harbor Reliability Fixture',
  revision: '1',
  createdAt: '2026-12-01T00:00:00.000Z',
  adapterKey: 'harbor',
  evaluatorKey: 'harbor',
  requiredArtifacts: ['harbor-trial.json'],
  cases: [
    {
      id: 'harbor-1', externalCaseId: 'task-alpha', input: 'Solve task alpha.',
      executionPayload: null,
      evaluationPayload: { taskId: 'task-alpha', datasetVersion: '1'.repeat(64), publicHash: '2'.repeat(64) },
    },
    {
      id: 'harbor-2', externalCaseId: 'task-beta', input: 'Solve task beta.',
      executionPayload: null,
      evaluationPayload: { taskId: 'task-beta', datasetVersion: '1'.repeat(64), publicHash: '3'.repeat(64) },
    },
  ],
};

function createMemoryHarness(options: { requiredTimeoutSeconds?: number; maxSlots?: number; taskBudgets?: boolean } = {}) {
  const experiments = new Map<string, NativeBenchmarkExperiment>();
  const creations = new Map<string, { hash: string; experiment: NativeBenchmarkExperiment }>();
  const casesByExp = new Map<string, NativeBenchmarkCase[]>();
  const preparations = new Map<string, NativePreparationRecord>();
  const stored = new Map<string, Buffer>();
  const artifacts: ArtifactStore = {
    async put(ctx, content) {
      const chunks: Buffer[] = [];
      for await (const chunk of content) chunks.push(Buffer.from(chunk));
      const bytes = Buffer.concat(chunks);
      const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
      const id = 'art-' + stored.size;
      stored.set(id, bytes);
      return { projectId: ctx.projectId, id, revision: '1', digest, sizeBytes: bytes.length };
    },
    async read(_ctx, ref) {
      const bytes = stored.get(ref.id);
      if (!bytes) throw new Error('missing artifact');
      return (async function* () { yield bytes; })();
    },
    async remove() {},
  };
  const records: NativeBenchmarkRecords = {
    async create(_ctx, row, key, hash, rows) {
      creations.set(key, { hash, experiment: structuredClone(row) });
      experiments.set(row.experiment.id, structuredClone(row));
      casesByExp.set(row.experiment.id, structuredClone(rows));
      return structuredClone(row);
    },
    async created(_ctx, key, hash) {
      const hit = creations.get(key);
      if (!hit) return undefined;
      if (hit.hash !== hash) throw new Error('conflict');
      return structuredClone(hit.experiment);
    },
    async getExperiment(_ctx, id) {
      const hit = experiments.get(id);
      if (!hit) throw new Error('missing');
      return structuredClone(hit);
    },
    async list(_ctx, ids) {
      return [...experiments.values()].filter(item => !item.deletedAt && (!ids || ids.includes(item.experiment.id))).map(item => structuredClone(item));
    },
    async baseline() { return []; },
    async listCases(_ctx, id) {
      return structuredClone(casesByExp.get(id) ?? []);
    },
    async changeExperiment(_ctx, id, change) {
      const record = experiments.get(id)!;
      const rows = casesByExp.get(id)!;
      const { value, added } = change(record, rows, Date.now());
      if (added?.length) rows.push(...added);
      return structuredClone(value);
    },
    async createPreparation(_ctx, preparation, requestHash, harbor) {
      preparations.set(preparation.taskId, { preparation: structuredClone(preparation), requestHash, harbor: structuredClone(harbor) });
      return structuredClone(preparation);
    },
    async getPreparation(_ctx, id) {
      return structuredClone(preparations.get(id)!.preparation);
    },
    async changeHarborPreparation(_ctx, id, change) {
      const entry = preparations.get(id)!;
      return change(entry, Date.now());
    },
    async lookup(projectId, kind, resourceId) {
      for (const [expId, rows] of casesByExp.entries()) {
        const hit = rows.find(row => kind === 'execution' ? row.result.execution.runId === resourceId : row.result.evaluation?.evaluationId === resourceId);
        if (hit) {
          return {
            context: { ...context, projectId },
            id: hit.result.execution.runId,
            experimentId: expId,
            clientId: experiments.get(expId)!.experiment.plan.clientId,
          } satisfies BenchmarkCaseLocator;
        }
      }
    },
    async recordPoll() {},
    async refreshDevices() {},
    async activeDevices() { return new Set(['dev-1']); },
    async readySocketClients() { return ['dev-1']; },
    async claimExecution(_ctx, clientId, _delivery, at, claim) {
      for (const [expId, rows] of casesByExp.entries()) {
        const record = experiments.get(expId)!;
        if (record.experiment.plan.clientId !== clientId) continue;
        for (const row of rows) {
          const out = claim(row, record, { context, id: row.result.execution.runId, experimentId: expId, clientId }, at);
          if (out !== undefined) return out;
        }
      }
    },
    async due(projectId) {
      for (const [expId, rows] of casesByExp.entries()) {
        const hit = rows.find(row => !row.superseded && row.result.runStatus === 'submitted');
        if (hit) return { context: { ...context, projectId }, id: hit.result.execution.runId, experimentId: expId, clientId: 'dev-1' };
      }
    },
    async dueHarbor() { return undefined; },
    async getCase(locator) {
      return structuredClone(casesByExp.get(locator.experimentId)!.find(row => row.result.execution.runId === locator.id)!);
    },
    async changeCase(locator, change) {
      const row = casesByExp.get(locator.experimentId)!.find(item => item.result.execution.runId === locator.id)!;
      return change(row, Date.now());
    },
  };

  const snapshots: unknown[] = [];
  const bundledTrials: unknown[] = [];
  const verifiedTrials: unknown[] = [];
  const harbor: HarborBenchmark = {
    async reliabilityCatalog() { return catalog; },
    ...(options.taskBudgets !== false && {
      async taskBudgets() { return { requiredTimeoutSeconds: options.requiredTimeoutSeconds ?? 1320 }; },
    }),
    async bundle(ctx, cases, settings) {
      snapshots.push(settings.agentSkill);
      bundledTrials.push(...cases);
      return {
        artifact: await artifacts.put(ctx, (async function* () { yield Buffer.from('zip'); })()),
        timeoutSeconds: 1800,
      };
    },
    async verify(ctx, trial) {
      verifiedTrials.push(trial);
      const condition = trial.reliability?.condition ?? 'normal';
      const evidence: ReliabilityEvidence = {
        contract: 'agent-hook/v1',
        condition,
        strict: true,
        decided: condition === 'normal' ? 0 : 1,
        applied: condition === 'normal' ? 0 : 1,
        modelFeedbackConfirmed: condition === 'normal' ? 0 : 1,
        providerErrors: 0,
        failedChecks: [],
        tools: ['shell'],
        complete: true,
        agentSeconds: 3,
      };
      return {
        rewards: { reward: condition === 'empty-result' ? 0 : 1 },
        evidence: await artifacts.put(ctx, (async function* () { yield Buffer.from('verifier'); })()),
        reliabilityEvidence: evidence,
        reliabilityEvidenceArchive: await artifacts.put(ctx, (async function* () { yield Buffer.from('rel-zip'); })()),
        agentEvidenceArchive: await artifacts.put(ctx, (async function* () { yield Buffer.from('agent-zip'); })()),
      };
    },
  };

  const service = createNativeBenchmark({
    records,
    artifacts,
    manifest,
    signingKey: '0123456789abcdef0123456789abcdef',
    harborPreflight: true,
    async readAgentSkill(_ctx, name, version) {
      if (name === 'example' && version === 4) return { 'SKILL.md': 'pinned-four' };
      return name === 'example' && version === 3 ? { 'SKILL.md': 'pinned-secret-body', 'scripts/a.sh': 'echo hello' } : undefined;
    },
    reliabilityMaxSlots: options.maxSlots,
    additionalEvaluation: { evaluators: createBuiltinEvaluatorRegistry(), freezeTrace: async () => undefined },
    harbor,
    devices: {
      async listRegistered() {
        return [
          {
            id: 'dev-1', name: 'Device 1', hostname: 'host-1', status: 'online', registeredAt: '', lastSeenAt: '',
            commands: [{ type: 'benchmark.execute', version: '1', inventory: { harborAgentSkill: true, harborSkillGroups: true } }],
            platforms: [
              {
                id: 'opencode', models: ['openai/gpt-5'],
                evaluationAgents: [
                  { id: 'build', label: 'build' },
                  { id: 'opencode', label: 'opencode' },
                ],
              },
              {
                id: 'openjiuwen', models: ['jiuwen-m1'],
                benchmarkAgents: [
                  { id: 'jiuwenswarm', models: ['jiuwen-m1'] },
                  { id: 'jiuwen-ee-0123456789abcdef0123456789abcdef', models: ['jiuwen-m1'] },
                ],
              },
              { id: 'xiaoo', models: ['xiaoo-m1'] },
            ],
          },
        ];
      },
    },
  });

  return { service, preparations, snapshots, bundledTrials, verifiedTrials, records, artifacts, experiments, casesByExp };
}

test('reliabilitySummary matches fixture expectations across all scenarios', () => {
  const fixtures = JSON.parse(
    readFileSync(new URL('../../../support/reliability-metrics.fixture.json', import.meta.url), 'utf8'),
  ) as FixtureCase[];
  assert.equal(fixtures.length, 4);

  for (const fixture of fixtures) {
    const actual = reliabilitySummary(fixture.config, fixture.records);
    for (const metric of ['OUTC', 'TRAJ_D', 'TRAJ_S', 'RES'] as const) {
      assertClose(actual.consistency[metric].value, fixture.expected[metric].value, `${fixture.name}.${metric}`);
      assert.equal(actual.consistency[metric].observed, fixture.expected[metric].observed);
      assert.equal(actual.consistency[metric].required, fixture.expected[metric].required);
    }
    for (const klass of fixture.config.classes) {
      const exp = fixture.expected[klass] as { value: number | null; observed: number; required: number };
      assertClose(actual.robustness[klass].value, exp.value, `${fixture.name}.${klass}`);
      assert.equal(actual.robustness[klass].observed, exp.observed);
      assert.equal(actual.robustness[klass].required, exp.required);
    }
    assertClose(actual.consistency.C_AGG.value, fixture.expected.C_AGG, `${fixture.name}.C_AGG`);
    assertClose(actual.robustness.R_AGG.value, fixture.expected.R_AGG, `${fixture.name}.R_AGG`);
    assertClose(actual.reliability.value, fixture.expected.reliability, `${fixture.name}.reliability`);
    assertClose(actual.accuracy.overall, fixture.expected.ACC.value, `${fixture.name}.ACC`);
    assertClose(actual.diagnostics.pairwiseAgreement.value, fixture.expected.PAIR_AGREEMENT.value, `${fixture.name}.PAIR_AGREEMENT`);
    assertClose(actual.diagnostics.allRepeatsCorrect.value, fixture.expected.ALL_REPEATS_CORRECT.value, `${fixture.name}.ALL_REPEATS_CORRECT`);

    for (const [name, exp] of Object.entries(fixture.expected.conditions)) {
      const cond = actual.conditions.find(item => item.name === name);
      assert.ok(cond, `${fixture.name} missing condition ${name}`);
      assertClose(cond.ratio, exp.ratio, `${fixture.name}.${name}.ratio`);
      assert.equal(cond.tasks, exp.tasks);
      assertClose(cond.baseline, exp.baseline, `${fixture.name}.${name}.baseline`);
      assertClose(cond.perturbed, exp.perturbed, `${fixture.name}.${name}.perturbed`);
    }
  }
});

test('slot expansion and catalog freezing preserve ordering and reject invalid selections', () => {
  assert.deepEqual(
    reliabilityClassConditions(catalog.conditions, catalog.classes[0]),
    ['tool-timeout', 'empty-result', 'tool-error'],
  );
  assert.deepEqual(
    reliabilitySlots({ baselineRepeats: 2, perturbedRepeats: 1 }, ['tool-timeout', 'text-envelope']),
    [
      { condition: 'normal', repeat: 1 },
      { condition: 'normal', repeat: 2 },
      { condition: 'tool-timeout', repeat: 1 },
      { condition: 'text-envelope', repeat: 1 },
    ],
  );
  assert.equal(slotCaseId('harbor-1', 'tool-timeout', 1), 'harbor-1:tool-timeout:1');

  assert.equal(supportsHarborReliability('opencode', 'build'), true);
  assert.equal(supportsHarborReliability('opencode', 'opencode'), false);
  assert.equal(supportsHarborReliability('xiaoo', 'xiaoo'), true);
  assert.equal(supportsHarborReliability('openjiuwen', 'jiuwenswarm'), true);
  assert.equal(supportsHarborReliability('openjiuwen', 'jiuwen-ee-0123456789abcdef0123456789abcdef'), true);
  assert.equal(supportsHarborReliability('openjiuwen', 'other-agent'), false);

  const frozen = freezeReliabilityConfig(catalog, ['STRUCT', 'FAULT']);
  assert.deepEqual(frozen.classes, ['FAULT', 'STRUCT']);
  assert.deepEqual(frozen.conditions, {
    'tool-timeout': 'FAULT',
    'empty-result': 'FAULT',
    'text-envelope': 'STRUCT',
    'line-numbers': 'STRUCT',
  });

  const explicit = freezeReliabilityConfig(catalog, ['FAULT'], ['tool-error', 'tool-timeout']);
  assert.deepEqual(Object.keys(explicit.conditions), ['tool-timeout', 'tool-error']);

  assert.throws(
    () => freezeReliabilityConfig(catalog, []),
    (err: unknown) => err instanceof ApplicationError && err.definition.code === 'RELIABILITY_CLASS_INVALID',
  );
  assert.throws(
    () => freezeReliabilityConfig(catalog, ['FAULT'], ['text-envelope']),
    (err: unknown) => err instanceof ApplicationError && err.definition.code === 'RELIABILITY_CONDITION_INVALID',
  );
});

test('parseBenchmarkDraft keeps timeoutSeconds <= 3600 and parses reliability selection', () => {
  const valid = parseBenchmarkDraft({
    name: 'Rel draft',
    plan: {
      mode: 'benchmark',
      dataset: { id: 'harbor-fixture', revision: '1', digest: 'sha256:' + '0'.repeat(64) },
      adapterKey: 'harbor',
      evaluatorKey: 'harbor',
      caseIds: ['harbor-1'],
      clientId: 'dev-1',
      platform: 'opencode',
      agent: 'build',
      model: 'openai/gpt-5',
      timeoutSeconds: 3600,
      concurrency: 1,
      reliability: { classes: ['FAULT'], conditions: ['tool-timeout'] },
    },
  });
  assert.deepEqual(valid.plan.reliability, { classes: ['FAULT'], conditions: ['tool-timeout'] });

  assert.throws(() => parseBenchmarkDraft({
    name: 'Over timeout',
    plan: {
      mode: 'benchmark',
      dataset: { id: 'harbor-fixture', revision: '1', digest: 'sha256:' + '0'.repeat(64) },
      adapterKey: 'harbor',
      evaluatorKey: 'harbor',
      caseIds: ['harbor-1'],
      clientId: 'dev-1',
      platform: 'opencode',
      agent: 'build',
      model: 'openai/gpt-5',
      timeoutSeconds: 3601,
      concurrency: 1,
      reliability: { classes: ['FAULT'] },
    },
  }), (err: unknown) => err instanceof ApplicationError && err.definition.code === 'BENCHMARK_INVALID_INPUT');
});

test('Harbor agent Skill freezes one snapshot, pairs Trials and scores only complete pairs', async () => {
  const { service, preparations, snapshots, bundledTrials, casesByExp, experiments, records, artifacts } = createMemoryHarness();
  const dataset = await service.dataset(context);
  const ref = { name: 'example', version: 3, compare: true };
  const selection = { clientId: 'dev-1', platform: 'opencode', agent: 'build', model: 'openai/gpt-5',
    concurrency: 2, caseIds: ['harbor-1', 'harbor-2'], agentSkill: ref };
  async function prepareSkill(compare: boolean, groups?: { control: number | null; skill: number | null }) {
    const requestId = groups ? 'skill-' + groups.control + '-' + groups.skill : 'skill-' + compare;
    const prep = await service.prepare(context, { requestId, datasetId: dataset.id, mode: 'generate',
      ...selection, agentSkill: { ...ref, compare, ...(groups && { groups }) } }) as BenchmarkEnvironment;
    assert.equal(prep.state, 'checking');
    const saved = preparations.get(prep.taskId)!;
    Object.assign(saved.harbor!, { acknowledged: true, attempt: 1, offeredUntil: Date.now() + 60_000 });
    await service.completeHarborPreparation(context, 'dev-1', prep.taskId, 1, { kind: 'harbor-prepare' });
    return { taskId: prep.taskId, contextDigest: prep.contextDigest };
  }
  const environment = await prepareSkill(true);
  const plan = { ...selection, mode: 'benchmark' as const, adapterKey: 'harbor', evaluatorKey: 'harbor',
    dataset: { id: dataset.id, revision: dataset.revision, digest: dataset.digest }, environment };
  assert.deepEqual(parseBenchmarkDraft({ name: 'skill', plan }).plan.agentSkill, ref);
  for (const agentSkill of [{ ...ref, version: -1 }, { ...ref, files: {} }, { ...ref, name: '../escape' }]) {
    assert.throws(() => parseBenchmarkDraft({ name: 'bad', plan: { ...plan, agentSkill } }));
  }
  assert.throws(() => parseBenchmarkDraft({ name: 'mixed', plan: { ...plan, reliability: { classes: ['FAULT'] } } }));
  await assert.rejects(() => service.create(context, { name: 'changed', plan: { ...plan,
    agentSkill: { ...ref, compare: false } } }, 'changed'));
  const created = await service.create(context, { name: 'paired', plan }, 'paired');
  assert.ok(!JSON.stringify(created).includes('pinned-secret-body'));
  await service.start(context, created.id, 'start-paired');
  const command = await service.deviceSocket.claim(context, 'dev-1', true, false, 'harbor');
  assert.ok(command);
  assert.deepEqual(snapshots, [{ name: 'example', version: 3, files: {
    'SKILL.md': 'pinned-secret-body', 'scripts/a.sh': 'echo hello',
  } }]);
  assert.deepEqual(bundledTrials.map(t => (t as { skillGroup: string }).skillGroup), ['control', 'skill', 'control', 'skill']);
  const rows = casesByExp.get(created.id)!;
  assert.equal(new Set(rows.map(row => row.result.caseId)).size, 4);
  assert.equal((await service.report(context, created.id, {})).agentSkill?.delta, null);
  [0, 1, 1].forEach((score, index) => Object.assign(rows[index].result, { score, runStatus: 'evaluated' }));
  const report = await service.report(context, created.id, {});
  assert.equal(report.progress.total, 4);
  assert.equal(report.cases[0].canDelete, false);
  assert.equal(report.cases[0].skillGroup, 'control');
  assert.deepEqual(report.agentSkill?.groups, [
    { group: 'control', scored: 2, mean: 0.5 }, { group: 'skill', scored: 1, mean: 1 },
  ]);
  assert.equal(report.agentSkill?.pairs, 1);
  assert.equal(report.agentSkill?.delta, 1);
  assert.ok(!JSON.stringify(report).includes('pinned-secret-body'));
  const copy = await service.copy(context, created.id, environment, 'copy-paired');
  assert.deepEqual(experiments.get(copy.id)?.pinnedAgentSkill, snapshots[0]);

  const single = await service.create(context, { name: 'with skill only', plan: {
    ...plan, environment: await prepareSkill(false), agentSkill: { ...ref, compare: false },
  } }, 'single');
  await service.start(context, single.id, 'start-single');
  const singleReport = await service.report(context, single.id, {});
  assert.deepEqual(singleReport.cases.map(item => item.caseId), selection.caseIds);
  assert.ok(singleReport.cases.every(item => item.skillGroup === 'skill' && item.canDelete));
  assert.deepEqual(singleReport.agentSkill?.groups, [{ group: 'skill', scored: 0, mean: null }]);
  assert.deepEqual(snapshots.at(-1), snapshots[0]);

  const catalog = createExperimentCatalog({ list: async () => [] }, service);
  assert.deepEqual((await catalog.listExperiments(context)).items, []);
  assert.deepEqual(await catalog.listExperiments(context, { offset: 0, limit: 1 }), { items: [], total: 0 });
  assert.deepEqual((await service.listExperiments(context, undefined, ref)).map(item => item.id),
    [created.id, copy.id, single.id]);

  for (const groups of [{ control: 3, skill: 3 }, { control: null, skill: null }, { control: 4, skill: 3 },
    { control: null }, { control: 3, skill: -1 }, { control: 3, skill: 4, extra: 1 }]) {
    assert.throws(() => parseBenchmarkDraft({ name: 'bad', plan: { ...plan, agentSkill: { ...ref, groups } } }));
  }
  for (const groups of [{ control: 3, skill: 4 }, { control: 3, skill: null }, { control: null, skill: 4 }]) {
    const agentSkill = { ...ref, groups };
    const key = 'groups-' + groups.control + '-' + groups.skill;
    const prepared = await prepareSkill(true, groups);
    const draft = parseBenchmarkDraft({ name: key, plan: { ...plan, environment: prepared, agentSkill } });
    assert.deepEqual(draft.plan.agentSkill, agentSkill);
    await assert.rejects(() => service.create(context, { name: key, plan: { ...plan, agentSkill } }, key + '-stale'));
    const paired = await service.create(context, draft, key);
    await service.start(context, paired.id, key + '-start');
    const frozen = { groups: { control: groups.control === null ? null : snapshots[0],
      skill: groups.skill === null ? null : { name: 'example', version: 4, files: { 'SKILL.md': 'pinned-four' } } } };
    assert.deepEqual(snapshots.at(-1), frozen);
    const pairedRows = casesByExp.get(paired.id)!;
    [90, 70].forEach((score, index) => Object.assign(pairedRows[index].result, { score, runStatus: 'evaluated' }));
    const summary = (await service.report(context, paired.id, {})).agentSkill!;
    assert.equal(summary.delta, -20);
    assert.deepEqual(summary.groups.map(group => group.snapshot), [
      groups.control === null ? null : { version: 3, contentSha256: createHash('sha256').update('pinned-secret-body').digest('hex') },
      groups.skill === null ? null : { version: 4, contentSha256: createHash('sha256').update('pinned-four').digest('hex') },
    ]);
    const repeated = await service.copy(context, paired.id, prepared, key + '-copy');
    assert.deepEqual(experiments.get(repeated.id)?.pinnedAgentSkill, frozen);
    assert.deepEqual(snapshots.at(-1), frozen);
  }

  // Resume a partially scored Case using the original evidence, even if a grader was removed.
  const row = casesByExp.get(single.id)![0];
  const caseId = row.result.caseId;
  const saved = { key: 'saved', version: '1' };
  const refs = [saved, ...['first', 'removed', 'broken', 'last'].map(key => ({ key, version: '1' }))];
  const singlePlan = experiments.get(single.id)!.experiment.plan;
  singlePlan.additionalEvaluators = refs;
  const traceId = 'a'.repeat(32);
  row.result.execution.traceId = traceId;
  const officialEnd = Date.now() - 47_000;
  row.result.runStatus = 'evaluated';
  row.result.score = 100;
  row.result.timing = { startedAt: officialEnd - 85_000, stageStartedAt: officialEnd - 500, finishedAt: officialEnd };
  queueHarborAdditionalEvaluation(row, singlePlan, officialEnd);
  const artifact = await artifacts.put(context, (async function* () { yield Buffer.from(traceId); })());
  const work = row.additionalEvaluation!;
  work.evidence = { artifact, output: 'saved answer' };
  work.results.push({ caseId, evaluator: saved, status: 'scored', minimum: 0, maximum: 100, score: 65, traceId });
  const scoring = await service.report(context, single.id, {});
  assert.equal(scoring.progress.completed, 0);
  assert.equal((await service.overview(context, single.id)).job?.completedCases, 0);
  assert.equal(scoring.cases[0].runStatus, 'evaluated');
  assert.deepEqual(scoring.cases[0].additionalEvaluation, { state: 'pending', resultCount: 1 });
  assert.equal(scoring.cases[0].timing?.stageStartedAt, officialEnd);
  assert.equal(scoring.cases[0].timing?.finishedAt, undefined);
  records.dueAdditional = async () => work.state === 'pending'
    ? { context, id: row.result.execution.runId, experimentId: single.id, clientId: 'dev-1' } : undefined;
  const calls: string[] = [];
  let reads = 0;
  const worker = createHarborAdditionalWorker(records, {
    async freezeTrace() { throw new Error('Evidence already frozen'); },
    async readTrajectory(_ctx, id, ref) {
      reads++;
      assert.deepEqual(ref, artifact);
      return { trajectory: { traceId: id, artifact }, reader: { async read() { return { items: [] }; } } };
    },
    evaluators: {
      list: () => [],
      get: ref => ref.key === 'removed' ? undefined : { ...ref, required: ['trajectory'], async evaluate(_ctx, input) {
        calls.push(ref.key);
        if (ref.key === 'broken') throw new Error('isolated grader failure');
        return { caseId: input.caseId, evaluator: ref, status: 'scored', minimum: 0, maximum: 100, score: 80 };
      } },
    },
  });
  assert.equal(await worker(context), true);
  assert.equal(await worker(context), false);
  assert.equal(reads, 1);
  assert.deepEqual(calls, ['first', 'broken', 'last']);
  assert.deepEqual(work.results.map(result => result.status === 'scored' ? result.score : result.reason),
    [65, 80, 'BENCHMARK_ADDITIONAL_EVALUATOR_UNAVAILABLE', 'BENCHMARK_ADDITIONAL_EVALUATION_FAILED', 80]);
  assert.ok(work.results.every(result => result.traceId === traceId && result.caseId === caseId));
  const scored = await service.report(context, single.id, {});
  assert.equal(scored.progress.completed, 1);
  assert.equal((await service.overview(context, single.id)).job?.completedCases, 1);
  assert.deepEqual(scored.cases[0].additionalEvaluation, { state: 'completed', resultCount: refs.length });
  assert.ok(scored.cases[0].timing!.finishedAt! >= officialEnd + 47_000);
  assert.equal(row.result.timing.finishedAt, officialEnd);

  // A background Trace lookup alone must not hold up completion.
  const other = casesByExp.get(single.id)![1];
  other.result.runStatus = 'execution_failed';
  other.enterpriseTrace = { sessionId: 's', requestId: 'r' };
  queueHarborAdditionalEvaluation(other, { ...singlePlan, additionalEvaluators: [] }, Date.now());
  assert.equal(other.additionalEvaluation?.state, 'pending');
  const finished = await service.report(context, single.id, {});
  assert.equal(finished.status, 'completed');
  assert.equal(finished.progress.completed, 2);
  assert.equal(finished.cases[1].additionalEvaluation, undefined);

  work.state = 'pending';
  work.finishedAt = undefined;
  await service.cancel(context, single.id);
  const cancelled = await service.report(context, single.id, {});
  assert.equal(cancelled.cases[0].additionalEvaluation?.state, 'cancelled');
  assert.ok(cancelled.cases[0].timing!.finishedAt! > officialEnd);
});

test('native Harbor reliability validates creation constraints, runs slots, persists evidence, filters, retries, copies, and rejects delete', async () => {
  const { service, preparations, bundledTrials, verifiedTrials, records, artifacts } = createMemoryHarness({
    requiredTimeoutSeconds: 1320,
    maxSlots: 8,
  });
  assert.deepEqual(await service.reliabilityCatalog!(context), catalog);

  const dataset = await service.dataset(context);
  const baseSelection = {
    clientId: 'dev-1',
    platform: 'opencode',
    agent: 'build',
    model: 'openai/gpt-5',
    timeoutSeconds: 1800,
    concurrency: 2,
    caseIds: ['harbor-1', 'harbor-2'],
  };

  async function readyPrep(reqId: string, sel: typeof baseSelection & { reliability?: { classes: string[]; conditions?: string[] } },
    deviceResult: HarborPreparationResult = { kind: 'harbor-prepare', reliability: { protocol: 'harbor-reliability/v1', catalogVersion: catalog.version } }, expected = 'ready') {
    const prep = await service.prepare(context, {
      requestId: reqId, datasetId: dataset.id, datasetRevision: dataset.revision, datasetDigest: dataset.digest,
      mode: 'trigger', ...sel,
    }) as BenchmarkEnvironment;
    assert.equal(prep.state, 'checking');
    const saved = preparations.get(prep.taskId)!;
    assert.deepEqual(saved.harbor?.input.reliability, sel.reliability ? { catalogVersion: catalog.version } : undefined);
    saved.harbor!.acknowledged = true;
    saved.harbor!.attempt = 1;
    saved.harbor!.offeredUntil = Date.now() + 60_000;
    await service.completeHarborPreparation(context, 'dev-1', prep.taskId, 1, deviceResult);
    assert.equal(saved.preparation.state, expected);
    return { taskId: prep.taskId, contextDigest: prep.contextDigest };
  }

  const legacy = { kind: 'harbor-prepare' } as const;
  const legacyReliability = await readyPrep('req-legacy-rel', { ...baseSelection, reliability: { classes: ['FAULT'] } },
    legacy, 'needs_action');
  assert.equal(preparations.get(legacyReliability.taskId)?.preparation.issues[0]?.code, 'DEVICE_HARBOR_RELIABILITY_PROTOCOL_UNSUPPORTED');
  await readyPrep('req-legacy-ordinary', baseSelection, legacy);
  const mismatched = await readyPrep('req-mismatched-rel', { ...baseSelection, reliability: { classes: ['FAULT'] } },
    { kind: 'harbor-prepare', reliability: { protocol: 'harbor-reliability/v1', catalogVersion: 'other' } }, 'needs_action');
  assert.equal(preparations.get(mismatched.taskId)?.preparation.issues[0]?.code, 'DEVICE_HARBOR_RELIABILITY_VERSION_MISMATCH');

  // 1. Compatible built-ins are allowed alongside the official reliability evaluator.
  assert.equal(dataset.benchmark.supportsAdditionalEvaluators, true);
  const extraSelection = { ...baseSelection, reliability: { classes: ['FAULT'] } };
  const extraEnv = await readyPrep('req-extra-builtin', extraSelection);
  const builtin = { key: 'preset-conversation-rules', version: '1.0.0' };
  const withBuiltin = await service.create(context, {
    name: 'Additional built-in',
    plan: { ...extraSelection, mode: 'benchmark', adapterKey: 'harbor', evaluatorKey: 'harbor',
      dataset: { id: dataset.id, revision: dataset.revision, digest: dataset.digest },
      environment: extraEnv, additionalEvaluators: [builtin] },
  }, 'k-extra-builtin');
  assert.equal(withBuiltin.plan.evaluatorKey, 'harbor');
  assert.deepEqual(withBuiltin.plan.additionalEvaluators, [builtin]);

  // An unregistered evaluator remains invalid.
  const badExtraEnv = await readyPrep('req-extra-eval', { ...baseSelection, reliability: { classes: ['FAULT'] } });
  await assert.rejects(() => service.create(context, {
    name: 'Extra evaluator',
    plan: {
      ...baseSelection, mode: 'benchmark', adapterKey: 'harbor', evaluatorKey: 'harbor',
      dataset: { id: dataset.id, revision: dataset.revision, digest: dataset.digest },
      environment: badExtraEnv,
      additionalEvaluators: [{ key: 'task-completion', version: '1' }],
      reliability: { classes: ['FAULT'] },
    },
  }, 'k-extra'), (err: unknown) => err instanceof ApplicationError && err.definition.code === 'BENCHMARK_ADDITIONAL_EVALUATOR_INVALID');

  // 2. Reject generic OpenCode before scheduling any device preparation.
  for (const reliability of [undefined, { classes: ['FAULT'] }]) {
    const rejected = await service.prepare(context, {
      requestId: reliability ? 'req-bad-agent-rel' : 'req-bad-agent', datasetId: dataset.id,
      mode: 'trigger', ...baseSelection, agent: 'opencode', reliability,
    }) as BenchmarkEnvironment;
    assert.equal(rejected.state, 'needs_action');
    assert.equal(rejected.issues[0]?.code, 'DEVICE_HARBOR_OPENCODE_AGENT_UNAVAILABLE');
    assert.equal(preparations.get(rejected.taskId)?.harbor, undefined);
  }

  // 3. Slots exceeded rejected (2 cases * (2 + 4) = 12 > 8)
  const overSlotsSel = { ...baseSelection, reliability: { classes: ['FAULT', 'STRUCT'] } };
  const overSlotsEnv = await readyPrep('req-over-slots', overSlotsSel);
  await assert.rejects(() => service.create(context, {
    name: 'Over slots',
    plan: {
      ...overSlotsSel, mode: 'benchmark', adapterKey: 'harbor', evaluatorKey: 'harbor',
      dataset: { id: dataset.id, revision: dataset.revision, digest: dataset.digest },
      environment: overSlotsEnv,
    },
  }, 'k-over-slots'), (err: unknown) => err instanceof ApplicationError && err.definition.code === 'RELIABILITY_SLOTS_EXCEEDED');

  // 4. Timeout too short rejected (900 < 1320)
  const shortSel = { ...baseSelection, caseIds: ['harbor-1'], timeoutSeconds: 900, reliability: { classes: ['FAULT'] } };
  const shortEnv = await readyPrep('req-short-timeout', shortSel);
  await assert.rejects(() => service.create(context, {
    name: 'Short timeout',
    plan: {
      ...shortSel, mode: 'benchmark', adapterKey: 'harbor', evaluatorKey: 'harbor',
      dataset: { id: dataset.id, revision: dataset.revision, digest: dataset.digest },
      environment: shortEnv,
    },
  }, 'k-short'), (err: unknown) => err instanceof ApplicationError && err.definition.code === 'RELIABILITY_TIMEOUT_TOO_SHORT');

  // 5. Valid creation, start, execution, verify, report, filter, retry, copy, removeCase
  const validSel = { ...baseSelection, reliability: { classes: ['FAULT'] } }; // 2 cases * (2 normal + 2 fault) = 8 slots <= 8
  const validEnv = await readyPrep('req-valid-rel', validSel);
  const created = await service.create(context, {
    name: 'Valid Reliability',
    plan: {
      ...validSel, mode: 'benchmark', adapterKey: 'harbor', evaluatorKey: 'harbor',
      dataset: { id: dataset.id, revision: dataset.revision, digest: dataset.digest },
      environment: validEnv,
    },
  }, 'k-valid');

  const listed = async (id = created.id) => (await service.listExperiments(context, [id]))[0].listSummary!;
  assert.equal((await listed()).caseCount, 8);
  assert.equal((await listed()).overallScore, null);
  const draftReport = await service.report(context, created.id, {});
  assert.equal(draftReport.progress.total, 8);

  await service.start(context, created.id, 'start-valid');
  const command = await service.deviceSocket.claim(context, 'dev-1', true, false, 'harbor');
  assert.ok(command);
  assert.equal('reliability' in command.input && command.input.reliability, true);
  assert.equal(bundledTrials.length, 8);
  assert.ok(bundledTrials.every(trial => Boolean((trial as { reliability?: unknown }).reliability)));

  // Acknowledge and complete all 8 slots
  const payloadRef = command.payload;
  await service.deviceSocket.acknowledge(context, 'dev-1', command.messageId, { attempt: command.attempt, receivedDigest: payloadRef.digest });
  const runIds = 'runIds' in command.input ? command.input.runIds : [];
  assert.equal(runIds.length, 8);
  for (const runId of runIds) {
    const trialArtifact = await artifacts.put(context, (async function* () { yield Buffer.from(JSON.stringify({ runId })); })());
    const locator = await records.lookup(context.projectId, 'execution', runId);
    assert.ok(locator);
    await records.changeCase(locator, row => {
      row.executionArtifacts.push({
        descriptor: { artifactId: 'ba-' + runId + '-00000000-0000-0000-0000-000000000001', name: 'harbor-trial.json',
          mediaType: 'application/json', sha256: trialArtifact.digest, sizeBytes: trialArtifact.sizeBytes },
        ref: trialArtifact,
      });
    });
    await service.completeHarborCase(context, 'dev-1', command.messageId, command.attempt, {
      kind: 'harbor-case',
      runId,
      completion: {
        kind: 'execution', status: 'succeeded',
        artifacts: [{ artifactId: 'ba-' + runId + '-00000000-0000-0000-0000-000000000001', name: 'harbor-trial.json', sha256: trialArtifact.digest }],
        runFacts: {}, cleanup: {},
      },
    });
  }
  await service.completeHarborJob(context, 'dev-1', command.messageId, command.attempt, { kind: 'harbor-job', status: 'succeeded' });
  while (await service.work('default')) {}

  assert.equal(verifiedTrials.length, 8);
  const fullReport = await service.report(context, created.id, {});
  assert.equal(fullReport.status, 'completed');
  assert.equal(fullReport.progress.total, 8);
  assert.equal(fullReport.progress.completed, 8);
  assert.ok(fullReport.reliability);
  assert.equal(fullReport.reliability.consistency.OUTC.value, 1);
  assert.equal(fullReport.reliability.robustness.FAULT.value, 0.5);
  assert.equal((await listed()).overallScore, 75);
  // An extra evaluator scoring every trial zero must not lower the list's reliability.
  const mixed = await records.getExperiment(context, created.id);
  const mixedRows = await records.listCases(context, created.id);
  mixed.experiment.id = 'benchmark-native-mixed';
  mixed.experiment.plan.additionalEvaluators = [builtin];
  for (const row of mixedRows) {
    row.additionalEvaluation = { state: 'completed', traceDeadline: 0, results: [
      { caseId: row.result.caseId, evaluator: builtin, status: 'scored', score: 0, minimum: 0, maximum: 100 },
    ] };
  }
  await records.create(context, mixed, 'mixed', 'mixed', mixedRows);
  assert.equal((await listed(mixed.experiment.id)).overallScore, 75);
  assert.equal(fullReport.cases[0].datasetCaseId, 'harbor-1');
  assert.equal(fullReport.cases[0].canDelete, false);
  assert.equal(fullReport.cases[0].reliability?.condition, 'normal');
  assert.equal(fullReport.cases[0].reliability?.class, null);
  assert.ok(fullReport.cases[0].evidenceArtifacts.some(a => a.kind === 'reliability' && a.name === 'reliability.zip'));
  assert.ok(fullReport.cases[0].evidenceArtifacts.some(a => a.kind === 'agent' && a.name === 'agent.zip'));

  // Completed non-binary results keep the metric, but do not enter any binary denominator.
  const normalRuns = fullReport.cases.filter(item => item.reliability?.condition === 'normal');
  for (const item of normalRuns) {
    const locator = (await records.lookup(context.projectId, 'execution', item.execution.runId))!;
    await records.changeCase(locator, row => {
      Object.assign(row.result, { nativeMetrics: { quality: 0.8 }, outcome: 'unknown', score: null, primaryMetric: null });
    });
  }
  const qualityReport = await service.report(context, created.id, {});
  assert.deepEqual(qualityReport.cases[0].nativeMetrics, { quality: 0.8 });
  assert.deepEqual(qualityReport.reliability!.accuracy.runs.normal, { correct: 0, total: 0 });
  assert.deepEqual(qualityReport.reliability!.accuracy.baselineRuns, [
    { repeat: 1, correct: 0, total: 0 },
    { repeat: 2, correct: 0, total: 0 },
  ]);
  assert.equal(qualityReport.reliability!.consistency.OUTC.value, null);
  for (const metric of ['TRAJ_D', 'TRAJ_S', 'RES'] as const) {
    assert.equal(qualityReport.reliability!.consistency[metric].value, 1, metric);
  }
  assert.equal(qualityReport.reliability!.robustness.FAULT.value, null);
  assert.equal(qualityReport.metrics.averageScore.value, 50);
  assert.equal((await listed()).overallScore, 100);
  assert.ok(qualityReport.reliability!.conditions.every(row => row.tasks === 0));

  for (const item of normalRuns) {
    const locator = (await records.lookup(context.projectId, 'execution', item.execution.runId))!;
    await records.changeCase(locator, row => {
      Object.assign(row.result, { runStatus: 'evaluation_failed', evaluation: null, nativeMetrics: null, outcome: null });
      assert.ok(row.reliabilityEvidence);
      Object.assign(row.reliabilityEvidence, { tools: null, complete: false, answerTimedOut: false, agentSeconds: 3 });
    });
  }
  const earlyFailureReport = await service.report(context, created.id, {});
  assert.equal(earlyFailureReport.reliability!.consistency.RES.value, null);
  assert.equal(earlyFailureReport.reliability!.reliability.value, null);
  assert.equal((await listed()).overallScore, null);

  for (const item of normalRuns) {
    const locator = (await records.lookup(context.projectId, 'execution', item.execution.runId))!;
    await records.changeCase(locator, row => {
      assert.ok(row.reliabilityEvidence);
      row.reliabilityEvidence.answerTimedOut = true;
    });
  }
  const timedOutReport = await service.report(context, created.id, {});
  assert.equal(timedOutReport.reliability!.consistency.RES.value, 1);

  // Filtering by condition & class
  const faultOnly = await service.report(context, created.id, { class: 'FAULT' });
  assert.equal(faultOnly.pagination.total, 4);
  const timeoutOnly = await service.report(context, created.id, { condition: 'tool-timeout' });
  assert.equal(timeoutOnly.pagination.total, 2);
  await assert.rejects(
    () => service.report(context, created.id, { condition: 'text-envelope' }),
    (err: unknown) => err instanceof ApplicationError && err.definition.code === 'CASE_CONDITION_FILTER_INVALID',
  );

  // Overview skips baseline trend for reliability experiments
  const ov = await service.overview(context, created.id, { includeBaseline: true });
  assert.equal(ov.baselineTrend, undefined);
  assert.equal(ov.job?.totalCases, 8);

  // Single-slot retry preserves datasetCaseId & reliability
  const slotToRetry = fullReport.cases.find(c => c.reliability?.condition === 'empty-result')!;
  const retryRes = await service.retryHarborCase(context, created.id, slotToRetry.caseId, 'retry-slot-1');
  assert.equal(retryRes.state, 'queued');
  const retryCmd = await service.deviceSocket.claim(context, 'dev-1', true, false, 'harbor');
  assert.ok(retryCmd);
  assert.equal('runIds' in retryCmd.input && retryCmd.input.runIds.length, 1);
  assert.equal((bundledTrials[8] as { reliability?: { condition: string } }).reliability?.condition, 'empty-result');

  // Deleting individual reliability slot is rejected with 409
  await assert.rejects(
    () => service.removeCase!(context, created.id, slotToRetry.caseId),
    (err: unknown) => err instanceof ApplicationError &&
      err.definition.code === 'HARBOR_RELIABILITY_CASE_DELETE_UNSUPPORTED' &&
      httpStatusForError(err.definition.category) === 409,
  );

  // Copy preserves frozen reliability config and expands slots
  const copyPrep = await service.prepare(context, { requestId: 'req-copy-rel', sourceExperimentId: created.id }) as BenchmarkEnvironment;
  assert.equal(copyPrep.state, 'checking');
  const savedCopyPrep = preparations.get(copyPrep.taskId)!;
  assert.deepEqual(savedCopyPrep.harbor?.input.reliability, { catalogVersion: catalog.version });
  savedCopyPrep.harbor!.acknowledged = true;
  savedCopyPrep.harbor!.attempt = 1;
  savedCopyPrep.harbor!.offeredUntil = Date.now() + 60_000;
  await service.completeHarborPreparation(context, 'dev-1', copyPrep.taskId, 1, { kind: 'harbor-prepare', reliability: { protocol: 'harbor-reliability/v1', catalogVersion: catalog.version } });
  const copied = await service.copy(context, created.id, { taskId: copyPrep.taskId, contextDigest: copyPrep.contextDigest }, 'copy-rel-1');
  const copiedReport = await service.report(context, copied.id, {});
  assert.equal(copiedReport.progress.total, 8);
  assert.ok(copiedReport.reliability);
});
