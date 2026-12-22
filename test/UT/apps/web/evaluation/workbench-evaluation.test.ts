import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkbenchEvaluationApi, workbenchBenchmarkSkill, workbenchSkillGroups } from '../../../../../apps/web/src/lib/api/modules/evaluation/workbench-evaluation';
import { createSkillWorkbenchClient } from '../../../../../apps/web/src/lib/api/modules/optimization/skill-workbench';
import { evaluatorField, readWorkbenchEvaluatorConfiguration, readWorkbenchRuntimeOptions } from '../../../../../apps/web/src/lib/api/modules/evaluation/workbench-run-options';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/modules/observation/observation';

test('reads and runs the selected draft snapshot, separating it from a formal asset', async () => {
  const inputs: { path: string; init?: RequestInit }[] = [];
  const api = createWorkbenchEvaluationApi(async (path, init) => {
    inputs.push({ path: String(path), init });
    return init?.method === 'POST'
      ? Response.json({ kind: 'running', reused: true }, { status: 202 })
      : Response.json({ skillName: '表 3', version: 0, gate: { state: 'not_started', highIssueCount: 0, message: '' }, evaluation: null });
  });
  const draft = { name: '表 3', version: 0, sessionId: 'draft#2' };
  assert.equal((await api.staticEvaluation('p 1', draft)).evaluation, null);
  assert.equal((await api.runStaticEvaluation('p 1', draft, true, 'one')).kind, 'running');
  await api.runStaticEvaluation('p 1', { name: '表 3', version: 0 }, false, 'two');

  const path = '/v1/projects/p%201/evaluation/skill-workbench/skills/%E8%A1%A8%203/versions/0/evaluations';
  assert.equal(inputs[0].path, path + '?sessionId=draft%232');
  assert.equal(inputs[1].path, path);
  assert.equal(inputs[1].init?.credentials, 'same-origin');
  assert.equal(new Headers(inputs[1].init?.headers).get('idempotency-key'), 'one');
  assert.deepEqual(JSON.parse(String(inputs[1].init?.body)), { sessionId: 'draft#2', formalAsset: false, force: true });
  assert.deepEqual(JSON.parse(String(inputs[2].init?.body)), { formalAsset: true, force: false });
});

test('reads experiment options by Skill version, freezes selected inputs, and generates a trigger dataset', async () => {
  const seen: [string, string | undefined, unknown][] = [];
  const asset = { name: 'skill/one', version: 2, sessionId: 'work-2' };
  const experiment = { id: 'exp-1', name: 'compare', status: 'draft', preset: 'skill-ab', caseCount: 1, createdAt: '2026-11-28T00:00:00Z' };
  const dataset = { id: 'dataset 1', revision: 'r2', digest: 'digest', name: 'Trigger cases', caseCount: 2, eligiblePresets: ['trigger'] };
  const api = createWorkbenchEvaluationApi(async (path, init) => {
    seen.push([String(path), init?.method, init?.body && JSON.parse(String(init.body))]);
    if (String(path).includes('/trigger-datasets')) return Response.json({ dataset }, { status: 201 });
    if (init?.method === 'POST') return Response.json({
      experiment, grayscaleTaskId: 'task-2', selectedCaseIds: ['case-1'],
    }, { status: 201 });
    return Response.json({ experiments: [experiment], datasets: [dataset], versions: [2, 1], evaluators: [], executionTargets: [] });
  });
  const input = {
    name: 'compare', preset: 'skill-ab' as const, versionAEnabled: true, versionBEnabled: true, compareVersion: 1,
    dataset: { id: 'dataset 1', revision: 'r2', digest: 'digest' }, caseIds: ['case-1'], traceSource: 'generate' as const, executionTarget: 'runner-1',
    evaluators: [{ key: 'output', version: '1.0.0' }], agentTimeoutSeconds: 45, executionConcurrency: 2,
  };
  assert.equal((await api.experiments('p', asset)).experiments[0].id, 'exp-1');
  const created = await api.createExperiment('p', asset, input, 'three');
  assert.equal(created.grayscaleTaskId, 'task-2');
  assert.deepEqual(created.selectedCaseIds, ['case-1']);
  assert.deepEqual(await api.generateTriggerDataset('p', asset.name, 'model-1', 'four'), dataset);
  const base = '/v1/projects/p/evaluation/skill-workbench/skills/skill%2Fone';
  assert.deepEqual(seen, [
    [base + '/experiments?version=2', undefined, undefined],
    [base + '/experiments', 'POST', { ...input, sessionId: 'work-2', version: 2 }],
    [base + '/trigger-datasets', 'POST', { modelConfigId: 'model-1' }],
  ]);
});

test('editing a Skill Benchmark loads its original plan and rejects a different Skill, version or comparison mode', async () => {
  const asset = { name: 'guide', version: 4 };
  const versions = [4, 3, 2, 1, 0];
  assert.deepEqual(workbenchSkillGroups(4, versions), { control: 4, skill: 3 });
  assert.deepEqual(workbenchSkillGroups(4, [4]), { control: null, skill: 4 });
  for (const groups of [{ control: 4, skill: 2 }, { control: null, skill: 0 },
    { control: 4, skill: null }, { control: null, skill: 4 }]) {
    const draft = { preset: 'skill-ab' as const, versionAEnabled: groups.control !== null,
      versionBEnabled: groups.skill !== null, compareVersion: groups.skill ?? undefined };
    assert.deepEqual(workbenchSkillGroups(4, versions, draft), groups);
    const ref = workbenchBenchmarkSkill(asset.name, 4, groups);
    assert.deepEqual(workbenchSkillGroups(4, versions, undefined, ref), groups);
    if (groups.skill === 4) assert.deepEqual(ref, { ...asset, compare: true });
    else assert.deepEqual(ref.groups, groups);
  }
  assert.deepEqual(workbenchBenchmarkSkill(asset.name, 4), { ...asset, compare: false });
  const item = { id: 'benchmark-native-one', name: 'Comparison', preset: 'skill-ab' as const,
    status: 'completed', caseCount: 1, createdAt: '2026-12-18T09:04:15Z' };
  const plan = { mode: 'benchmark', agentSkill: { ...asset, compare: true }, caseIds: ['case-2'],
    dataset: { id: 'swe', revision: 'v1', digest: 'digest' }, agent: 'build', platform: 'opencode',
    clientId: 'device-1', model: 'model', concurrency: 2, timeoutSeconds: 240,
    additionalEvaluators: [{ key: 'answer', version: '1' }] };
  const client = createWorkbenchEvaluationApi(async (url, init) => {
    assert.equal(url, '/v1/projects/p/evaluation/experiments/' + item.id + '/report');
    assert.equal(init?.method ?? 'GET', 'GET');
    return Response.json({ experiment: { id: item.id, plan } });
  });
  assert.deepEqual(await client.reusableBenchmarkPlan('p', asset, item), plan);
  await assert.rejects(client.reusableBenchmarkPlan('p', { ...asset, name: 'other' }, item));
  await assert.rejects(client.reusableBenchmarkPlan('p', { ...asset, version: 3 }, item));
  const single = { ...item, preset: 'use-case' as const };
  await assert.rejects(client.reusableBenchmarkPlan('p', asset, single));
  plan.agentSkill.compare = false;
  assert.deepEqual(await client.reusableBenchmarkPlan('p', asset, single), plan);
});

test('preserves a coded conflict and persists the workbench evaluation view by session', async () => {
  const api = createWorkbenchEvaluationApi(async () => Response.json({
    code: 'WORKBENCH_CONTEXT_CHANGED', message: '工作版本已变化', error_id: 'err', request_id: 'req', retryable: false,
  }, { status: 409 }));
  await assert.rejects(api.runStaticEvaluation('p', { name: 'asset', version: 1, sessionId: 'draft' }, false, 'five'),
    error => error instanceof ApiRequestError && error.details.code === 'WORKBENCH_CONTEXT_CHANGED');

  const client = createSkillWorkbenchClient(async (path, init) => {
    assert.equal(String(path), '/v1/projects/p/optimization/skill-workbench/sessions/one%20two');
    assert.equal(init?.method, 'PATCH');
    assert.deepEqual(JSON.parse(String(init?.body)), { activeView: 'evaluation' });
    return Response.json({ session: {
      id: 'one two', title: 'Draft', activeView: 'evaluation', skillName: 'asset', workVersion: 1, source: 'uploaded',
      stage: 'ready', updatedAt: '2026-11-28T00:00:00Z', files: {}, messages: [], tasks: [],
    } });
  });
  assert.equal((await client.setView('p', 'one two', 'evaluation')).activeView, 'evaluation');
});

test('uses existing Trace inputs for fresh A/B execution and preserves exact evidence for score-only workbench runs', async () => {
  const inputs: [string, unknown][] = [];
  const trace = { traceId: 'trace-1', revision: 'rev-1' };
  const ab = { preset: 'skill-ab', traceSource: 'existing', compareVersion: 1, executionTarget: 'opencv-1', traces: [trace] } as const;
  const score = { preset: 'use-case', traceSource: 'existing', evidence: [{ ...trace, spanId: 'span-1', caseId: 'trace-1' }] } as const;
  const api = createWorkbenchEvaluationApi(async (path, init) => {
    const request = init?.body ? JSON.parse(String(init.body)) : undefined;
    inputs.push([String(path), request]);
    if (!request) return Response.json({ experiments: [], datasets: [], versions: [3, 1], evaluators: [], executionTargets: [], reusableDraft: ab });
    if (request.preset === 'use-case') return Response.json({ experiment: { id: 'score-only' }, selectedCaseIds: ['case-1'] });
    return Response.json({ experiment: { id: 'ab-1' }, grayscaleTaskId: 'gray-1', selectedCaseIds: ['input-snapshot-1'] });
  });
  const asset = { name: 'Skill', version: 3 };
  const base = '/v1/projects/project/evaluation/skill-workbench/skills/Skill/experiments';
  assert.deepEqual((await api.experiments('project', asset, undefined, 'ab 1')).reusableDraft, ab);
  assert.equal((await api.createExperiment('project', asset, { ...ab, traces: [...ab.traces] }, 'key-ab')).grayscaleTaskId, 'gray-1');
  assert.equal((await api.createExperiment('project', asset, { ...score, evidence: [...score.evidence] }, 'key-score')).grayscaleTaskId, undefined);
  assert.deepEqual(inputs, [
    [base + '?version=3&reuseFromExperimentId=ab+1', undefined],
    [base, { ...ab, version: 3 }],
    [base, { ...score, version: 3 }],
  ]);
});

test('accepts native executable Workbench experiment receipts without a grayscale task', async () => {
  const asset = { name: 'skill', version: 3 };
  const api = createWorkbenchEvaluationApi(async (_path, init) => {
    const draft = JSON.parse(String(init?.body));
    assert.equal(draft.executionTarget, 'opencode');
    assert.equal(draft.agentTimeoutSeconds, 300);
    assert.equal(draft.executionConcurrency, 1);
    assert.equal(draft.model, undefined);
    assert.equal(draft.evaluatorConfigs, undefined);
    return Response.json({ experiment: { id: 'wb-native-exp-1', preset: draft.preset, traceSource: draft.traceSource },
      selectedCaseIds: ['case-1'] }, { status: 201 });
  });
  const common = { executionTarget: 'opencode', agentTimeoutSeconds: 300, executionConcurrency: 1 };
  const comparison = await api.createExperiment('p', asset, {
    ...common, preset: 'skill-ab', traceSource: 'existing', compareVersion: 1, traces: [{ traceId: 'trace', revision: '9' }],
  }, 'comparison');
  assert.equal(comparison.experiment.id, 'wb-native-exp-1');
  assert.equal(comparison.grayscaleTaskId, undefined);
  const generated = await api.createExperiment('p', asset, {
    ...common, preset: 'use-case', traceSource: 'generate', dataset: { id: 'd', revision: '1', digest: 'sha256:9' }, caseIds: ['case-1'],
  }, 'generated');
  assert.equal(generated.experiment.preset, 'use-case');
});

test('fails with a readable error when an executable Workbench run has an incomplete receipt', async () => {
  const api = createWorkbenchEvaluationApi(async () => Response.json({ experiment: { id: 'bad' }, selectedCaseIds: ['case-1'] }));
  await assert.rejects(api.createExperiment('p', { name: 'skill', version: 3 }, {
    preset: 'skill-ab', traceSource: 'existing', executionTarget: 'runner', traces: [{ traceId: 'trace', revision: '9' }],
  }, 'bad'), /WEB_API_RESPONSE_ERROR/);
});

test('starts a static repair for the exact blocked evaluation on the same workbench session', async () => {
  const client = createSkillWorkbenchClient(async (path, init) => {
    assert.equal(String(path), '/v1/projects/p/optimization/skill-workbench/sessions/draft%20two/optimization');
    assert.equal(init?.method, 'POST');
    assert.equal(new Headers(init?.headers).get('idempotency-key'), 'repair-key');
    assert.deepEqual(JSON.parse(String(init?.body)), { action: 'repair-static-quality', staticEvaluationId: 'review-1' });
    return Response.json({
      optSessionId: 'opt-4', reused: false, task: { id: 'task-1', type: 'optimization', status: 'pending' },
      session: { id: 'draft two', title: 'Draft', skillName: 'asset', workVersion: 1, source: 'uploaded',
        stage: 'busy', updatedAt: '2026-11-28T00:00:00Z', files: {}, messages: [], tasks: [] },
    }, { status: 202 });
  });
  const result = await client.repairStaticQuality('p', 'draft two', 'review-1', 'repair-key');
  assert.equal(result.optSessionId, 'opt-4');
  assert.equal(result.task.id, 'task-1');
});

test('serializes selected evaluator-specific options, run policy, and the runtime definition revision', () => {
  const form = new FormData();
  form.set(evaluatorField('preset-text-exact-match', 'punctuationInsensitive'), 'true');
  form.set(evaluatorField('preset-similarity-text', 'threshold'), '85.5');
  form.set('evaluatorExecutionMode', 'uniform');
  form.set('uniformAttempt.timeout', '600');
  form.set('uniformAttempt.retries', '2');
  form.set(evaluatorField('llm-judge', 'override'), 'on');
  form.set(evaluatorField('llm-judge', 'attempt') + '.timeout', '90');
  form.set(evaluatorField('llm-judge', 'attempt') + '.retries', '0');
  const selected = readWorkbenchEvaluatorConfiguration(form,
    ['preset-text-exact-match', 'preset-similarity-text', 'llm-judge'], ['llm-judge']);
  assert.equal(selected.evaluatorConfigs?.['preset-text-exact-match'].punctuationInsensitive, true);
  assert.equal(selected.evaluatorConfigs?.['preset-similarity-text'].threshold, 86);
  assert.deepEqual(selected.evaluatorExecutionConfig, {
    mode: 'uniform', uniform: { attemptTimeoutSeconds: 600, maxRetries: 2 },
    overrides: { 'llm-judge': { attemptTimeoutSeconds: 90, maxRetries: 0 } },
  });

  form.set('runtimeDefinition', 'opencode');
  form.set('runtimeParameters', '{"tools":{"enabled":true}}');
  const definitions = [{
    runtimeKey: 'opencode', definitionDigest: 'hash', displayName: 'OpenCode',
    targets: [], parameters: [], presets: [], configuration: { version: 2 as const, defaults: {} },
  }];
  assert.deepEqual(readWorkbenchRuntimeOptions(form, definitions), {
    runtimeKey: 'opencode', definitionDigest: 'hash', version: 2, values: { tools: { enabled: true } },
  });
  form.set('runtimeParameters', '[]');
  assert.throws(() => readWorkbenchRuntimeOptions(form, definitions), /WEB_WORKBENCH_RUNTIME_OPTIONS/);
});
