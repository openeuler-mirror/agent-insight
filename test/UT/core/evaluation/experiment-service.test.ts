import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createExperimentManagementReader, managedExperimentResultId } from '../../../../packages/core/evaluation/application/experiment-management';
import { pinnedCustomEvaluator } from '../../../../packages/core/evaluation/application/experiment-custom-evaluators';
import { createEvaluatorTraceRecorder } from '../../../../packages/core/evaluation/adapters/evaluator-trace';
import { createExperimentEvidence } from '../../../../packages/core/evaluation/adapters/trace-outputs';
import type { ObservationSpan } from '../../../../packages/core/observation/interfaces/trace-service';
import { createExperimentRetries } from '../../../../packages/core/evaluation/application/experiment-retries';
import { createExperimentFeedbackPostgresql } from '../../../../packages/core/evaluation/adapters/experiment-feedback-postgresql';
import { createWorkbenchRecords } from '../../../../packages/core/evaluation/adapters/workbench-native-postgresql';
import { createTraceSkillReviews, traceSkillKey } from '../../../../packages/core/evaluation/application/trace-skill-reviews';
import type { TraceSkillReview } from '../../../../packages/core/evaluation/interfaces/internal/workbench-native-records';
import { createManagedExperimentRecords } from '../../../../packages/core/evaluation/adapters/managed-experiment-postgresql';
import { createExperimentTraceLinkRecords } from '../../../../packages/core/evaluation/adapters/experiment-trace-links';
import { createExperimentTraceLinkWorker } from '../../../../packages/core/evaluation/application/experiment-trace-links';
import { createExperimentRecords } from '../../../../packages/core/evaluation/adapters/experiment-records';
import { createExperimentRetryRecords } from '../../../../packages/core/evaluation/adapters/experiment-retry-postgresql';
import type { Evaluator } from '../../../../packages/core/evaluation/interfaces/evaluation-service';
import type { ExperimentReport, FrozenExperimentPlan } from '../../../../packages/core/evaluation/interfaces/experiment-service';
import type { ExperimentTrajectoryReader } from '../../../../packages/core/evaluation/interfaces/internal/experiments';
import { migrateSqlite } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance';
import { createSqliteRunner } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session';
import { readSchemaPlan } from '../../../../packages/core/foundation/storage/schema/schema-plan';
import { createExperimentDeviceTargets } from '../../../../packages/core/evaluation/application/experiment-device-targets';
import { createExperimentService, evaluateExperimentCase } from '../../../../packages/core/evaluation/application/experiments';
import { parseExperimentDraft, validateExperimentTarget } from '../../../../packages/core/evaluation/validation/experiment-input';
import { createManagedExperimentMutations } from '../../../../packages/core/evaluation/application/managed-experiment-mutations';
import type { ExperimentServiceDependencies } from '../../../../packages/core/evaluation/interfaces/internal/experiments';
import type { GradingSandbox } from '../../../../packages/core/evaluation/interfaces/internal/grading-sandbox';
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

test('invalid team delivery references fail before dispatch, missing evidence preserves output grading', async () => {
  const context = { projectId: 'project', workspaceId: 'project', principalId: 'member', requestId: 'request' };
  const collaboration = { mode: 'team' as const, assetRef: { kind: 'swarm_skill' as const, name: 'dispatch' } };
  const member = { key: 'preset-team-checks', version: '1.0.0', required: ['trajectory'] as const,
    async evaluate() { return assert.fail('Missing evidence cannot grade a handoff'); } };
  const trajectory = JSON.stringify({ teamChecks: [
    { member: 'worker', skill: 'collect', label: 'load' },
    { member: 'leader', tool: 'delivery', label: 'merge', validIds: { mergeFrom: [1], exclude: [] } },
  ] });
  const service = createExperimentService({
    records: { async findCreate() {} }, evaluators: { get: () => member }, evidence: { readTrajectory: assert.fail },
    datasets: { get: async () => ({ ...dataset, cases: [{ id: 'case-1', input: 'send', trajectory }] }) },
  } as unknown as ExperimentServiceDependencies);
  await assert.rejects(service.create(context, { name: 'Team', plan: { mode: 'device_execute_then_score', dataset,
    evaluators: [{ key: member.key, version: member.version }], executionTarget: 'registered-device',
    deviceSelection: { clientId: 'device-123', platform: 'openjiuwen', agent: 'jiuwen-ee-' + 'a'.repeat(32) },
    collaboration } }, 'reference-validation'), (e: any) =>
    e.definition?.code === 'EXPERIMENT_TEAM_CHECKS_INVALID' && /case-1.*2.*1/.test(e.message));
  const answer = '长'.repeat(18000);
  const saved = { actualOutput: answer, traceUnavailable: true };
  let calls = 0;
  const resultOnly: Evaluator = {
    ...evaluators[0], required: ['output'], async evaluate(_, input) {
      calls++;
      assert.equal(input.output, answer);
      return { caseId: 'case', evaluator: evaluators[0], status: 'scored', score: 100, minimum: 0, maximum: 100 };
    },
  };
  for (const resume of [true, false]) {
    const results = await evaluateExperimentCase(context, 'run', { id: 'case', input: 'send', reference: answer }, [resultOnly, member],
      { key: 'device', version: '6', async executeCase() {
        assert.equal(resume, false);
        return { text: answer, traceUnavailable: true, artifacts: [] };
      } }, undefined, undefined, undefined, undefined, { collaboration }, undefined, resume ? saved : undefined);
    assert.equal(results.find(r => r.evaluator.key === member.key)?.status, 'unscored');
    assert.equal(results.find(r => r.evaluator.key === evaluators[0].key)?.score, 100);
  }
  // The device has delivered a valid answer and indexed the trace. Subsequent reads can still fail.
  const unavailable = (code: string) => new ApplicationError({ code, category: 'unavailable', retryable: true, safeMessage: 'outage' });
  const traceId = selection.traceId;
  const item = { id: 'case', input: 'send', reference: answer };
  const runtime: ExperimentExecutor = { key: 'device', version: '6',
    async executeCase() { return { text: answer, traceId, artifacts: [] }; } };
  const snapshot = { traceId, revision: selection.revision, artifact: { ...dataset, projectId: context.projectId, sizeBytes: 1 } };
  const ioError = (code: string) => Object.assign(new Error('read failed'), { code, syscall: 'read' });
  for (const stage of ['detail', 'freeze', 'artifact', 'file-timeout', 'indexing'] as const) {
    const evidence = createExperimentEvidence({
      async getTraceDetail() {
        if (stage === 'detail') throw unavailable('TRACE_STORAGE_UNAVAILABLE');
        return { revision: snapshot.revision, spans: [{}], indexing: stage === 'indexing' };
      },
      async freeze() {
        if (stage === 'freeze') throw unavailable('TRACE_ARTIFACT_UNAVAILABLE');
        return snapshot;
      },
    } as unknown as Parameters<typeof createExperimentEvidence>[0], {
      async read() {
        if (stage === 'file-timeout') throw ioError('ETIMEDOUT');
        throw unavailable('TRACE_ARTIFACT_UNAVAILABLE');
      },
    } as unknown as Parameters<typeof createExperimentEvidence>[1]);
    for (const resume of [true, false]) {
      const scorers = resume || stage === 'artifact' || stage === 'file-timeout' ? [member, resultOnly] : [resultOnly];
      calls = 0;
      let missing = false;
      const results = await evaluateExperimentCase(context, 'run', item, scorers, runtime, undefined,
        evidence.readTrajectory, undefined, undefined, { collaboration }, async progress => {
          missing ||= !!progress.traceUnavailable;
        }, resume ? { actualOutput: answer, traceId } : undefined);
      assert.equal(calls, 1, stage);
      assert.equal(missing, true, stage);
      assert.equal(results[0].actualOutput, answer);
      assert.equal(results.at(-1)?.score, 100);
      assert.equal(results[0].teamSnapshot, undefined);
      if (scorers.length > 1) {
        assert.equal(results[0].status, 'unscored');
        assert.equal(results[0].reason, 'EXPERIMENT_TEAM_EVIDENCE_UNAVAILABLE');
      }
    }
  }
  const fail = (error: Error) => async () => { throw error; };
  for (const error of [
    new ApplicationError({ code: 'DENIED', category: 'forbidden', retryable: false, safeMessage: 'denied' }),
    new ApplicationError({ code: 'DAMAGED', category: 'unavailable', retryable: false, safeMessage: 'damaged' }),
    new ApplicationError({ code: 'TRACE_REVISION_CHANGED', category: 'conflict', retryable: true, safeMessage: 'changed' }),
    new ApplicationError(unavailable('EXPERIMENT_EVIDENCE_UNAVAILABLE').definition, { cause: new SyntaxError('invalid bundle') }),
    new ApplicationError(unavailable('EXPERIMENT_EVIDENCE_UNAVAILABLE').definition, { cause: ioError('EACCES') }),
    new Error('unexpected'),
  ]) {
    await assert.rejects(evaluateExperimentCase(context, 'run', item, [resultOnly], runtime, undefined,
      fail(error), undefined, undefined, { collaboration }), e => e === error);
  }
  const failure = unavailable('TRACE_ANALYTICAL_UNAVAILABLE');
  const abort = new AbortController();
  await assert.rejects(evaluateExperimentCase({ ...context, signal: abort.signal }, 'run', item, [resultOnly], runtime,
    undefined, async () => { abort.abort(); throw failure; }, undefined, undefined, { collaboration }), { name: 'AbortError' });
  for (const execution of [undefined, { collaboration, teamReplay: {} as NonNullable<FrozenExperimentPlan['teamReplay']> }]) {
    await assert.rejects(evaluateExperimentCase(context, 'run', item, [resultOnly, member], runtime,
      undefined, fail(failure), undefined, undefined, execution), e => e === failure);
  }
  let attempts = 0;
  const recovered = await evaluateExperimentCase(context, 'run', item, [resultOnly], runtime, undefined,
    async () => {
      if (++attempts === 1) throw failure;
      return { snapshot, trajectory: snapshot, reader: { async read() { return { items: [] }; } } };
    }, undefined, undefined, { collaboration });
  assert.equal(attempts, 2);
  assert.equal(recovered[0].teamSnapshot, snapshot);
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
    const thirdSaved = Promise.withResolvers<void>();
    const events = new Map<string, string[]>();
    const started: string[] = [];
    const runtime: ExperimentExecutor = { key: 'fixture', version: '1', async executeCase(_context, input) {
      started.push(input.caseId);
      timeouts.push(input.timeoutMs);
      assert.equal(input.parallelCases, settings.concurrency === 2 ? true : undefined);
      peak = Math.max(peak, ++active);
      if (input.caseId === '1' && settings.concurrency === 2) await thirdSaved.promise;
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
        return true;
      },
      async checkpointCase(_context: unknown, _id: string, _lease: string, caseId: string) { checkpoints.push(caseId); if (caseId === '3') thirdSaved.resolve(); return true; },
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
    assert.deepEqual(checkpoints, settings.concurrency === 2 ? ['2', '3', '1'] : ['1', '2', '3']);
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
        { ...device, id: 'mine', status: 'online', commands: [{ type: 'evaluation.execute', version: '5' }],
          platforms: [{ id: 'opencode', models: ['local/main', 'local/main', 'invalid'] }] },
        { ...device, id: 'old', status: 'online', commands: [{ type: 'evaluation.execute', version: '4' }],
          platforms: [{ id: 'opencode' }] },
        { ...device, id: 'offline', status: 'offline', platforms: [{ id: 'opencode' }] },
        ...['new','legacy'].map(id => ({ ...device, id, status: 'online' as const,
          commands: [{ type: 'evaluation.execute', version: '5', inventory: id === 'new'
            ? { xiaooSkillSnapshot: true, jiuwenSkillSnapshot: true, parallelSkillCases: true } : { skillSnapshot: true } }],
          platforms: [{ id: 'xiaoo', evaluationAgents: [{ id: 'xiaoo', label: 'defaultagent', models: [] }] },
            { id: 'openjiuwen', evaluationAgents: [{ id: 'jiuwenswarm', label: 'jiuwenswarm', models: [] }] }] })),
        { ...device, id: 'unsupported', status: 'online', platforms: [{ id: 'openjiuwen' }] },
      ];
    },
  }, { clientId: 'configured', canUse: () => false });
  const { agents } = await inventory(context);
  assert.deepEqual(agents.map(agent => agent.name).sort(), ['jiuwenswarm', 'opencode', 'xiaoo']);
  assert.equal(agents.find(agent => agent.name === 'xiaoo')?.label, 'xiaoo');
  for (const agent of agents.filter(agent => agent.name !== 'opencode')) {
    assert.deepEqual(agent.targets.filter(target => target.supportsSkillSnapshot).map(target => target.clientId), ['new']);
    assert.deepEqual(agent.targets.filter(target => target.supportsParallelSkillCases).map(target => target.clientId), ['new']);
  }
  assert.deepEqual(agents.find(agent => agent.name === 'opencode')?.targets, [{ targetKey: 'registered-device', clientId: 'mine', hostname: 'local-runner',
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
        { id: 'offline-old', hostname: 'offline-old', name: 'old', status: 'offline', lastSeenAt: '2026-12-01T00:00:00Z',
          platforms: [{ id: 'openjiuwen', evaluationAgents: [known(offline, 'Old offline name')] }] },
        { id: 'offline-recent', hostname: 'offline-recent', name: 'recent', status: 'offline', lastSeenAt: '2026-12-08T00:00:00Z',
          platforms: [{ id: 'openjiuwen', evaluationAgents: [known(active, 'Stale online name'), known(offline, 'History name')] }] },
        { id: 'online-one', hostname: 'online-one', commands: [{ type: 'evaluation.execute', version: '5' }, { type: 'evaluation.execute', version: '6' }], name: 'current', status: 'online', lastSeenAt: '2026-12-03T00:00:00Z',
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

test('team catalog entries expire independently and cached choices cannot be submitted', async () => {
  const agent = 'jiuwen-ee-' + '5'.repeat(32);
  const teamAssets = [{ kind: 'swarm_skill' as const, name: 'dispatch' }, { kind: 'agent_group' as const, name: 'quality' }];
  const teamSync = { swarm_skill: { state: 'ready' as const, observedAt: Date.now() },
    agent_group: { state: 'cached' as const, observedAt: Date.now() - 1000 } };
  const teamQuota = { used: 2, limit: 5, observedAt: Date.now() };
  const context = { projectId: 'p', workspaceId: 'p', principalId: 'owner', requestId: 'r' };
  const inventory = createExperimentDeviceTargets({
    async listRegistered() {
      return [{ id: 'client', hostname: 'device', name: 'client', status: 'online', lastSeenAt: new Date().toISOString(),
        commands: ['5', '6'].map(version => ({ type: 'evaluation.execute', version })),
        platforms: [{ id: 'openjiuwen', evaluationAgents: [{ id: agent, label: 'bot', models: [], teamAssets, teamQuota, teamSync }] }] }];
    },
  });
  const { agents } = await inventory(context);
  const target = agents[0].targets[0];
  assert.deepEqual(target.teamAssets, teamAssets);
  assert.deepEqual(target.teamSync, teamSync);
  assert.deepEqual(target.teamQuota, teamQuota);
  const check = (index: number, count = 1) => validateExperimentTarget({
    mode: 'device_execute_then_score', executionTarget: 'registered-device', deviceSelection: { clientId: 'client', platform: 'openjiuwen', agent },
    collaboration: { mode: 'team', assetRef: teamAssets[index] },
  } as Parameters<typeof validateExperimentTarget>[0], agents, count);
  assert.equal(check(0).target, target);
  assert.throws(() => check(0, 4), (e: any) => e.definition.code === 'EXPERIMENT_TEAM_CAPACITY');
  assert.throws(() => check(1), (e: any) => e.definition.code === 'EXPERIMENT_TEAM_CATALOG_PENDING');
  teamSync.agent_group.observedAt -= 300_000;
  const updated = (await inventory(context)).agents[0].targets[0];
  assert.deepEqual(updated.teamAssets, [teamAssets[0]]);
  assert.equal(updated.teamSync?.agent_group.state, 'failed');
  assert.equal(updated.teamSync?.swarm_skill.state, 'ready');
});

test('checks the pinned enterprise Agent when adding a Trace to an existing experiment', async () => {
  const context = { projectId: 'project', workspaceId: 'project', principalId: 'member', requestId: 'request' };
  const agentId = 'jiuwen-ee-' + 'a'.repeat(32);
  const personal = 'f'.repeat(32);
  const sourceAgent = { agentName: agentId, agentHarness: 'openjiuwen', traceAgentName: 'Orders' };
  let indexed: { agentName: string; traceRevision: string } | undefined;
  const unexpected = async () => { throw new Error('Unexpected dependency for a trace-only append'); };
  const append = createManagedExperimentMutations({
    datasets: { get: unexpected },
    async readTraceSources(_context, ids) {
      return indexed ? ids.map(traceId => ({ traceId, framework: 'jiuwen', ...indexed! })) : [];
    },
    records: {
      remove: unexpected, removeCase: unexpected, listPending: unexpected,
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
    evaluators: { list: () => [], get() { return { ...evaluators[0], required: ['output'],
      async evaluate(_context, input) { return { caseId: input.caseId, evaluator: evaluators[0], status: 'scored',
        score: input.output === input.reference ? 100 : 0, minimum: 0, maximum: 100 }; } }; } },
    evidence: { async readOutputs() {
      return { outputs: new Map([[selection.spanId, '42']]), input: 'What is 19 + 23?',
        artifact: { projectId: 'project', id: 'artifact', revision: '1', digest: 'sha256:' + 'd'.repeat(64), sizeBytes: 20 } };
    } },
    observation: { listIndexedTraceDetails: unexpected, async getTraceDetail(_context, id) {
      const trace = { id, timestamp: '1970-01-01T00:00:01Z', spanCount: 1, status: 'success' as const, revision: selection.revision };
      return { ...trace, trace, interactions: { items: [] }, traceId: id, name: 'agent', startedAt: trace.timestamp, rootSpanId: selection.spanId,
        spans: [{ traceId: id, spanId: selection.spanId, name: 'agent', startTimeUnixNano: '1000000000', endTimeUnixNano: '2000000000',
          attributes: { 'agent_insight.framework': 'jiuwen', 'gen_ai.operation.name': 'invoke_agent',
            'agent.name': id === personal || indexed ? 'jiuwenswarm' : agentId, output: '42' } }] };
    } },
    projection: executionProjection,
  } satisfies ManagedExperimentMutationDependencies);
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
  for (const plan of [{ ...base.plan, watch }, { ...base.plan, watch: { allAgents: true } }, { ...base.plan, comparison, dataset }]) {
    assert.deepEqual(parseExperimentDraft({ ...base, plan }), { ...base, plan });
  }
  for (const plan of [base.plan, { ...base.plan, watch, dataset }, { ...base.plan, watch, comparison },
    { ...base.plan, comparison: { ...comparison, modelB: 'model-a' } },
    { ...base.plan, comparison, evidence: [selection] }]) {
    assert.throws(() => parseExperimentDraft({ ...base, plan }), /请检查实验/);
  }
});

test('watch scope is explicit and independent of the selected historical executions and their references', () => {
  const evidence = [selection, { ...selection, caseId: 'child', executionSpanId: 'e'.repeat(16), spanId: 'f'.repeat(16),
    referenceOutput: 'Shipped', inputSource: { dataset, caseId: 'order' } }];
  const plan = { mode: 'score_only', evidence, evaluators: [{ key: 'preset-agent-task-completion', version: '1.0.0' }] };
  const draft = (watch: unknown) => ({ name: 'Pinned history', plan: { ...plan, watch } });
  for (const watch of [{ allAgents: true }, { agentName: 'build', agentHarness: 'opencode' }]) {
    assert.deepEqual(parseExperimentDraft(draft(watch)), draft(watch));
  }
  for (const watch of [{}, { agentName: ' ' }, { allAgents: false }, { allAgents: 'true' },
    { allAgents: true, agentName: 'build' }, { allAgents: true, agentHarness: 'opencode' },
    { allAgents: true, traceAgentName: 'review' }, { allAgents: true, host: 'only-this-machine' }]) {
    assert.throws(() => parseExperimentDraft(draft(watch)), /请检查实验/);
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
  const result = await evaluateExperimentCase(ctx, 'run', { id: 'case', input: 'Q', output: 'A', reference: '' }, [{
    ...ref, required: ['output'], async evaluate(scope, input) {
      input.scoringComplete!();
      await new Promise(resolve => setTimeout(resolve, 30));
      scope.signal?.throwIfAborted();
      return { caseId: input.caseId, evaluator: ref, status: 'scored', score: 80, minimum: 0, maximum: 100 };
    },
  }], undefined, undefined, undefined, undefined, { evaluatorSettings: [{ ...ref, timeoutSeconds: 0.01 }] });
  assert.equal(result[0].score, 80);
});

async function ordinaryDraft(t: TestContext, plan: FrozenExperimentPlan, scorers: Evaluator[], sandbox?: GradingSandbox,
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
    evaluators: { sandbox, list: () => scorers, get: (ref: { key: string; version: string }) =>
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
  return {
    runner, context, file, schema, id, records, experiments, retries, registry: common.evaluators,
    cancel: () => experiments.cancel(context, id),
    feedback: createExperimentFeedbackPostgresql(runner),
    reviews: createTraceSkillReviews({ records: createWorkbenchRecords(runner).traceReviews, experiments, readPlan: async () => plan }),
    run: (signal?: AbortSignal) => experiments.workOnce({ ...context, signal }), report: () => experiments.report(context, id),
    summary: async () => (await experiments.list(context, [id]))[0].listSummary!,
    cases: (caseId?: string) => reader.readCases(context, id, caseId),
    retryCase: (caseId: string) => retries.retry(context, id, { kind: 'case', id: caseId }, randomUUID()),
    retryScore: (caseId: string, evaluator: { key: string; version: string }) =>
      retries.retry(context, id, { kind: 'result', id: managedExperimentResultId(id, { caseId, evaluator }) }, randomUUID()),
    workRetry: () => retries.workOnce(context),
  };
}

async function ordinaryRun(t: TestContext, plan: FrozenExperimentPlan, scorers: Evaluator[],
  runtimes: ExperimentExecutor[] = [], readTrajectory?: ExperimentTrajectoryReader, leaseMs = 60_000) {
  const draft = await ordinaryDraft(t, plan, scorers, undefined, runtimes, readTrajectory, leaseMs);
  await draft.records.start(draft.context, draft.id, { runId: randomUUID(), key: 'start' });
  return draft;
}

const launchPlan: FrozenExperimentPlan = { mode: 'score_only', dataset, evaluators, evidence: [selection],
  cases: [{ id: selection.caseId, input: 'Q', output: 'A', reference: 'A' }] };

test('ordinary case and result retries replay SQLite receipts before grading preflight', async t => {
  const run = await ordinaryRun(t, launchPlan, [{ ...evaluators[0], required: ['output'], async evaluate(_ctx, input) {
    return { caseId: input.caseId, evaluator: evaluators[0], status: 'unscored', reason: 'unavailable' };
  } }]);
  await run.run();
  const { retries, context, id, registry } = run;
  const targets = [{ kind: 'case', id: selection.caseId },
    { kind: 'result', id: managedExperimentResultId(id, { caseId: selection.caseId, evaluator: evaluators[0] }) }] as const;
  for (const target of targets) {
    const retry = () => retries.retry(context, id, target, target.kind);
    let unavailable = true;
    registry.sandbox = {
      async prepare() {
        if (unavailable) throw new Error('grading unavailable');
        return 'ready';
      },
      async grade() { throw new Error('unexpected grading'); },
    };
    await assert.rejects(retry(), /grading unavailable/);
    assert.equal(await run.workRetry(), false);
    unavailable = false;
    const [first, concurrent] = await Promise.all([retry(), retry()]);
    assert.deepEqual(concurrent, first);
    unavailable = true;
    assert.deepEqual(await retry(), first);
    await assert.rejects(retries.retry(context, id, { ...target, id: 'other' }, target.kind),
      (error: unknown) => error instanceof ApplicationError && error.definition.code === 'EXPERIMENT_OPERATION_CONFLICT');
    await assert.rejects(retries.retry({ ...context, principalId: 'other' }, id, target, target.kind),
      (error: unknown) => error instanceof ApplicationError && error.definition.code === 'EXPERIMENT_NOT_FOUND');
    registry.sandbox = undefined;
    assert.equal(await run.workRetry(), true);
    assert.equal(await run.workRetry(), false);
  }
});

test('ordinary start and copy replay committed SQLite receipts during a grading outage', async t => {
  let available = true;
  let checks = 0;
  const { records, experiments, context, id } = await ordinaryDraft(t, launchPlan, [], {
    async prepare() {
      checks++;
      if (!available) throw new Error('grading unavailable');
      return 'ready';
    },
    async grade() { throw new Error('no worker expected'); },
  });
  const other = randomUUID();
  await records.create(context, { id: other, key: 'other', name: 'other', createdAt: new Date().toISOString(),
    plan: launchPlan, requestDigest: 'other' });
  const start = () => experiments.start(context, id, 'start');
  const copy = () => experiments.copyAndStart(context, id, 'copy');
  const original = await start();
  const copied = await copy();
  assert.equal(checks, 2);
  available = false;
  assert.deepEqual(await start(), original);
  assert.deepEqual(await copy(), copied);
  assert.deepEqual(await experiments.start(context, id, 'alias'), original);
  const conflict = (error: unknown) => error instanceof ApplicationError && error.definition.code === 'EXPERIMENT_OPERATION_CONFLICT';
  await assert.rejects(experiments.start(context, other, 'start'), conflict);
  await assert.rejects(experiments.start(context, other, 'alias'), conflict);
  await assert.rejects(experiments.copyAndStart(context, other, 'copy'), conflict);
  const stranger = { ...context, principalId: 'stranger' };
  const missing = (error: unknown) => error instanceof ApplicationError && error.definition.code === 'EXPERIMENT_NOT_FOUND';
  await assert.rejects(experiments.start(stranger, id, 'start'), missing);
  await assert.rejects(experiments.copyAndStart(stranger, id, 'copy'), missing);
  assert.equal(checks, 2);

  const nextStart = () => experiments.start(context, other, 'new-start');
  const nextCopy = () => experiments.copyAndStart(context, other, 'new-copy');
  await assert.rejects(nextStart(), /grading unavailable/);
  await assert.rejects(nextCopy(), /grading unavailable/);
  assert.equal(checks, 4);
  assert.equal((await records.report(context, other))?.experiment.state, 'draft');
  assert.deepEqual(await records.inspectStart(context, other, 'new-start'), { kind: 'queue' });
  assert.equal(await records.findCreate(context, 'new-copy'), undefined);
  assert.equal((await records.list(context)).length, 3);
  available = true;
  assert.deepEqual(await start(), original);
  assert.deepEqual(await copy(), copied);
  assert.equal(checks, 4);
  assert.deepEqual(await nextStart(), await nextStart());
  assert.deepEqual(await nextCopy(), await nextCopy());
  assert.equal(checks, 6);
});

test('ordinary concurrent dispatch releases SQLite while grading prepares and deduplicates writes',
  { timeout: 8000 }, async t => {
    const preparing = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let waiting = 0;
    const { records, experiments, context, id } = await ordinaryDraft(t, launchPlan, [], {
      async prepare() {
        if (++waiting === 4) preparing.resolve();
        await release.promise;
        return 'ready';
      },
      async grade() { throw new Error('no worker expected'); },
    });
    const start = () => experiments.start(context, id, 'start');
    const copy = () => experiments.copyAndStart(context, id, 'copy');
    const pending = Promise.all([start(), start(), copy(), copy()]);
    try {
      await preparing.promise;
      assert.equal((await records.rename(context, id, 'renamed'))?.name, 'renamed');
    } finally {
      release.resolve();
    }
    const [first, replay, copied, copiedReplay] = await pending;
    assert.deepEqual(first, replay);
    assert.deepEqual(copied, copiedReplay);
    assert.equal((await records.list(context)).length, 2);
  });

test('one answer slot keeps running through pending upload, Trace and grading, joining all scores before finish',
  { timeout: 8000 }, async t => {
    const release = Promise.withResolvers<void>();
    const grading = Promise.withResolvers<void>();
    const last = Promise.withResolvers<void>();
    const answers: string[] = [];
    const scores: string[] = [];
    const ref = { key: 'test-output', version: '1.0.0' };
    const runtime: ExperimentExecutor = { key: 'device', version: '1', async executeCase(_scope, input) {
      answers.push(input.caseId);
      if (input.caseId === 'upload') {
        input.onAnswered!();
        await release.promise;
      }
      if (input.caseId === 'trace') {
        await input.waitingForTrace!();
        await release.promise;
      }
      return { text: 'answer-' + input.caseId, artifacts: [] };
    } };
    const scorer: Evaluator = { ...ref, required: ['output'], async evaluate(_scope, input) {
      scores.push(input.caseId);
      assert.equal(input.output, 'answer-' + input.caseId);
      if (input.caseId === 'slow') {
        grading.resolve();
        await release.promise;
      }
      if (input.caseId === 'last') last.resolve();
      return { caseId: input.caseId, evaluator: ref, status: 'scored', score: 90, minimum: 0, maximum: 100 };
    } };
    const ids = ['upload', 'trace', 'slow', 'last'];
    const run = await ordinaryRun(t, { mode: 'execute_then_score', dataset, executionTarget: runtime.key, runtimeVersion: runtime.version,
      evaluators: [ref], concurrency: 1, cases: ids.map(id => ({ id, input: id, reference: '' })) }, [scorer], [runtime]);
    const work = run.run();
    try {
      await Promise.all([last.promise, grading.promise]);
      assert.deepEqual(answers, ids);
      assert.deepEqual([...scores].sort(), ['last', 'slow']);
      const report = await run.report();
      assert.equal(report.job?.state, 'running');
      assert.equal(report.job?.caseProgress?.trace.phase, 'trace');
      assert.ok(!report.results.some(row => row.caseId !== 'last'));
    } finally {
      release.resolve();
      await work;
    }
    assert.deepEqual(scores.sort(), [...ids].sort());
    const final = await run.report();
    assert.equal(final.job?.completedCases, ids.length);
    assert.deepEqual(final.results.map(row => row.caseId), ids);
  });

test('cancellation during upload fences both late scoring and the next dispatch before the next lease renewal',
  { timeout: 5000 }, async t => {
    const saved = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const calls: string[] = [];
    const ref = { key: 'test-output', version: '1.0.0' };
    const runtime: ExperimentExecutor = { key: 'device', version: '1', async executeCase(_scope, input) {
      calls.push(input.caseId);
      saved.resolve();
      await release.promise;
      input.onAnswered!();
      return { text: 'late', artifacts: [] };
    } };
    const run = await ordinaryRun(t, { mode: 'execute_then_score', dataset, executionTarget: runtime.key, runtimeVersion: runtime.version,
      evaluators: [ref], cases: ['first', 'second'].map(id => ({ id, input: id, reference: '' })) },
      [{ ...ref, required: ['output'], async evaluate() { calls.push('score'); throw new Error('unexpected score'); } }], [runtime]);
    const work = run.run();
    await saved.promise;
    try { await run.cancel(); }
    finally { release.resolve(); await work; }
    const report = await run.report();
    assert.equal(report.job?.state, 'cancelled');
    assert.deepEqual(report.results, []);
    assert.deepEqual(calls, ['first']);
  });


test('historical trace findings require saved evidence and are scoped to the selected Skill version', async t => {
  const evaluator = { key: 'exact', version: '1' };
  const plan: FrozenExperimentPlan = { mode: 'score_only', evidence: [selection], evaluators: [evaluator],
    cases: [{ id: selection.caseId, input: 'order', reference: 'expected', output: 'wrong', traceId: selection.traceId }] };
  const run = await ordinaryRun(t, plan, [{ ...evaluator, required: [], async evaluate(_context, input) {
    return { caseId: input.caseId, evaluator, status: 'scored', score: 0, minimum: 0, maximum: 100 };
  } }]);
  const { context, id, reviews } = run;
  const asset = { name: 'order-skill', version: 2 };
  await assert.rejects(reviews.diagnosisSource(context, id, asset));
  await run.run();
  assert.equal((await run.summary()).belowMaxCaseCount, 1);
  const { experiment, results } = await run.report();
  const key = traceSkillKey(asset);
  const digest = createHash('sha256').update(JSON.stringify([id, key, plan, results])).digest('hex');
  await assert.rejects(reviews.source(context, id, asset));
  await assert.rejects(reviews.replay(context, id, asset, digest));
  const diagnosis = await reviews.diagnosisSource(context, id, asset);
  assert.equal(diagnosis.failedCases.get(selection.caseId), selection.traceId);
  assert.notEqual(diagnosis.digest, digest);
  assert.equal((await reviews.replay(context, id, asset, diagnosis.digest)).cases[0].expectedOutput, 'expected');
  await assert.rejects(reviews.replay(context, id, { ...asset, version: 3 }, diagnosis.digest));
  await assert.rejects(reviews.diagnosisSource({ ...context, principalId: 'other' }, id, asset));
  const preview = { id: 'legacy', title: 'Status', change: 'Check the state', category: 'business' as const,
    caseIds: [selection.caseId], traceIds: [selection.traceId] };
  const findings = [preview];
  const records = createWorkbenchRecords(run.runner).traceReviews!;
  const review = { failed: 1, findings, evaluators: [evaluator.key],
    failedCases: [{ caseId: selection.caseId, input: 'order', resultIds: ['legacy-id'] }] };
  await records.save(context, key, { digest, experiment: { id, name: experiment.name, createdAt: experiment.createdAt,
    status: 'completed', preset: 'use-case', traceSource: 'existing', caseCount: 1, review } });
  const source = await reviews.source(context, id, asset);
  assert.equal(source.traceSource, 'existing');
  assert.deepEqual(source.findings, findings);
  const [latest] = await records.list(context, key);
  assert.equal('failedCases' in latest.experiment.review!, false);
  assert.equal(latest.experiment.review!.failed, 1);
  assert.deepEqual(latest.experiment.review!.findings, findings);
  const { traceIds, ...legacy } = preview;
  await records.save(context, key, { ...latest, experiment: { ...latest.experiment,
    review: { ...latest.experiment.review!, findings: [legacy] } } });
  assert.deepEqual((await records.list(context, key))[0].experiment.review!.findings, [{ ...legacy, traceIds }]);
  assert.deepEqual((await reviews.source(context, id, asset)).findings, findings);
  assert.equal((await reviews.replay(context, id, asset, digest)).cases[0].expectedOutput, 'expected');
  await assert.rejects(reviews.replay(context, id, asset, 'stale'));
  await assert.rejects(reviews.replay(context, id, { ...asset, version: 3 }, digest));
  await assert.rejects(reviews.replay({ ...context, principalId: 'other' }, id, asset, digest));
  await assert.rejects(reviews.replay({ ...context, workspaceId: 'other' }, id, asset, digest));
  await assert.rejects(reviews.replay({ ...context, projectId: 'other' }, id, asset, digest));
  await assert.rejects(reviews.source(context, id, { ...asset, version: 3 }));
  await assert.rejects(reviews.source(context, id, { ...asset, name: 'other-skill' }));
  await assert.rejects(reviews.source({ ...context, principalId: 'other' }, id, asset));
  const result = managedExperimentResultId(id, { caseId: selection.caseId, evaluator });
  await run.feedback.setScore(context, id, result, { humanScore: 100, humanReason: 'correct', humanBy: 'owner', humanAt: new Date().toISOString() });
  await assert.rejects(reviews.source(context, id, asset));
  await assert.rejects(reviews.replay(context, id, asset, digest));
  assert.equal((await run.summary()).belowMaxCaseCount, 0);
  await run.feedback.setScore(context, id, result, null);
  await assert.rejects(reviews.source(context, id, asset));
  await records.save(context, key, latest);
  assert.deepEqual((await reviews.source(context, id, asset)).findings, findings);
});

test('historical trace replay retains every execution and pinned evaluator, and rejects incomplete or changed baselines', async () => {
  const context = { projectId: 'project', workspaceId: 'workspace', principalId: 'member', requestId: 'test' };
  const id = randomUUID();
  const asset = { name: 'order-skill', version: 1 };
  const custom = { key: 'custom-order', version: '2' };
  const refs = [evaluators[0], custom];
  const input = 'Original request '.repeat(90);
  const reference = 'Expected answer '.repeat(90);
  const child = { ...selection, caseId: 'child', executionSpanId: 'e'.repeat(16), referenceOutput: reference };
  const caseContext = { availableTools: [{ name: 'lookup' }] };
  const first = { id: selection.caseId, traceId: selection.traceId, input: 'dataset question', recordedInput: input,
    datasetInput: 'dataset question', reference: '', output: 'wrong', caseContext,
    skillTrigger: { expected: true, skillName: asset.name, frozenDecision: { triggered: false }, decision: { triggered: false } } };
  const second = { id: child.caseId, traceId: child.traceId, input: 'child request', reference, output: { status: 'shipped' } };
  const original = { mode: 'score_only' as const, evidence: [selection, child], evaluators: refs, cases: [first, second],
    customEvaluatorSnapshots: [{ id: custom.key, name: 'Order', version: custom.version, systemPrompt: 'Check shipment' }],
    evaluatorSettings: [{ ...refs[0], matching: { caseSensitive: false } }], evaluatorDefaults: { timeoutSeconds: 45, maxRetries: 1 } };
  const scores = original.cases.flatMap(row => refs.map(evaluator => ({
    caseId: row.id, traceId: row.traceId, evaluator, status: 'scored' as const, score: 100, minimum: 0, maximum: 100,
    ...(row === first && evaluator === custom && { humanScore: 0 }),
  })));
  let plan: Extract<FrozenExperimentPlan, { mode: 'score_only' }> = original;
  let reported: typeof plan | undefined;
  let results: ExperimentReport['results'] = scores;
  let saved: TraceSkillReview | undefined;
  const reviews = createTraceSkillReviews({
    records: { async list() { return saved ? [saved] : []; }, async save(_context, _key, review) { saved = review; } },
    experiments: { async report() {
      return { experiment: { id, name: 'Shipping', state: 'completed', createdAt: '2026-01-01', plan: reported ?? plan }, results };
    } },
    readPlan: async () => plan,
  });
  const findings = [{ id: 'legacy', title: 'Order state', change: 'Check shipment', caseIds: [first.id], category: 'business' as const }];
  function save() {
    const digest = createHash('sha256').update(JSON.stringify([id, traceSkillKey(asset), plan, results])).digest('hex');
    saved = { digest, experiment: { id, name: 'Shipping', createdAt: '2026-01-01', status: 'completed',
      preset: 'use-case', traceSource: 'existing', caseCount: plan.cases.length,
      review: { failed: 1, evaluators: refs.map(ref => ref.key), findings } } };
    return digest;
  }
  const digest = save();
  const baseline = await reviews.replay(context, id, asset, digest);
  assert.equal(baseline.name, 'Shipping');
  assert.deepEqual(baseline.evaluators, refs);
  assert.deepEqual(baseline.customEvaluatorSnapshots, original.customEvaluatorSnapshots);
  assert.deepEqual(baseline.evaluatorSettings, original.evaluatorSettings);
  assert.deepEqual(baseline.evaluatorDefaults, original.evaluatorDefaults);
  assert.deepEqual(baseline.cases.map(row => [row.id, row.templateId, row.state, row.selection, row.input, row.expectedOutput, row.output]),
    [[first.id, first.id, 'completed', selection, input, '', first.output],
      [child.caseId, child.caseId, 'completed', child, second.input, reference, second.output]]);
  assert.deepEqual(baseline.cases.map(row => row.results.map(result => result.score)), [[100, 0], [100, 100]]);
  assert.deepEqual(baseline.cases[0].evaluationInputs?.caseContext, caseContext);
  assert.equal(baseline.cases[0].evaluationInputs?.datasetInput, first.datasetInput);
  assert.equal(baseline.cases[0].evaluationInputs?.skillTrigger?.expected, true);
  assert.equal(baseline.cases[0].evaluationInputs?.skillTrigger?.decision, undefined);
  assert.equal(baseline.cases[0].evaluationInputs?.skillTrigger?.frozenDecision, undefined);
  plan = { ...original, cases: [{ ...first, recordedInput: input + 'changed' }, second] };
  await assert.rejects(reviews.replay(context, id, asset, digest));
  plan = { ...original, cases: [first, { ...second, output: 'changed' }] };
  await assert.rejects(reviews.replay(context, id, asset, digest));
  plan = original;
  const excerpt = [{ id: first.id, input: input.slice(0, 1000), expected: '', actual: JSON.stringify(first.output),
    scores: refs.map(({ key }, i) => ({ key, score: i ? 0 : 100, maximum: 100 })) }];
  const legacy = createHash('sha256').update(JSON.stringify([id, traceSkillKey(asset), plan.evidence, refs, excerpt])).digest('hex');
  saved = { ...saved!, digest: legacy };
  assert.equal((await reviews.source(context, id, asset)).digest, legacy);
  assert.equal((await reviews.replay(context, id, asset, legacy)).cases.length, 2);
  results = scores.map(row => row.caseId === second.id && row.evaluator === custom
    ? { ...row, score: 0, humanScore: 100, evidence: { verdict: 'fail' } } : row);
  assert.equal((await reviews.source(context, id, asset)).digest, legacy);
  results = results.map(row => row.caseId === first.id ? { ...row, humanScore: 100 } : row);
  const veto = await reviews.diagnosisSource(context, id, asset);
  assert.deepEqual([...veto.failedCases.keys()], [second.id]);
  const adjusted = (await reviews.replay(context, id, asset, veto.digest)).cases[1].results[1];
  assert.equal(adjusted.score, 100);
  assert.equal(adjusted.evidence?.verdict, 'fail');
  results = scores;

  async function rejectReplay() {
    const current = save();
    await assert.rejects(reviews.diagnosisSource(context, id, asset));
    await assert.rejects(reviews.replay(context, id, asset, current), error =>
      (error as ApplicationError).definition.code === 'SKILL_TRACE_REPLAY_UNAVAILABLE');
  }
  reported = { ...original, evaluatorSettings: [] };
  await rejectReplay();
  reported = undefined;
  for (const cases of [[first, { ...second, input: ' ' }], [first, { ...second, conversation: ['A', 'B'] }],
    [first, { ...second, traceId: 'f'.repeat(32) }], [first, first]]) {
    plan = { ...original, cases };
    await rejectReplay();
  }
  plan = { ...original, evidence: [selection, { ...selection, caseId: child.caseId }] };
  await rejectReplay();
  plan = original;
  const partial = scores.slice(0, -1);
  for (results of [partial, [...partial, scores[0]], [...partial, { ...scores[3], evaluator: { ...custom, version: '3' } }],
    [...partial, { caseId: second.id, evaluator: custom, status: 'unscored' as const, reason: 'No evidence' }]]) {
    await rejectReplay();
  }
});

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
    async acceptSpans(scope, spans, _namespace, metadata) {
      assert.equal(scope.principalId, context.principalId);
      assert.equal(metadata?.captureUsername, 'experiment-user');
      traces.push(spans);
      return { receiptId: 'trace-receipt', state: 'accepted', sha256: 'test' };
    },
  }, { capture() { throw new Error('unexpected Trace persistence error'); } }, 'test', async owner => {
    assert.equal(owner.principalId, context.principalId);
    return 'experiment-user';
  });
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
  const [evaluatorRoot] = traces[0];
  assert.equal(result.evaluationTraceId, evaluatorRoot.traceId);
  assert.equal(evaluatorRoot.attributes.output, 'Reviewed');
  assert.equal(evaluatorRoot.attributes['agent.name'], 'experiment-judge');
  assert.equal(evaluatorRoot.attributes['evaluation.evaluator.id'], definition.id);
  assert.equal(evaluatorRoot.attributes['evaluation.evaluator.name'], definition.name);
  assert.equal(evaluatorRoot.attributes['evaluation.evaluator.version'], definition.version);
  assert.equal(traces[0].length, 1, 'A stub judge without runtime events must not invent a model call');
  assert.deepEqual(result.evidence, { evaluatorName: 'Review', evaluatorCategory: 'res', md: 'overall', summary: 'Reviewed', reason: 'Reviewed',
    verdict: 'warn', points: [{ label: 'Free point', score: 100, maximum: 100, evidence: { json: { matches: true } } }], attempts: 2 });
  const [mismatch] = await evaluateExperimentCase(context, 'run', { ...row, datasetInput: 'another task' }, [scorer]);
  assert.equal(mismatch.status, 'unscored');
  assert.equal(mismatch.reason, 'EXPERIMENT_CUSTOM_DATASET_INPUT_MISMATCH');
  const artifact = { ...dataset, projectId: context.projectId, sizeBytes: 10 };
  const [recorded] = await evaluateExperimentCase(context, 'existing-trace',
    { ...row, artifact, input: row.datasetInput, recordedInput: 'a different recorded question' }, [scorer]);
  assert.equal(recorded.status, 'unscored');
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
  const [skillRoot] = traces[1];
  assert.equal(skillResult.evaluationTraceId, skillRoot.traceId);
  assert.equal(skillRoot.attributes['agent.name'], withSkill.name);
  assert.equal(traces[1].length, 1, 'Binding a Skill alone does not prove that a model or tool ran');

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

test('the registered device name labels hosts without a reported hostname and keeps the execution identifier unchanged', async () => {
  const inventory = createExperimentDeviceTargets({
    async listRegistered() {
      return [{ id: 'device-id', commands: [{ type: 'evaluation.execute', version: '5' }], hostname: null, name: 'Order workstation', status: 'online',
        lastSeenAt: '2026-12-10T10:00:00Z', platforms: [{ id: 'opencode', models: ['local/test'] }] }];
    },
  });
  const { agents } = await inventory({ projectId: 'project', workspaceId: 'project', principalId: 'owner', requestId: 'test' });
  assert.equal(agents[0].targets[0].host, 'Order workstation');
  assert.equal(agents[0].targets[0].clientId, 'device-id');
});

async function lateTraceRun(t: TestContext, ids = ['sample'], onRegrade?: () => Promise<void>) {
  const calls = { answers: 0, grades: 0 };
  const runtime: ExperimentExecutor = { key: 'registered-device', version: '1', async executeCase() {
    const revision = String(++calls.answers).repeat(64);
    return { text: 'answer', artifacts: [], traceUnavailable: true, sourceTrial: {
      projectId: 'default', id: revision, revision, digest: 'sha256:' + revision, sizeBytes: 32,
    } };
  } };
  const refs = ['one', 'two'].map(key => ({ key, version: '1' }));
  const scorers: Evaluator[] = refs.map(ref => ({ ...ref, required: ['output'], async evaluate(_scope, input) {
    if (++calls.grades > ids.length * refs.length) await onRegrade?.();
    return { caseId: input.caseId, evaluator: ref, status: 'scored', score: 72, minimum: 0, maximum: 100 };
  } }));
  const run = await ordinaryRun(t, { mode: 'device_execute_then_score', dataset, executionTarget: runtime.key,
    runtimeVersion: runtime.version, deviceSelection: { clientId: 'runner', platform: 'openjiuwen', agent: 'jiuwenswarm' },
    evaluators: refs, cases: ids.map(id => ({ id, input: 'test', reference: 'answer' })) }, scorers, [runtime]);
  await run.run();
  return { ...run, calls };
}

test('late device Trace links after completion and a worker restart without executing or scoring again', async t => {
  const run = await lateTraceRun(t);
  const before = await run.report();
  assert.equal(before.job?.state, 'completed');
  assert.equal(before.traceLinksPending, true);
  assert.equal(before.job?.caseProgress?.sample.traceLinkPending, true);
  const context = { ...run.context, principalId: 'evaluation-worker' };
  const first = createExperimentTraceLinkRecords(run.runner);
  const start = Date.now();
  const abandoned = (await first.claim(context, start))!;
  const other = createSqliteRunner(run.file, run.schema);
  t.after(() => other.close());
  const restarted = createExperimentTraceLinkRecords(other);
  let clock = start + 100;
  let lookups = 0;
  const errors: unknown[] = [];
  const work = createExperimentTraceLinkWorker(restarted, async (scope, source) => {
    assert.equal(scope.principalId, run.context.principalId);
    assert.deepEqual(source, before.results[0].sourceTrial);
    if (++lookups === 1) throw new Error('temporary outage');
    return selection.traceId;
  }, error => errors.push(error), () => clock);
  assert.equal(await work(context), false);
  clock += 16_000;
  assert.equal(await work(context), true);
  assert.equal(errors.length, 1);
  await first.finish(context, abandoned, new Map([['sample', 'a'.repeat(32)]]), clock);
  assert.equal((await run.report()).results[0].traceId, undefined);
  clock += 4000;
  assert.equal(await work(context), true);
  assert.equal(await work(context), false);
  const after = await run.report();
  assert.equal(after.traceLinksPending, undefined);
  assert.equal(after.job?.caseProgress?.sample.traceId, selection.traceId);
  assert.equal(after.job?.caseProgress?.sample.traceUnavailable, false);
  assert.equal(after.job?.caseProgress?.sample.traceLinkPending, undefined);
  assert.deepEqual(after.results, before.results.map(row => ({ ...row, traceId: selection.traceId })));
  assert.equal((await run.cases('sample')).cases[0].traceId, selection.traceId);
  assert.deepEqual(run.calls, { answers: 1, grades: 2 });
});

test('replacing an answer invalidates its outstanding Trace claim, and the new answer expires independently', async t => {
  const run = await lateTraceRun(t);
  const records = createExperimentTraceLinkRecords(run.runner);
  const old = (await records.claim(run.context, Date.now()))!;
  await run.retryCase('sample');
  await run.workRetry();
  await records.finish(run.context, old, new Map([['sample', selection.traceId]]), Date.now());
  const retry = await run.report();
  assert.equal(retry.traceLinksPending, true);
  assert.ok(retry.results.every(x => !x.traceId));
  const work = createExperimentTraceLinkWorker(records, async () => assert.fail('expired'), () => assert.fail(), () => Date.now() + 121_000);
  assert.equal(await work(run.context), true);
  const after = await run.report();
  assert.equal(after.traceLinksPending, undefined);
  assert.deepEqual(after.results, retry.results);
  assert.deepEqual(run.calls, { answers: 2, grades: 4 });
});

test('removing one case fences its outstanding Trace claim without losing the other case', async t => {
  const run = await lateTraceRun(t, ['sample', 'other']);
  const records = createExperimentTraceLinkRecords(run.runner);
  const work = (await records.claim(run.context, Date.now()))!;
  assert.equal(work.links.length, 2);
  await createManagedExperimentRecords(run.runner).removeCase(run.context, run.id, 'sample');
  await records.finish(run.context, work, new Map([['sample', 'a'.repeat(32)], ['other', selection.traceId]]), Date.now());
  const report = await run.report();
  assert.equal(report.traceLinksPending, undefined);
  assert.equal(report.results.length, 2);
  assert.ok(report.results.every(row => row.caseId === 'other' && row.traceId === selection.traceId));
});

test('a Trace linked during a single score retry survives the retry commit', async t => {
  const run = await lateTraceRun(t, ['sample'], async () => {
    const records = createExperimentTraceLinkRecords(run.runner);
    const work = (await records.claim(run.context, Date.now()))!;
    await records.finish(run.context, work, new Map([['sample', selection.traceId]]), Date.now());
  });
  await run.retryScore('sample', { key: 'one', version: '1' });
  await run.workRetry();
  const report = await run.report();
  assert.equal(report.traceLinksPending, undefined);
  assert.ok(report.results.every(row => row.traceId === selection.traceId && row.status === 'scored'));
  assert.deepEqual(run.calls, { answers: 1, grades: 3 });
});

test('preset model spans keep per-call messages, token counts and failures separate from the case score', async () => {
  const traces: (readonly ObservationSpan[])[] = [];
  const record = createEvaluatorTraceRecorder({ async acceptSpans(_scope, spans) {
    traces.push(spans);
    return { receiptId: 'trace-receipt', state: 'accepted', sha256: 'test' };
  } }, { capture() { assert.fail('unexpected Trace error'); } }, 'test');
  const context = { projectId: 'project', workspaceId: 'project', principalId: 'member', requestId: 'preset' };
  const judge = { stage: 'coherence-rubric', system: 'Check', user: 'Sample', output: '{"rating":4}',
    usage: { model: 'sample', durationMs: 1, result: 'completed' as const, inputTokens: 9, outputTokens: 0, totalTokens: 9 } };
  const id = await record(context, { evaluator: { id: 'preset-result-answer', name: 'Answer', version: '1' },
    input: 'Question', output: '90', steps: [
      { name: 'coherence-rubric', kind: 'llm', startedAt: 1, endedAt: 2, judge },
      { name: 'search', kind: 'tool', startedAt: 2, endedAt: 3 },
      { name: 'judge', kind: 'llm', startedAt: 3, endedAt: 4, judge: { system: 'Check', user: 'Other' } },
    ] });
  const [root, first, tool, failed] = traces[0];
  assert.equal(id, root.traceId);
  assert.equal(root.attributes.output, '90');
  assert.equal(first.parentSpanId, root.spanId);
  const fields = first.attributes;
  assert.equal(fields['evaluation.judge.stage'], judge.stage);
  assert.equal(fields['gen_ai.request.model'], 'sample');
  assert.equal(fields['gen_ai.usage.output_tokens'], 0);
  assert.equal(fields['gen_ai.usage.total_tokens'], 9);
  assert.deepEqual(JSON.parse(String(fields['gen_ai.input.messages'])), [
    { role: 'system', content: 'Check' }, { role: 'user', content: 'Sample' }]);
  assert.deepEqual(JSON.parse(String(fields['gen_ai.output.messages'])), [{ role: 'assistant', content: judge.output }]);
  assert.equal(tool.attributes['gen_ai.input.messages'], undefined);
  assert.equal(failed.attributes['gen_ai.output.messages'], undefined);
  assert.equal(failed.attributes['otel.status_code'], 'ERROR');
});
