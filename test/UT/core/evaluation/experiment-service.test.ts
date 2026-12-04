import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createExperimentDeviceTargets } from '../../../../packages/core/evaluation/application/experiment-device-targets';
import { evaluateExperimentCase } from '../../../../packages/core/evaluation/application/experiments';
import { parseExperimentDraft } from '../../../../packages/core/evaluation/validation/experiment-input';

const dataset = { id: '8c4b940d-f183-4882-8814-0d73cf6a2af8', revision: '1', digest: 'sha256:' + 'a'.repeat(64) };
const evaluators = [{ key: 'preset-text-exact-match', version: '1.0.0' }];
const selection = { caseId: 'case-1', traceId: 'b'.repeat(32), revision: 'c'.repeat(64), spanId: 'd'.repeat(16) };

test('requires exact Trace snapshots and rejects ambiguous duplicate case mappings', () => {
  const input = { name: 'Order experiment', plan: { mode: 'score_only', dataset, evaluators, evidence: [selection] } };
  assert.deepEqual(parseExperimentDraft(input), input);
  assert.throws(() => parseExperimentDraft({ ...input, plan: { ...input.plan, evidence: [selection, selection] } }),
    error => (error as { definition?: { code: string } }).definition?.code === 'EXPERIMENT_INVALID_PLAN');
  assert.throws(() => parseExperimentDraft({ ...input, plan: { ...input.plan, evidence: [{ ...selection, revision: '' }] } }));
});

test('allows exact existing Trace evidence without a dataset, and requires a dataset for Agent execution', () => {
  const plan = { mode: 'score_only', evaluators, evidence: [{ ...selection, referenceOutput: 'Shipped' }] };
  const input = { name: 'Score Trace directly', plan };
  assert.deepEqual(parseExperimentDraft(input), input);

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

test('passes the frozen Tool and Skill catalog to the selected evaluator', async () => {
  const context = { projectId: 'project', workspaceId: 'project', principalId: 'member', requestId: 'request' };
  const caseContext = { availableTools: [{ name: 'lookup' }], availableSkills: [{ name: 'orders' }] };
  const results = await evaluateExperimentCase(context, 'run', {
    id: 'case', input: 'Check the order', output: 'Shipped', reference: 'Shipped', caseContext,
  }, [{
    key: 'test-scorer', version: '1', required: ['output'],
    async evaluate(_context, input) {
      assert.deepEqual(input.caseContext, caseContext);
      return { caseId: input.caseId, evaluator: { key: 'test-scorer', version: '1' }, status: 'scored', score: 100, minimum: 0, maximum: 100 };
    },
  }]);
  assert.equal(results[0].score, 100);
});

test('preserves a selected device and model in a validated experiment plan', () => {
  const deviceSelection = { clientId: 'device-123', platform: 'opencode', agent: 'opencode', model: 'company/model-2' };
  const draft = { name: 'Device experiment', plan: { mode: 'device_execute_then_score', dataset, evaluators,
    executionTarget: 'registered-device', deviceSelection } };
  assert.deepEqual(parseExperimentDraft(draft), draft);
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
    for (const caseIds of [null, 'case-1', [], ['case-1', 'case-1'], ['bad\0id'],
      Array.from({ length: 101 }, (_, index) => String(index))]) {
      assert.throws(() => parseExperimentDraft({ ...draft, plan: { ...plan, caseIds } }), /请检查实验/);
    }
  }
  assert.throws(() => parseExperimentDraft({ name: 'Score Trace', plan: {
    mode: 'score_only', evaluators, evidence: [selection], caseIds: ['case-1'],
  } }), /请检查实验/);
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

test('list summary publishes adjusted completed scores and identifies partial results', async () => {
  const { summarizeExperimentList } = await import('../../../../packages/core/evaluation/application/experiment-list');
  const evaluator = evaluators[0];
  const results = [
    { caseId: 'first', evaluator, status: 'scored' as const, score: 75, minimum: 0, maximum: 100 },
    { caseId: 'second', evaluator, status: 'scored' as const, score: 90, minimum: 0, maximum: 100 },
    { caseId: 'third', evaluator, status: 'unscored' as const, reason: 'Missing response' },
  ];
  assert.deepEqual(summarizeExperimentList('completed', 3, results, row => row.caseId === 'first' ? 0 : undefined),
    { caseCount: 3, overallScore: 45, partial: true });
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
