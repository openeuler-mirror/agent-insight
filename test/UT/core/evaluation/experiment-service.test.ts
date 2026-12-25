import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createExperimentManagementReader, managedExperimentResultId } from '../../../../packages/core/evaluation/application/experiment-management';
import { pinnedCustomEvaluator } from '../../../../packages/core/evaluation/application/experiment-custom-evaluators';
import { createEvaluatorTraceRecorder } from '../../../../packages/core/evaluation/adapters/evaluator-trace';
import type { ObservationSpan } from '../../../../packages/core/observation/interfaces/trace-service';
import { createExperimentRetries } from '../../../../packages/core/evaluation/application/experiment-retries';
import { createExperimentRecords } from '../../../../packages/core/evaluation/adapters/experiment-records';
import { createExperimentRetryRecords } from '../../../../packages/core/evaluation/adapters/experiment-retry-postgresql';
import type { Evaluator } from '../../../../packages/core/evaluation/interfaces/evaluation-service';
import type { FrozenExperimentPlan } from '../../../../packages/core/evaluation/interfaces/experiment-service';
import type { ExperimentTrajectoryReader } from '../../../../packages/core/evaluation/interfaces/internal/experiments';
import { migrateSqlite } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance';
import { createSqliteRunner } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session';
import { readSchemaPlan } from '../../../../packages/core/foundation/storage/schema/schema-plan';
import { createExperimentDeviceTargets } from '../../../../packages/core/evaluation/application/experiment-device-targets';
import { createExperimentService, evaluateExperimentCase } from '../../../../packages/core/evaluation/application/experiments';
import { parseExperimentDraft } from '../../../../packages/core/evaluation/validation/experiment-input';
import { createManagedExperimentMutations } from '../../../../packages/core/evaluation/application/managed-experiment-mutations';
import type { ExperimentServiceDependencies } from '../../../../packages/core/evaluation/interfaces/internal/experiments';
import type { ExperimentExecutor } from '../../../../packages/core/evaluation/interfaces/experiment-service';
import type { ManagedExperimentMutationDependencies } from '../../../../packages/core/evaluation/interfaces/internal/managed-experiment-mutations';
import { executionProjection } from '../../../../packages/core/observation/application/indexed-observation';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';

const dataset = { id: '8c4b940d-f183-4882-8814-0d73cf6a2af8', revision: '1', digest: 'sha256:' + 'a'.repeat(64) };
const evaluators = [{ key: 'preset-text-exact-match', version: '1.0.0' }];
const selection = { caseId: 'case-1', traceId: 'b'.repeat(32), revision: 'c'.repeat(64), spanId: 'd'.repeat(16) };

test('requires exact Trace snapshots and rejects ambiguous duplicate case mappings', () => {
  const input = { name: 'Order experiment', plan: { mode: 'score_only', dataset, evaluators, evidence: [selection] } };
  assert.deepEqual(parseExperimentDraft(input), input);
  assert.throws(() => parseExperimentDraft({ ...input, plan: { ...input.plan, evidence: [selection, selection] } }),
    error => (error as { definition?: { code: string } }).definition?.code === 'EXPERIMENT_INVALID_PLAN');
  assert.throws(() => parseExperimentDraft({ ...input, plan: { ...input.plan, evidence: [{ ...selection, revision: '' }] } }));
  const many = [evaluators[0], ...['llm-a', 'llm-b', 'llm-c'].map(key => ({ key, version: '1.0.0' }))];
  const shared = { timeoutSeconds: 300, maxRetries: 1 };
  const multiple = { ...input, plan: { ...input.plan, evaluators: many, evaluatorDefaults: shared } };
  assert.deepEqual(parseExperimentDraft(multiple), multiple);
  assert.throws(() => parseExperimentDraft({ ...input, plan: { ...multiple.plan, evaluatorDefaults: { ...shared, maxRetries: 4 } } }));
  const setting = { ...evaluators[0], timeoutSeconds: 30, maxRetries: 1, matching: { caseSensitive: false } };
  const configured = { ...input, plan: { ...input.plan, evaluatorSettings: [setting] } };
  assert.deepEqual(parseExperimentDraft(configured), configured);
  for (const evaluatorSettings of [[{ ...setting, timeoutSeconds: 29 }], [{ ...setting, version: 'missing' }],
    [{ ...setting, matching: { fuzzyThreshold: 60 } }], [setting, setting]]) {
    assert.throws(() => parseExperimentDraft({ ...input, plan: { ...input.plan, evaluatorSettings } }));
  }
});

test('allows exact existing Trace evidence without a dataset, and requires a dataset for Agent execution', () => {
  const plan = { mode: 'score_only', evaluators, evidence: [{ ...selection, referenceOutput: 'Shipped' }] };
  const input = { name: 'Score Trace directly', plan };
  assert.deepEqual(parseExperimentDraft(input), input);
  const sourceAgent = { agentName: 'jiuwen-ee-' + 'a'.repeat(32), agentHarness: 'openjiuwen', traceAgentName: 'Order Agent' };
  const bound = { ...input, plan: { ...plan, sourceAgent } };
  assert.deepEqual(parseExperimentDraft(bound), bound);

  assert.throws(() => parseExperimentDraft({ ...input, plan: { ...plan, dataset: null } }));
  assert.throws(() => parseExperimentDraft({
    ...input, plan: { mode: 'execute_then_score', evaluators, executionTarget: 'opencode' },
  }));
});

test('preserves an optional exact reference override only for existing Trace cases', () => {
  const draft = { name: 'Reference check', plan: { mode: 'score_only', dataset, evaluators, evidence: [selection] } };
  for (const referenceOutput of ['Existing Trace answer', '']) {
    const changed = { ...draft, plan: { ...draft.plan, evidence: [{ ...selection, referenceOutput }] } };
    assert.deepEqual(parseExperimentDraft(changed), changed);
  }
  for (const referenceOutput of [null, 4, 'x'.repeat(200_001), '\0']) {
    assert.throws(() => parseExperimentDraft({ ...draft, plan: { ...draft.plan, evidence: [{ ...selection, referenceOutput }] } }));
  }
});

test('binds imported Tool and Skill context to a specific dataset revision and case', () => {
  const contextSource = { dataset: { ...dataset, revision: '2' }, caseId: 'catalog-case' };
  const draft = { name: 'Reference check', plan: { mode: 'score_only', dataset, evaluators,
    evidence: [{ ...selection, contextSource }] } };
  assert.deepEqual(parseExperimentDraft(draft), draft);
  assert.throws(() => parseExperimentDraft({ ...draft, plan: { ...draft.plan,
    evidence: [{ ...selection, contextSource: { ...contextSource, dataset: { ...dataset, digest: 'latest' } } }] } }));
});

test('passes the frozen Tool and Skill catalog and matching settings on each evaluator attempt', async () => {
  const context = { projectId: 'project', workspaceId: 'project', principalId: 'member', requestId: 'request' };
  const caseContext = { availableTools: [{ name: 'lookup' }], availableSkills: [{ name: 'orders' }] };
  let attempts = 0;
  const matching = { caseSensitive: false };
  const results = await evaluateExperimentCase(context, 'run', {
    id: 'case', input: 'Check the order', output: 'Shipped', reference: 'Shipped', caseContext,
  }, [{
    key: 'test-scorer', version: '1', required: ['output'], usesModel: true,
    async evaluate(attemptContext, input) {
      assert.deepEqual(input.caseContext, caseContext);
      assert.deepEqual(input.matching, matching);
      assert.ok(attemptContext.signal && !attemptContext.signal.aborted);
      if (++attempts === 1) throw new ApplicationError({ code: 'TEST_EVALUATOR_UNAVAILABLE', category: 'unavailable',
        safeMessage: 'Temporary fixture failure', retryable: true });
      return { caseId: input.caseId, evaluator: { key: 'test-scorer', version: '1' }, status: 'scored', score: 100, minimum: 0, maximum: 100 };
    },
  }], undefined, undefined, undefined, undefined, { evaluatorSettings: [{ key: 'test-scorer', version: '1', timeoutSeconds: 30, matching }],
      evaluatorDefaults: { timeoutSeconds: 600, maxRetries: 1 } });
  assert.equal(results[0].score, 100);
  assert.equal(results[0].evidence?.attempts, 2);
});

test('preserves a selected device and model in a validated experiment plan', () => {
  const deviceSelection = { clientId: 'device-123', platform: 'opencode', agent: 'opencode', model: 'company/model-2' };
  const draft = { name: 'Device experiment', plan: { mode: 'device_execute_then_score', dataset, evaluators,
    executionTarget: 'registered-device', deviceSelection } };
  assert.deepEqual(parseExperimentDraft(draft), draft);
  for (const kind of ['agent_group', 'swarm_skill']) {
    const assetRef = { kind, name: 'test-team', version: 'v1' };
    const collaboration = { mode: 'team', assetRef };
    const plan = { ...draft.plan, collaboration, deviceSelection: { ...deviceSelection,
      platform: 'openjiuwen', agent: 'jiuwen-ee-' + 'a'.repeat(32) } };
    assert.deepEqual(parseExperimentDraft({ ...draft, plan }).plan, plan);
    assert.throws(() => parseExperimentDraft({ ...draft, plan: { ...plan, deviceSelection } }));
    for (const change of [{ kind: 'skill' }, { name: '../unsafe' }, { path: '/local' }, { version: 2 }]) {
      assert.throws(() => parseExperimentDraft({ ...draft, plan: { ...plan,
        collaboration: { ...collaboration, assetRef: { ...assetRef, ...change } } } }));
    }
  }
  assert.throws(() => parseExperimentDraft({ ...draft, plan: { ...draft.plan, deviceSelection: { ...deviceSelection, clientId: '../other' } } }));
});

test('validates optional case selections for both execution modes', () => {
  const execution = { dataset, evaluators, executionTarget: 'opencode' };
  const plans = [
    { ...execution, mode: 'execute_then_score' },
    { ...execution, mode: 'device_execute_then_score',
      deviceSelection: { clientId: 'device-123', platform: 'opencode', agent: 'opencode' } },
  ];
  for (const plan of plans) {
    const draft = { name: 'Selected cases', plan: { ...plan, caseIds: ['case-2', 'case-1'] } };
    assert.deepEqual(parseExperimentDraft(draft), draft);
    for (const limits of [{ concurrency: 1, agentTimeoutSeconds: 30 }, { concurrency: 100, agentTimeoutSeconds: 3600 }]) {
      const configured = { ...draft, plan: { ...draft.plan, ...limits } };
      assert.deepEqual(parseExperimentDraft(configured), configured);
    }
    for (const limits of [{ concurrency: 0 }, { concurrency: 101 }, { concurrency: 1.5 },
      { agentTimeoutSeconds: 29 }, { agentTimeoutSeconds: 3601 }, { agentTimeoutSeconds: '600' }]) {
      assert.throws(() => parseExperimentDraft({ ...draft, plan: { ...draft.plan, ...limits } }), /请检查实验/);
    }
    for (const caseIds of [null, 'case-1', [], ['case-1', 'case-1'], ['bad\0id'],
      Array.from({ length: 101 }, (_, index) => String(index))]) {
      assert.throws(() => parseExperimentDraft({ ...draft, plan: { ...plan, caseIds } }), /请检查实验/);
    }
  }
  assert.throws(() => parseExperimentDraft({ name: 'Score Trace', plan: {
    mode: 'score_only', evaluators, evidence: [selection], concurrency: 2,
  } }), /请检查实验/);
  assert.throws(() => parseExperimentDraft({ name: 'Score Trace', plan: {
    mode: 'score_only', evaluators, evidence: [selection], caseIds: ['case-1'],
  } }), /请检查实验/);
});

test('resumes ordinary cases with the frozen parallelism and timeout and checkpoints each finished case', async () => {
  const context = { projectId: 'project', workspaceId: 'project', principalId: 'owner', requestId: 'request' };
  for (const settings of [{}, { concurrency: 2, agentTimeoutSeconds: 600 }]) {
    let active = 0;
    let peak = 0;
    const timeouts: number[] = [];
    const checkpoints: string[] = [];
    const events = new Map<string, string[]>();
    const started: string[] = [];
    const runtime: ExperimentExecutor = { key: 'fixture', version: '1', async executeCase(_context, input) {
      started.push(input.caseId);
      timeouts.push(input.timeoutMs);
      assert.equal(input.parallelCases, settings.concurrency === 2 ? true : undefined);
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, input.caseId === '1' ? 15 : 1));
      active--;
      return { text: 'ok', artifacts: [] };
    } };
    const records = {
      async claim() { return { jobId: 'run', ownerId: 'owner', savedCaseIds: ['0'], failedCaseIds: [], plan: {
        mode: 'execute_then_score', executionTarget: runtime.key, runtimeVersion: runtime.version, ...settings,
        evaluators: [], cases: ['1', '0', '2', '3'].map(id => ({ id, input: id, reference: 'ok' })),
      } }; },
      async recordCaseProgress(_context: unknown, _job: string, _lease: string, id: string, progress: { phase: string }) {
        events.set(id, [...(events.get(id) ?? []), progress.phase]);
      },
      async checkpointCase(_context: unknown, _id: string, _lease: string, caseId: string) { checkpoints.push(caseId); return true; },
      async finish() { return true; },
    };
    const service = createExperimentService({ records, runtimes: [runtime], evaluators: {}, evidence: {}, leaseMs: 60_000,
      reporter: { capture(error: unknown) { throw error; } } } as unknown as ExperimentServiceDependencies);
    let claims = 0;
    assert.equal(await service.workOnce(context, () => {
      claims++;
      assert.deepEqual(started, []);
    }), true);
    assert.equal(claims, 1);
    assert.equal(peak, settings.concurrency ?? 1);
    assert.deepEqual(started, ['1', '2', '3']);
    for (const id of started) assert.deepEqual(events.get(id), ['agent', 'evaluation', 'result']);
    assert.deepEqual(checkpoints, settings.concurrency === 2 ? ['2', '1', '3'] : ['1', '2', '3']);
    assert.deepEqual(timeouts, Array(3).fill((settings.agentTimeoutSeconds ?? 120) * 1000));
  }
});

test('pins an exact Agent evaluation version for device execution', () => {
  const agentVersion = { id: 'agent-' + 'a'.repeat(64), revision: '2', digest: 'sha256:' + 'd'.repeat(64) };
  const plan = { mode: 'device_execute_then_score', dataset, evaluators, executionTarget: 'registered-device',
    deviceSelection: { clientId: 'runner', platform: 'opencode', agent: 'opencode' }, agentVersion };
  const draft = { name: 'Device experiment with Agent version', plan };
  assert.deepEqual(parseExperimentDraft(draft), draft);
  assert.throws(() => parseExperimentDraft({ ...draft, plan: { ...plan, agentVersion: { ...agentVersion, digest: 'latest' } } }));
  assert.throws(() => parseExperimentDraft({ ...draft, plan: { ...plan, mode: 'execute_then_score' } }));
});

test('lists online OpenCode devices in the calling owner scope', async () => {
  const context = { projectId: 'project', workspaceId: 'project', principalId: 'member', requestId: 'request' };
  const device = { name: 'runner', hostname: 'local-runner', lastSeenAt: '2026-11-29T00:00:00Z' };
  const inventory = createExperimentDeviceTargets({
    async listRegistered(subject) {
      assert.deepEqual(subject, context);
      return [
        { ...device, id: 'mine', status: 'online', platforms: [{ id: 'opencode', models: ['local/main', 'local/main', 'invalid'] }] },
        { ...device, id: 'offline', status: 'offline', platforms: [{ id: 'opencode' }] },
        { ...device, id: 'unsupported', status: 'online', platforms: [{ id: 'openjiuwen' }] },
      ];
    },
  }, { clientId: 'configured', canUse: () => false });
  const { agents } = await inventory(context);
  assert.deepEqual(agents.map(agent => agent.name), ['opencode']);
  assert.deepEqual(agents[0].targets, [{ targetKey: 'registered-device', clientId: 'mine', hostname: 'local-runner',
    platform: 'opencode', agent: 'opencode', models: [{ id: 'local/main', label: 'local/main' }],
    supportsGenericTrace: true, supportsFaultInjection: false }]);
});

test('recovers enterprise Trace mappings from the owned device directory without enabling offline execution', async () => {
  const context = { projectId: 'project', workspaceId: 'project', principalId: 'member', requestId: 'request' };
  const active = 'jiuwen-ee-' + 'a'.repeat(32);
  const offline = 'jiuwen-ee-' + 'b'.repeat(32);
  const teamAssets = [{ kind: 'swarm_skill' as const, name: 'mail' }];
  const known = (id: string, traceAgentName?: string) => ({ id, label: traceAgentName ?? id, models: ['model'], traceAgentName, teamAssets });
  const inventory = createExperimentDeviceTargets({
    async listRegistered(subject) {
      assert.deepEqual(subject, context);
      return [
        { id: 'offline-old', name: 'old', status: 'offline', lastSeenAt: '2026-12-01T00:00:00Z',
          platforms: [{ id: 'openjiuwen', evaluationAgents: [known(offline, 'Old offline name')] }] },
        { id: 'offline-recent', name: 'recent', status: 'offline', lastSeenAt: '2026-12-08T00:00:00Z',
          platforms: [{ id: 'openjiuwen', evaluationAgents: [known(active, 'Stale online name'), known(offline, 'History name')] }] },
        { id: 'online-one', name: 'current', status: 'online', lastSeenAt: '2026-12-03T00:00:00Z',
          commands: [{ type: 'evaluation.execute', version: '5' }],
          platforms: [{ id: 'openjiuwen', evaluationAgents: [known(active, 'Current name')] }] },
      ];
    },
  });
  const { agents } = await inventory(context);
  const online = agents.find(row => row.name === active);
  const history = agents.find(row => row.name === offline);
  assert.equal(online?.traceAgentName, 'Current name');
  assert.deepEqual(online?.targets[0].teamAssets, teamAssets);
  assert.deepEqual(online?.targets.map(row => row.clientId), ['online-one']);
  assert.equal(history?.traceAgentName, 'History name');
  assert.equal(history?.executable, false);
  assert.deepEqual(history?.targets, []);
});

test('checks the pinned enterprise Agent when adding a Trace to an existing experiment', async () => {
  const context = { projectId: 'project', workspaceId: 'project', principalId: 'member', requestId: 'request' };
  const agentId = 'jiuwen-ee-' + 'a'.repeat(32);
  const personal = 'f'.repeat(32);
  const sourceAgent = { agentName: agentId, agentHarness: 'openjiuwen', traceAgentName: 'Orders' };
  let indexed: { agentName: string; traceRevision: string } | undefined;
  const append = createManagedExperimentMutations({
    async readTraceSources(_context, ids) {
      return indexed ? ids.map(traceId => ({ traceId, framework: 'jiuwen', ...indexed! })) : [];
    },
    records: {
      async read() {
        return { revision: '1', state: 'completed', createdAt: '2026-12-09T00:00:00Z', results: [],
          plan: { mode: 'score_only', evaluators, cases: [], evidence: [], sourceAgent } };
      },
      async replay() { return undefined; },
      async append(_context, _id, _key, _digest, _revision, _state, additions) {
        assert.equal(additions[0].frozen.traceId, selection.traceId);
        assert.equal(additions[0].results[0].score, 100);
        return { added: additions.length, reused: 0, evaluating: false };
      },
    },
    evaluators: { get() { return { ...evaluators[0], required: ['output'],
      async evaluate(_context, input) { return { caseId: input.caseId, evaluator: evaluators[0], status: 'scored',
        score: input.output === input.reference ? 100 : 0, minimum: 0, maximum: 100 }; } }; } },
    evidence: { async readOutputs() {
      return { outputs: new Map([[selection.spanId, '42']]), input: 'What is 19 + 23?',
        artifact: { projectId: 'project', id: 'artifact', revision: '1', digest: 'sha256:' + 'd'.repeat(64), sizeBytes: 20 } };
    } },
    observation: { async getTraceDetail(_context, id) {
      return { traceId: id, revision: selection.revision, rootSpanId: selection.spanId,
        spans: [{ traceId: id, spanId: selection.spanId, name: 'agent', startTimeUnixNano: '1000000000', endTimeUnixNano: '2000000000',
          attributes: { 'agent_insight.framework': 'jiuwen', 'gen_ai.operation.name': 'invoke_agent',
            'agent.name': id === personal || indexed ? 'jiuwenswarm' : agentId, output: '42' } }] };
    } },
    projection: executionProjection,
  } as ManagedExperimentMutationDependencies);
  await assert.rejects(append.append(context, 'experiment', [{ ...selection, traceId: personal, referenceOutput: '42' }], 'reject-personal'),
    (error: { definition?: { code: string } }) => error.definition?.code === 'EXPERIMENT_CASE_TRACE_MISMATCH');
  assert.deepEqual(await append.append(context, 'experiment', [{ ...selection, referenceOutput: '42' }], 'selected-agent'),
    { added: 1, reused: 0, evaluating: false });
  indexed = { agentName: agentId, traceRevision: selection.revision };
  assert.equal((await append.append(context, 'experiment', [{ ...selection, referenceOutput: '42' }], 'older-device')).added, 1);
  for (const source of [{ ...indexed, agentName: 'jiuwen-ee-' + 'b'.repeat(32) }, { ...indexed, traceRevision: 'stale' }]) {
    indexed = source;
    await assert.rejects(append.append(context, 'experiment', [{ ...selection, referenceOutput: '42' }], 'invalid-source'),
      (error: { definition?: { code: string } }) => error.definition?.code === 'EXPERIMENT_CASE_TRACE_MISMATCH');
  }
});

test('list summary publishes adjusted completed scores and identifies partial results', async () => {
  const { summarizeExperimentList } = await import('../../../../packages/core/evaluation/application/experiment-list');
  const evaluator = evaluators[0];
  const results = [
    { caseId: 'first', evaluator, status: 'scored' as const, score: 75, minimum: 0, maximum: 100 },
    { caseId: 'second', evaluator, status: 'scored' as const, score: 90, minimum: 0, maximum: 100 },
    { caseId: 'third', evaluator, status: 'unscored' as const, reason: 'Missing response' },
  ];
  assert.deepEqual(summarizeExperimentList('completed', 3, results, row => row.caseId === 'first' ? 0 : undefined),
    { caseCount: 3, overallScore: 45, partial: false });
  assert.equal(summarizeExperimentList('partial', 3, [...results, {
    status: 'unscored', failureCode: 'SKILL_TRIGGER_ANNOTATION_REQUIRED',
  }]).partial, true);
  assert.equal(summarizeExperimentList('partial', 1, [{
    status: 'unscored', failureCode: 'SKILL_TRIGGER_ANNOTATION_REQUIRED',
  }]).partial, false);
  assert.deepEqual(summarizeExperimentList('failed', 3, results), { caseCount: 3, overallScore: null, partial: false });
  assert.deepEqual(summarizeExperimentList('running', 3, results), { caseCount: 3, overallScore: null, partial: false });
});

test('validates score-only watch and model comparison plans with no initial Trace', () => {
  const base = { name: 'Follow and compare', plan: { mode: 'score_only', evidence: [], evaluators } };
  const watch = { agentName: 'build' };
  const comparison = { agentName: 'build', modelA: 'model-a', modelB: 'model-b' };
  for (const plan of [{ ...base.plan, watch }, { ...base.plan, comparison, dataset }]) {
    assert.deepEqual(parseExperimentDraft({ ...base, plan }), { ...base, plan });
  }
  for (const plan of [base.plan, { ...base.plan, watch, dataset }, { ...base.plan, watch, comparison },
    { ...base.plan, comparison: { ...comparison, modelB: 'model-a' } },
    { ...base.plan, comparison, evidence: [selection] }]) {
    assert.throws(() => parseExperimentDraft({ ...base, plan }), /请检查实验/);
  }
});

test('trajectory evaluators read a pinned Trace in ordinary experiments only', async () => {
  const context = { projectId: 'project', workspaceId: 'project', principalId: 'member', requestId: 'request' };
  const artifact = { ...dataset, projectId: 'project', sizeBytes: 24 };
  const trajectory = { artifact, traceId: selection.traceId };
  const conversation = [{ input: 'Check the order', expectedOutput: 'Shipped' }];
  const skillTrigger = { expected: true, skillName: 'orders' };
  const scorer: import('../../../../packages/core/evaluation/interfaces/evaluation-service').Evaluator = {
    key: 'trajectory', version: '1.0.0', required: ['trajectory'],
    async evaluate(scope, input, reader) {
      assert.deepEqual(input.trajectory, trajectory);
      assert.deepEqual(input.conversation, conversation);
      assert.deepEqual(input.skillTrigger, skillTrigger);
      assert.equal(input.faultInjectionType, 'timeout');
      assert.deepEqual(await reader.read(scope, input.trajectory!), { items: [{ name: 'lookup' }] });
      return { caseId: input.caseId, evaluator: scorer, status: 'scored', score: 100, minimum: 0, maximum: 100 };
    },
  };
  const { getExperimentEvaluators } = await import('../../../../packages/core/evaluation/application/experiments');
  const scorers = { list: () => [scorer], get: () => scorer };
  assert.throws(() => getExperimentEvaluators(scorers, [scorer]));
  assert.deepEqual(getExperimentEvaluators(scorers, [scorer], true), [scorer]);
  const item = { id: 'lookup', input: 'Check the order', reference: 'Shipped', artifact, traceId: selection.traceId,
    conversation, skillTrigger, faultInjectionType: 'timeout' };
  const results = await evaluateExperimentCase(context, 'run', item, [scorer], undefined, undefined, async (_scope, id, saved) => {
    assert.equal(id, selection.traceId);
    assert.deepEqual(saved, artifact);
    return { trajectory, reader: { async read() { return { items: [{ name: 'lookup' }] }; } } };
  });
  assert.equal(results[0]?.score, 100);
});

test('completing the scoring stage releases its deadline during optional Skill advice', async () => {
  const ctx = { projectId: 'p', workspaceId: 'p', principalId: 'actor', requestId: 'unit' };
  const ref = { key: 'test-trajectory', version: '1' };
  const result = await evaluateExperimentCase(ctx, 'run', { id: 'case', input: 'Q', output: 'A' }, [{
    ...ref, required: ['output'], async evaluate(scope, input) {
      input.scoringComplete!();
      await new Promise(resolve => setTimeout(resolve, 30));
      scope.signal?.throwIfAborted();
      return { caseId: input.caseId, evaluator: ref, status: 'scored', score: 80, minimum: 0, maximum: 100 };
    },
  }], undefined, undefined, undefined, undefined, { evaluatorSettings: [{ ...ref, timeoutSeconds: 0.01 }] });
  assert.equal(result[0].score, 80);
});

async function ordinaryRun(t: TestContext, plan: FrozenExperimentPlan, scorers: Evaluator[],
  runtimes: ExperimentExecutor[] = [], readTrajectory?: ExperimentTrajectoryReader, leaseMs = 60_000) {
  const dir = await mkdtemp(join(tmpdir(), 'ordinary-retry-'));
  const file = join(dir, 'platform.sqlite');
  const schema = readSchemaPlan(resolve(__dirname, '../../../../packages/core/foundation/storage/schema/transactional/sqlite/upgrades'));
  await migrateSqlite(file, schema);
  const runner = createSqliteRunner(file, schema);
  t.after(async () => { await runner.close(); await rm(dir, { recursive: true, force: true }); });
  const context = { projectId: 'default', workspaceId: 'default', principalId: 'owner', requestId: 'test' };
  const id = randomUUID();
  const records = createExperimentRecords(runner, context.projectId);
  const common = {
    evaluators: { list: () => scorers, get: (ref: { key: string; version: string }) =>
      scorers.find(row => row.key === ref.key && row.version === ref.version) },
    runtimes, instanceId: 'test', leaseMs,
    reporter: { capture: () => ({ category: 'upstream-failure' as const,
      response: { code: 'TEST_FAILURE', error_id: 'error', request_id: 'test', message: 'fixture failure', retryable: true } }) },
  };
  const datasets = { get: async () => ({ ...dataset, cases: plan.cases }) } as unknown as ExperimentServiceDependencies['datasets'];
  const experiments = createExperimentService({ ...common, records, datasets,
    evidence: { readTrajectory, async readOutputs() { throw new Error('case evidence is already frozen'); } } });
  const retries = createExperimentRetries({ ...common, records: createExperimentRetryRecords(runner), readTrajectory });
  const reader = createExperimentManagementReader({ experiments, datasets, readPlan: async () => plan });
  await records.create(context, { id, key: 'create', name: 'ordinary', createdAt: new Date().toISOString(), plan, requestDigest: 'test' });
  await records.start(context, id, { runId: randomUUID(), key: 'start' });
  return {
    run: (signal?: AbortSignal) => experiments.workOnce({ ...context, signal }), report: () => experiments.report(context, id),
    summary: async () => (await experiments.list(context, [id]))[0].listSummary!,
    cases: (caseId?: string) => reader.readCases(context, id, caseId),
    retryCase: (caseId: string) => retries.retry(context, id, { kind: 'case', id: caseId }, randomUUID()),
    retryScore: (caseId: string, evaluator: { key: string; version: string }) =>
      retries.retry(context, id, { kind: 'result', id: managedExperimentResultId(id, { caseId, evaluator }) }, randomUUID()),
    workRetry: () => retries.workOnce(context),
  };
}

test('device output and each score are visible while a case runs and resume after a lost lease', { timeout: 8000 }, async t => {
  const received = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const first = { key: 'test-first', version: '1.0.0' };
  const second = { key: 'test-second', version: '1.0.0' };
  const calls: string[] = [];
  const traceId = 'a'.repeat(32);
  const runtime: ExperimentExecutor = { key: 'test-runtime', version: '1', async executeCase() {
    calls.push('device');
    return { text: 'frozen answer', traceId, artifacts: [] };
  } };
  const scorers: Evaluator[] = [first, second].map(ref => ({ ...ref, required: [], async evaluate(_scope, input) {
    calls.push(ref.key);
    assert.equal(input.output, 'frozen answer');
    if (ref === second) {
      received.resolve();
      await release.promise;
    }
    return { caseId: input.caseId, evaluator: ref, status: 'scored', score: 90, minimum: 0, maximum: 100 };
  } }));
  const run = await ordinaryRun(t, { mode: 'execute_then_score', dataset, executionTarget: runtime.key, runtimeVersion: runtime.version,
    evaluators: [first, second], cases: [{ id: 'case', input: 'question', reference: 'frozen answer' }] }, scorers, [runtime], undefined, 200);
  const stop = new AbortController();
  const work = run.run(stop.signal);
  try {
    await received.promise;
    const detail = await run.cases('case');
    assert.equal(detail.cases[0].state, 'running');
    assert.equal(detail.cases[0].actualOutput, 'frozen answer');
    assert.equal(detail.cases[0].traceId, traceId);
    assert.deepEqual(detail.cases[0].progress?.evaluators.map(ref => ref.state), ['scored', 'running']);
    assert.deepEqual(detail.results.map(result => [result.evaluator.key, result.provisional]), [[first.key, true]]);
    assert.deepEqual((await run.cases()).results, []);
    assert.equal((await run.report()).job?.completedCases, 0);
  } finally {
    stop.abort();
    release.resolve();
    await work;
  }
  // The replacement worker takes over after the previous worker stops renewing.
  await new Promise(resolve => setTimeout(resolve, 220));
  assert.equal(await run.run(), true);
  const complete = await run.report();
  assert.equal(complete.job?.state, 'completed');
  assert.equal(complete.job?.completedCases, 1);
  assert.equal(complete.job?.caseProgress?.case.partialResults, undefined);
  assert.deepEqual(calls, ['device', first.key, second.key, second.key]);
  const detail = await run.cases('case');
  assert.equal(detail.cases[0].actualOutput, 'frozen answer');
  assert.deepEqual(detail.results.map(result => [result.evaluator.key, result.provisional]), [[first.key, undefined], [second.key, undefined]]);
});

test('a malformed structured judge response retries by default and preserves the sibling score, Trace and safe error', async t => {
  const answer = { key: 'preset-result-answer', version: '1.0.0' };
  const { createBuiltinEvaluatorRegistry } = await import('../../../../extensions/evaluation/evaluators');
  let attempts = 0;
  const registry = createBuiltinEvaluatorRegistry({ async judge(_scope, request) {
    if (request.sessionTitle === 'exp-judge-statement-extraction') attempts++;
    return '{"truncated response":';
  } });
  const rows = [answer, evaluators[0]];
  const run = await ordinaryRun(t, { mode: 'score_only', evidence: [selection], evaluators: rows,
    cases: [{ id: selection.caseId, input: 'Check the order', output: 'Shipped', reference: 'Shipped', traceId: selection.traceId }] },
    rows.map(ref => registry.get(ref)!));
  await run.run();
  assert.equal(attempts, 3);
  const report = await run.report();
  assert.deepEqual(report.job?.caseProgress?.[selection.caseId].evaluators.map(slot => slot.state), ['failed', 'scored']);
  assert.equal(report.experiment.listSummary?.partial, true);
  assert.deepEqual(report.results.map(row => row.score), [undefined, 100]);
  assert.equal(report.results[0].evidence?.attempts, 3);
  const { cases: [row] } = await run.cases();
  assert.equal(row.traceId, selection.traceId);
  assert.equal(row.actualOutput, 'Shipped');
  assert.deepEqual(row.failure, { code: 'EXPERIMENT_JUDGE_OUTPUT_INVALID_JSON',
    message: 'The evaluator model returned invalid JSON or an unexpected structure.' });
  await run.retryScore(selection.caseId, rows[1]);
  await run.workRetry();
  const retried = await run.report();
  assert.equal(retried.job?.state, 'failed');
  assert.equal(retried.job?.completedCases, 0);
  assert.equal(retried.experiment.state, 'failed');
  assert.equal((await run.cases()).cases[0].state, 'failed');
  assert.equal(retried.results[1].score, 100);
});

test('a missing trigger annotation fails its slot and preserves its sibling score and frozen answer', async t => {
  const ref = { key: 'skill-trigger-analyzer', version: '1.0.0' };
  const { createBuiltinEvaluatorRegistry } = await import('../../../../extensions/evaluation/evaluators');
  const registry = createBuiltinEvaluatorRegistry();
  const rows = [ref, evaluators[0]];
  const trace = { traceId: selection.traceId, artifact: { id: 'proof', revision: '1', projectId: 'default', digest: dataset.digest, sizeBytes: 0 } };
  const run = await ordinaryRun(t, { mode: 'score_only', evidence: [selection], evaluators: rows,
    cases: [{ id: selection.caseId, input: 'Check the synthetic order status', output: 'Shipped', reference: 'Shipped', ...trace }] },
    rows.map(row => registry.get(row)!), [], async () => ({ trajectory: trace, reader: { async read() { return { items: [] }; } } }));
  await run.run();
  const report = await run.report();
  assert.equal(report.job?.state, 'failed');
  assert.deepEqual(report.job?.caseProgress?.[selection.caseId].evaluators.map(slot => slot.state), ['failed', 'scored']);
  assert.equal(report.experiment.listSummary?.partial, true);
  assert.equal(report.results[1].score, 100);
  const detail = await run.cases();
  assert.equal(detail.cases[0].actualOutput, 'Shipped');
  assert.equal(detail.cases[0].failure?.code, 'SKILL_TRIGGER_ANNOTATION_REQUIRED');
});

test('concurrent ordinary cases keep successful scores and a generated retry exposes only its own Trace and scores', async t => {
  const ref = evaluators[0];
  let attempt: 'initial' | 'fail' | 'pass' = 'initial';
  const calls: string[] = [];
  const score: Evaluator = { ...ref, required: ['output'], async evaluate(_ctx, input) {
    return { caseId: input.caseId, evaluator: ref, status: 'scored', score: Number(input.output), minimum: 0, maximum: 100 };
  } };
  const snapshots = { initial: 'a'.repeat(32), pass: 'b'.repeat(32) };
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const runtime: ExperimentExecutor = { key: 'test', version: '1', async executeCase(_ctx, input) {
    calls.push(input.caseId);
    if (attempt === 'fail') {
      started.resolve();
      await finish.promise;
      throw new Error('retry failed before returning a Trace');
    }
    if (input.caseId === 'a') throw new Error('a failed');
    return { text: attempt === 'pass' ? '80' : input.caseId === 'b' ? '100' : '0', traceId: snapshots[attempt], artifacts: [] };
  } };
  const run = await ordinaryRun(t, { mode: 'execute_then_score', dataset, executionTarget: runtime.key, runtimeVersion: runtime.version,
    evaluators: [ref], concurrency: 2, cases: ['a', 'b', 'c'].map(id => ({ id, input: id, reference: '' })) }, [score], [runtime]);
  await run.run();
  assert.deepEqual(calls.slice(0, 2).sort(), ['a', 'b']);
  assert.deepEqual(calls.slice(2), ['c']);
  const initial = await run.report();
  assert.equal(initial.job?.state, 'failed');
  assert.equal(initial.job.completedCases, 2);
  assert.deepEqual(initial.results.map(row => [row.caseId, row.score]), [['b', 100], ['c', 0]]);
  assert.equal((await run.summary()).overallScore, 50);
  assert.equal((await run.summary()).partial, true);

  async function assertHidden(state: string) {
    const report = await run.report();
    assert.deepEqual(report.results.map(row => [row.caseId, row.score]), [['c', 0]]);
    assert.equal(report.job?.completedCases, 1);
    assert.equal(report.job?.caseProgress?.b, undefined);
    const detail = await run.cases();
    const b = detail.cases.find(row => row.id === 'b')!;
    assert.equal(b.state, state);
    assert.equal(b.traceId, undefined);
    assert.ok(detail.results.every(row => row.caseId !== 'b'));
    assert.equal((await run.summary()).overallScore, 0);
  }
  attempt = 'fail';
  await run.retryCase('b');
  await assertHidden('queued');
  const retry = run.workRetry();
  await started.promise;
  try { await assertHidden('running'); } finally { finish.resolve(); await retry; }
  await assertHidden('failed');
  attempt = 'pass';
  await run.retryCase('b');
  await run.workRetry();
  const detail = await run.cases();
  assert.equal(detail.cases.find(row => row.id === 'b')?.traceId, snapshots.pass);
  assert.deepEqual(detail.results.map(row => [row.caseId, row.score]), [['b', 80], ['c', 0]]);
  assert.equal((await run.summary()).overallScore, 40);
});

test('trajectory-only case and result retries use frozen evidence and retain published scores after a failed result retry', async t => {
  const refs = ['first', 'second'].map(key => ({ key, version: '1' }));
  const artifact = { ...dataset, projectId: 'default', sizeBytes: 12 };
  let missing = true;
  let failRead = false;
  const calls: string[] = [];
  const readTrajectory: ExperimentTrajectoryReader = async (_ctx, traceId, frozen) => {
    assert.deepEqual(frozen, artifact);
    assert.equal(traceId, selection.traceId);
    if (failRead) throw new Error('fixture read failure');
    return { trajectory: { artifact, traceId }, reader: { read: async () => ({ items: [] }) } };
  };
  const scorers: Evaluator[] = refs.map(ref => ({ ...ref, required: ['trajectory'], async evaluate(_ctx, input) {
    calls.push(ref.key);
    assert.equal(input.output, null);
    assert.equal(input.trajectory?.traceId, selection.traceId);
    if (missing && ref === refs[1]) return { caseId: input.caseId, evaluator: ref, status: 'unscored', reason: 'unavailable' };
    return { caseId: input.caseId, evaluator: ref, status: 'scored', score: ref === refs[0] ? 100 : 60, minimum: 0, maximum: 100 };
  } }));
  const plan = { mode: 'score_only' as const, evidence: [selection], evaluators: refs, cases: [
    { id: selection.caseId, input: 'evaluate actions', reference: '', output: null, traceId: selection.traceId, artifact },
  ] };
  const run = await ordinaryRun(t, plan, scorers, [], readTrajectory);
  await run.run();
  assert.deepEqual(calls, ['first', 'second']);
  assert.deepEqual((await run.report()).results.map(row => row.status), ['scored', 'unscored']);
  missing = false;
  await run.retryCase(selection.caseId);
  const queued = await run.cases();
  assert.equal(queued.cases[0].traceId, selection.traceId);
  assert.deepEqual(queued.cases[0].retry?.evaluators, [refs[1]]);
  assert.deepEqual(queued.results.map(row => row.score), [100]);
  await run.workRetry();
  assert.deepEqual(calls, ['first', 'second', 'second']);
  assert.deepEqual((await run.report()).results.map(row => row.score), [100, 60]);

  failRead = true;
  await run.retryScore(selection.caseId, refs[0]);
  await run.workRetry();
  assert.equal((await run.cases()).cases[0].state, 'failed');
  assert.deepEqual((await run.report()).results.map(row => row.score), [100, 60]);
  failRead = false;
  await run.retryScore(selection.caseId, refs[1]);
  await run.workRetry();
  assert.deepEqual((await run.report()).results.map(row => row.score), [100, 60]);
  assert.equal((await run.cases()).cases[0].state, 'failed');
  await run.retryCase(selection.caseId);
  assert.deepEqual((await run.cases()).cases[0].retry?.evaluators, [refs[0]]);
  await run.workRetry();
  assert.equal((await run.cases()).cases[0].state, 'completed');
  assert.deepEqual((await run.report()).results.map(row => row.score), [100, 60]);
  assert.deepEqual(calls, ['first', 'second', 'second', 'second', 'first']);

  const noArtifact = await ordinaryRun(t, { ...plan, cases: [{ ...plan.cases[0], artifact: undefined }] },
    scorers, [], async () => undefined);
  await noArtifact.run();
  await assert.rejects(noArtifact.retryCase(selection.caseId), /缺少所选评估器/);
  const text = await ordinaryRun(t, { ...plan, evaluators: [refs[0]] },
    [{ ...scorers[0], required: ['output', 'trajectory'] }], [], readTrajectory);
  await text.run();
  await assert.rejects(text.retryScore(selection.caseId, refs[0]), /缺少所选评估器/);
});

test('ordinary custom scoring keeps master evidence and retries malformed or incomplete judge output', async () => {
  const context = { projectId: 'project', workspaceId: 'project', principalId: 'member', requestId: 'custom' };
  const definition = { id: 'review', version: 'v2', name: 'Review', systemPrompt: 'Use {{input}}', userPrompt: '{{dataset_input}}\n{{output}}' };
  const row = { id: 'case', input: 'task ' + 'x'.repeat(4500), datasetInput: 'task', output: 'y'.repeat(6100) + 'end', reference: 'private reference' };
  const ref = { key: definition.id, version: definition.version };
  let calls = 0;
  const traces: (readonly ObservationSpan[])[] = [];
  const recordTrace = createEvaluatorTraceRecorder({
    async acceptSpans(scope, spans) {
      assert.equal(scope.principalId, context.principalId);
      traces.push(spans);
      return { receiptId: 'trace-receipt', state: 'accepted', sha256: 'test' };
    },
  }, { capture() { throw new Error('unexpected Trace persistence error'); } }, 'test');
  const scorer = pinnedCustomEvaluator(definition, { resolve: async () => definition, recordTrace, judge: async (_, prompt, _model, system) => {
    calls++;
    assert.equal(system, 'Use ' + row.input);
    assert.ok(prompt.includes(row.output));
    assert.ok(!prompt.includes(row.reference) && !system.includes(row.reference));
    if (calls === 1) return 'invalid';
    return 'JSON: ' + JSON.stringify({ score: 0.8, summary: 'Reviewed', verdict: 'partial', evidence: { md: 'overall' },
      points: [{ label: 'Free point', score: 1, evidence: { json: { matches: true } } }] });
  } });
  const [result] = await evaluateExperimentCase(context, 'run', row, [scorer], undefined, undefined, undefined, undefined, { evaluatorSettings: [{ ...ref, maxRetries: 2 }] });
  assert.equal(calls, 2);
  assert.equal(result.score, 80);
  assert.equal(traces.length, 1);
  const [evaluatorRoot, modelStep] = traces[0];
  assert.equal(result.evaluationTraceId, evaluatorRoot.traceId);
  assert.equal(evaluatorRoot.attributes.output, 'Reviewed');
  assert.equal(evaluatorRoot.attributes['agent.name'], 'experiment-judge');
  assert.equal(evaluatorRoot.attributes['evaluation.evaluator.id'], definition.id);
  assert.equal(evaluatorRoot.attributes['evaluation.evaluator.name'], definition.name);
  assert.equal(evaluatorRoot.attributes['evaluation.evaluator.version'], definition.version);
  assert.equal(modelStep.parentSpanId, evaluatorRoot.spanId);
  assert.equal(modelStep.attributes['agent.name'], 'experiment-judge');
  assert.deepEqual(result.evidence, { evaluatorName: 'Review', evaluatorCategory: 'res', md: 'overall', summary: 'Reviewed', reason: 'Reviewed',
    verdict: 'warn', points: [{ label: 'Free point', score: 100, maximum: 100, evidence: { json: { matches: true } } }], attempts: 2 });
  const [mismatch] = await evaluateExperimentCase(context, 'run', { ...row, datasetInput: 'another task' }, [scorer]);
  assert.equal(mismatch.status, 'unscored');
  assert.equal(mismatch.reason, 'EXPERIMENT_CUSTOM_DATASET_INPUT_MISMATCH');
  const artifact = { ...dataset, projectId: context.projectId, sizeBytes: 10 };
  const [recorded] = await evaluateExperimentCase(context, 'existing-trace',
    { ...row, artifact, input: row.datasetInput, recordedInput: 'a different recorded question' }, [scorer]);
  assert.equal(recorded.reason, 'EXPERIMENT_CUSTOM_DATASET_INPUT_MISMATCH');
  assert.equal(calls, 2);

  const withSkill = { ...definition, skills: [{ name: 'rubric', rubric: 'Check completeness.' }] };
  let skillCalls = 0;
  const skillScorer = pinnedCustomEvaluator(withSkill, {
    resolve: async () => withSkill, recordTrace, judge: async (_, prompt) => {
      assert.match(prompt, /required fields verdict \(pass\/warn\/fail\), summary and score \(0–100\)/);
      assert.doesNotMatch(prompt, /optional score/);
      return ++skillCalls === 1 ? '{"verdict":"pass","summary":"Missing score"}'
        : '{"verdict":"pass","score":85,"summary":"Reviewed with Skill"}';
    },
  });
  const [skillResult] = await evaluateExperimentCase(context, 'run-with-skill', row, [skillScorer], undefined, undefined,
    undefined, undefined, { evaluatorSettings: [{ ...ref, maxRetries: 2 }] });
  assert.equal(skillCalls, 2);
  assert.equal(skillResult.score, 85);
  assert.equal(skillResult.evidence?.attempts, 2);
  const [skillRoot, skillModelStep] = traces[1];
  assert.equal(skillResult.evaluationTraceId, skillRoot.traceId);
  assert.equal(skillRoot.attributes['agent.name'], withSkill.name);
  assert.equal(skillModelStep.attributes['agent.name'], withSkill.name);

  let malformedSkillCalls = 0;
  const malformedSkillScorer = pinnedCustomEvaluator(withSkill, {
    resolve: async () => withSkill, judge: async () => ++malformedSkillCalls === 1 ? 'invalid'
      : '{"verdict":"pass","score":85,"summary":"Reviewed with Skill"}',
  });
  const [repaired] = await evaluateExperimentCase(context, 'malformed-with-skill', row, [malformedSkillScorer], undefined,
    undefined, undefined, undefined, { evaluatorSettings: [{ ...ref, maxRetries: 2 }] });
  assert.equal(malformedSkillCalls, 2);
  assert.equal(repaired.score, 85);

  const plainScorer = pinnedCustomEvaluator(definition, {
    resolve: async () => definition, judge: async (_, prompt) => {
      assert.match(prompt, /optional score/);
      return '{"verdict":"pass","summary":"Qualitative result"}';
    },
  });
  const [qualitative] = await evaluateExperimentCase(context, 'qualitative', row, [plainScorer]);
  assert.equal(qualitative.status, 'unscored');
  assert.equal(qualitative.reason, 'Qualitative result');
  assert.equal(qualitative.failureCode, undefined);
});

test('ordinary custom evaluator receives the ordered tool sequence and failures from the full pinned Trace', async () => {
  const context = { projectId: 'project', principalId: 'member', requestId: 'long-trace' };
  const definition = { id: 'tools', version: 'v1', name: 'Tool review', systemPrompt: '{{trajectory}}' };
  const traceId = selection.traceId;
  const root = { traceId, spanId: 'root', name: 'agent', startTimeUnixNano: '0', attributes: {} };
  for (const count of [100, 205]) {
    const tools = Array.from({ length: count }, (_, i) => ({
      traceId, parentSpanId: root.spanId, spanId: String(i + 1), startTimeUnixNano: String(i + 1), name: 'execute_tool',
      attributes: { 'gen_ai.tool.name': i === 59 ? 'critical-tool' : 'tool-' + (i + 1),
        'otel.status_code': i === count - 1 ? 2 : 1 },
    }));
    const model = { ...root, spanId: 'llm', name: 'model-only', attributes: { kind: 'llm' } };
    const scorer = pinnedCustomEvaluator(definition, { resolve: async () => definition, judge: async (_ctx, _user, _model, system) => {
      const lines = system?.split('\n') ?? [];
      assert.equal(lines[0], `工具调用序列（共 ${count} 次）：`);
      assert.equal(lines[60], '60. critical-tool');
      assert.equal(lines.at(-2), count === 100 ? '100. tool-100' : '200. tool-200');
      assert.equal(lines.at(-1), '失败项：tool-' + count);
      assert.equal(lines.length, Math.min(count, 200) + 2);
      assert.doesNotMatch(system!, /model-only/);
      return '{"score":85}';
    } });
    const result = await scorer.evaluate(context, { caseId: 'case', trajectory: { artifact: dataset, traceId } }, {
      async read(_ctx, _ref, cursor) {
        return cursor === undefined ? { items: [root, model, ...tools.slice(0, 40)], nextCursor: 'rest' }
          : { items: tools.slice(40).reverse() };
      },
    });
    assert.equal(result.score, 85);
  }
});
