import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkbenchEvaluationApi } from '../../../../../apps/web/src/lib/api/modules/evaluation/workbench-evaluation';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/modules/observation/observation';

test('reads the static evaluation for the selected Skill version', async () => {
  const api = createWorkbenchEvaluationApi(async path => {
    assert.equal(String(path), '/v1/projects/p%201/evaluation/skill-workbench/skills/%E8%A1%A8%203/versions/1/evaluations');
    return Response.json({ skillName: '表 3', version: 1, gate: { state: 'not_started', highIssueCount: 0 }, evaluation: null });
  });
  assert.equal((await api.staticEvaluation('p 1', { name: '表 3', version: 1 })).evaluation, null);
});

test('reads experiment options by Skill version, freezes selected inputs, and generates a trigger dataset', async () => {
  const seen: [string, string | undefined, unknown][] = [];
  const asset = { name: 'skill/one', version: 2 };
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
  await api.generateTriggerDataset('p', asset.name, undefined, 'five', undefined, 'Shipping test', 2);
  const base = '/v1/projects/p/evaluation/skill-workbench/skills/skill%2Fone';
  assert.deepEqual(seen, [
    [base + '/experiments?version=2', undefined, undefined],
    [base + '/experiments', 'POST', { ...input, version: 2 }],
    [base + '/trigger-datasets', 'POST', { modelConfigId: 'model-1' }],
    [base + '/trigger-datasets', 'POST', { datasetName: 'Shipping test', skillVersion: 2 }],
  ]);
});

test('preserves a coded error when reading a versioned static evaluation', async () => {
  const api = createWorkbenchEvaluationApi(async () => Response.json({
    code: 'SKILL_NOT_FOUND', message: 'Skill not found', error_id: 'err', request_id: 'req', retryable: false,
  }, { status: 404 }));
  await assert.rejects(api.staticEvaluation('p', { name: 'asset', version: 1 }),
    error => error instanceof ApiRequestError && error.details.code === 'SKILL_NOT_FOUND');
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
  const agentVersion = { id: 'agent-' + 'a'.repeat(64), revision: '2', digest: 'sha256:' + 'b'.repeat(64) };
  const api = createWorkbenchEvaluationApi(async (_path, init) => {
    const draft = JSON.parse(String(init?.body));
    assert.equal(draft.version, asset.version);
    assert.deepEqual(draft.agentVersion, draft.preset === 'use-case' ? agentVersion : undefined);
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
    ...common, preset: 'use-case', traceSource: 'generate', agentVersion, dataset: { id: 'd', revision: '1', digest: 'sha256:9' }, caseIds: ['case-1'],
  }, 'generated');
  assert.equal(generated.experiment.preset, 'use-case');
});

test('fails with a readable error when an executable Workbench run has an incomplete receipt', async () => {
  const api = createWorkbenchEvaluationApi(async () => Response.json({ experiment: { id: 'bad' }, selectedCaseIds: ['case-1'] }));
  await assert.rejects(api.createExperiment('p', { name: 'skill', version: 3 }, {
    preset: 'skill-ab', traceSource: 'existing', executionTarget: 'runner', traces: [{ traceId: 'trace', revision: '9' }],
  }, 'bad'), /WEB_API_RESPONSE_ERROR/);
});

test('forwards evaluator overrides and the pinned runtime revision without a workbench session', async () => {
  const evaluatorConfigs = { 'preset-text-exact-match': { punctuationInsensitive: true } };
  const evaluatorExecutionConfig = {
    mode: 'uniform' as const, uniform: { attemptTimeoutSeconds: 600, maxRetries: 2 },
    overrides: { 'llm-judge': { attemptTimeoutSeconds: 90, maxRetries: 0 } },
  };
  const agentOptions = { runtimeKey: 'opencode', definitionDigest: 'hash', version: 2 as const, values: { tools: { enabled: true } } };
  const api = createWorkbenchEvaluationApi(async (_, init) => {
    const body = JSON.parse(String(init?.body));
    assert.equal('sessionId' in body, false);
    assert.deepEqual(body.evaluatorConfigs, evaluatorConfigs);
    assert.deepEqual(body.evaluatorExecutionConfig, evaluatorExecutionConfig);
    assert.deepEqual(body.agentOptions, agentOptions);
    return Response.json({ experiment: { id: 'exp-1', preset: 'use-case' }, selectedCaseIds: ['order'] }, { status: 201 });
  });
  await api.createExperiment('p', { name: 'orders', version: 2 }, {
    preset: 'use-case', traceSource: 'generate', executionTarget: 'runner-1', caseIds: ['order'],
    dataset: { id: 'ds', revision: '2', digest: 'hash' }, evaluatorConfigs, evaluatorExecutionConfig, agentOptions,
  }, 'run-options');
});
