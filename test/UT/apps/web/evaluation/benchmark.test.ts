import assert from 'node:assert/strict';
import { test } from 'node:test';
import { benchmarkArtifactPreview } from '../../../../../apps/web/src/lib/client/benchmark-artifact-preview';
import { benchmarkPreparationReference, buildBenchmarkPlan, createBenchmarkClient, harborTimeoutOverride, sameBenchmarkPreparation, type BenchmarkCaseResult, type BenchmarkTarget } from '../../../../../apps/web/src/lib/api/benchmark';
import type { ExperimentAgent } from '../../../../../apps/web/src/lib/api/evaluation-requests';
import { createTranslator } from '../../../../../apps/web/src/i18n/messages';
import { evaluationFailureMessage, evaluationPublicText } from '../../../../../apps/web/src/lib/evaluation-public-text';
import { benchmarkAgentDisplayName, experimentAgentChoices, experimentAgentKey, experimentRunModes, experimentTraceFilters, matchExperimentAgent } from '../../../../../apps/web/src/lib/experiment-agent-choices';
import { isReliabilitySupportedAgent, recommendedMinTimeoutSeconds, reliabilityClassConditions, reliabilityConditionLabel, reliabilitySlots } from '../../../../../apps/web/src/lib/harbor-reliability';
import { harborCaseCanRerun, harborCaseEvidence, harborCaseProgress, harborCaseScores, harborCaseWaitingForStart, harborMetrics, harborProgressSteps, harborVerifierArchive, isNativeBenchmarkExperiment } from '../../../../../apps/web/src/lib/harbor-report';

const dataset = { id: 'set', revision: '3', digest: 'sha256:fixed' };
const selection = { caseIds: ['case-2', 'case-1'], clientId: 'host', platform: 'platform', agent: 'agent',
  model: 'model', timeoutSeconds: 600, concurrency: 1, executionProfileDigest: 'sha256:profile' };

test('preserves selected cases, canonical dataset identity, and execution settings', () => {
  for (const [input, common, expected] of [
    ['', 28_800, undefined], ['28800', 28_800, undefined], ['', undefined, undefined],
    ['600', undefined, 600], ['86400', 28_800, 86_400],
  ] as const) {
    const timeoutSeconds = harborTimeoutOverride(input, common);
    assert.equal(timeoutSeconds, expected);
    assert.equal(buildBenchmarkPlan(dataset, 'harbor', 'harbor', { ...selection, timeoutSeconds }).timeoutSeconds, expected);
  }
  for (const value of ['29', '86401', '5.2', 'abc']) {
    assert.throws(() => buildBenchmarkPlan(dataset, 'harbor', 'harbor', { ...selection, timeoutSeconds: harborTimeoutOverride(value) }));
  }
  for (const timeoutSeconds of [undefined, 3601]) {
    assert.throws(() => buildBenchmarkPlan(dataset, 'sample-benchmark', 'official-evaluator', { ...selection, timeoutSeconds }));
  }
  const fullDataset = { ...dataset, cases: [{ id: 'case-1', expectedOutput: 'hidden' }] };
  const plan = buildBenchmarkPlan(fullDataset, 'sample-benchmark', 'official-evaluator', selection, {
    taskId: 'prepared', contextDigest: 'sha256:context',
  });
  assert.deepEqual(plan, {
    mode: 'benchmark', dataset, adapterKey: 'sample-benchmark', evaluatorKey: 'official-evaluator', ...selection,
    environment: { taskId: 'prepared', contextDigest: 'sha256:context' },
  });
  assert.throws(() => buildBenchmarkPlan(dataset, 'sample-benchmark', 'official-evaluator', { ...selection, caseIds: ['case-1', 'case-1'] }), /WEB_BENCHMARK_CASES/);
  assert.equal(sameBenchmarkPreparation(selection, { ...selection, timeoutSeconds: 700 }), false);
});

test('shares Agent labels while enforcing dataset compatibility and deduplicating execution devices', () => {
  const device = { clientId: 'host', platform: 'openjiuwen', agent: 'jiuwenswarm', targetKey: 'registered-device',
    models: [], supportsGenericTrace: true };
  const agents: ExperimentAgent[] = [
    { name: 'history', frameworks: [], executable: false, targets: [] },
    { name: 'jiuwenswarm', label: 'JiuwenSwarm', frameworks: ['jiuwen'], executable: true, targets: [device, device] },
    { name: 'other', frameworks: [], executable: true, targets: [{ ...device, agent: 'other' }] },
  ];
  const target: BenchmarkTarget = { clientId: 'host', name: 'host', hostname: null, platform: 'openjiuwen',
    agents: ['jiuwenswarm', 'other', 'build'], models: [], ready: false, canPrepare: true, unavailableReasons: [],
    missingCapabilities: [], parameterDefinitions: [] };
  const normal = experimentAgentChoices(agents, false);
  const ordinary = normal.find(choice => choice.name === 'jiuwenswarm')!;
  const enterprise = 'jiuwen-ee-' + '1'.repeat(32);
  assert.equal(experimentRunModes(ordinary.name, ordinary.harness, 'execute_then_score', false), 'single');
  for (const harness of ['jiuwen', 'OpenJiuwen', 'jiuwenswarm']) {
    assert.equal(experimentRunModes(enterprise, harness, 'execute_then_score', false), 'team');
    assert.equal(experimentRunModes('jiuwenswarm-enterprise', harness, 'execute_then_score', false), 'team');
    assert.equal(experimentRunModes('jiuwen-ee-invalid', harness, 'execute_then_score', false), 'single');
    assert.equal(experimentRunModes(enterprise, harness, 'execute_then_score', true), undefined);
    for (const mode of ['score_only', 'comparison', 'watch']) assert.equal(experimentRunModes(enterprise, harness, mode, false), undefined);
  }
  for (const harness of [undefined, 'unknown', 'opencode', 'claude', 'xiaoo']) {
    assert.equal(experimentRunModes(enterprise, harness, 'execute_then_score', false), undefined);
  }
  const loading = experimentAgentChoices(agents, true);
  const compatible = experimentAgentChoices(agents, true, [target, target]);
  assert.deepEqual(loading.map(item => [item.status, item.disabled]), Array.from({ length: 3 }, () => ['checking', true]));
  assert.deepEqual(compatible.find(item => item.name === 'jiuwenswarm'), normal.find(item => item.name === 'jiuwenswarm'));
  assert.deepEqual(compatible.map(item => [item.name, item.count, item.status, item.disabled]), [
    ['build', 1, 'executable', false], ['history', 0, 'historyOnly', true], ['jiuwenswarm', 1, 'executable', false],
    ['other', 1, 'executable', false],
  ]);
  assert.equal(experimentAgentChoices(agents, false, [target]).find(item => item.name === 'history')?.disabled, false);
  assert.equal(experimentAgentChoices(agents, true, [{ ...target, canPrepare: false }]).find(item => item.name === 'build')?.disabled, true);
});

test('keeps the same Agent identity in either selection order and scopes namesakes by harness', () => {
  const running = (platform: string) => ({ name: 'build', platform, frameworks: [platform], executable: true,
    targets: [{ clientId: platform, platform, agent: 'build', targetKey: 'registered-device', models: [], supportsGenericTrace: true }] });
  const agents = [running('opencode'), running('xiaoo')];
  const target: BenchmarkTarget = { clientId: 'opencode', name: 'host', hostname: null, platform: 'opencode',
    agents: ['build'], models: [], ready: true, canPrepare: true, unavailableReasons: [], missingCapabilities: [], parameterDefinitions: [] };
  const identity = experimentAgentKey('opencode', 'build');
  const firstAgent = matchExperimentAgent(experimentAgentChoices(agents, false), 'build', 'opencode');
  const firstDataset = matchExperimentAgent(experimentAgentChoices(agents, true, [target]), 'build', 'opencode');
  assert.equal(firstAgent?.id, identity);
  assert.deepEqual(firstDataset, firstAgent);
  assert.equal(matchExperimentAgent(experimentAgentChoices(agents, true, [target]), 'build', 'xiaoo')?.disabled, true);
  assert.equal(matchExperimentAgent(experimentAgentChoices(agents, false), 'build'), undefined);
  const legacy = { name: 'opencode', platform: 'opencode', frameworks: ['opencode'], executable: true, targets: [] };
  const harbor = experimentAgentChoices([...agents, legacy], true, [{ ...target, agents: ['opencode', 'build', 'plan'] }], false, true);
  assert.deepEqual(harbor.filter(item => item.harness === 'opencode').map(item => [item.name, item.count]), [['build', 1], ['plan', 1]]);
  assert.deepEqual(experimentTraceFilters({ agentName: 'xiaoo', agentHarness: 'xiaoo' }),
    { agentNames: ['xiaoo', 'defaultagent', 'xiaoO'], agentHarnesses: ['xiaoo'] });
});

test('displays the registered Benchmark enterprise Agent name without exposing the selection ID', () => {
  const target = { clientId: 'device-a', platform: 'openjiuwen', agent: 'jiuwen-ee-' + 'a'.repeat(32) };
  const catalog: ExperimentAgent[] = [{ name: target.agent, label: 'Harbor Workspace Check', platform: target.platform,
    executable: true, frameworks: [target.platform],
    targets: [{ ...target, targetKey: 'registered-device', supportsGenericTrace: true, models: [] }] }];
  const fallback = 'JiuwenSwarm Enterprise';
  assert.equal(benchmarkAgentDisplayName(target, catalog, fallback), 'Harbor Workspace Check');
  assert.equal(benchmarkAgentDisplayName({ ...target, clientId: 'device-b' }, catalog, fallback), fallback);
  assert.equal(benchmarkAgentDisplayName(target, [{ ...catalog[0], label: target.agent }], fallback), fallback);
  assert.equal(benchmarkAgentDisplayName({ ...target, agent: 'jiuwenswarm-enterprise' }, [], fallback), fallback);
  assert.equal(benchmarkAgentDisplayName({ ...target, agent: 'jiuwenswarm' }, catalog, fallback), 'jiuwenswarm');
  assert.equal(benchmarkAgentDisplayName({ ...target, agentLabel: 'Frozen Agent' }, [], fallback), 'Frozen Agent');
  assert.equal(benchmarkAgentDisplayName({ ...target, platform: 'opencode', agent: 'build' }, catalog, fallback), 'build');
});

test('keeps execution implementation terms out of evaluation metadata and error text', () => {
  assert.equal(evaluationPublicText('执行 Harbor Trial 失败 · DEVICE_HARBOR_PREPARATION_FAILED'),
    '执行 Benchmark 失败 · DEVICE_BENCHMARK_PREPARATION_FAILED');
  assert.equal(evaluationPublicText('导入失败 · HARBOR_TASK_BUNDLE_TOO_LARGE'), '导入失败 · BENCHMARK_TASK_BUNDLE_TOO_LARGE');
  assert.equal(evaluationPublicText('SWE-bench Verified'), 'SWE-bench Verified');
  assert.equal(evaluationFailureMessage('VERIFIER_RAW_DOWNLOAD_FAILED', 'fallback', createTranslator('zh')),
    '评分器无法从镜像和上游下载依赖文件。');
  assert.equal(evaluationFailureMessage('VERIFIER_RAW_DOWNLOAD_FAILED', 'fallback', createTranslator('en')),
    'The verifier could not download dependencies from the mirror or upstream.');
});

test('advances with preparation proof only for the exact ready Benchmark configuration', () => {
  const reference = { taskId: 'prepared', contextDigest: 'sha256:context' };
  const preparation = { selection, task: { ...reference, state: 'ready' as const, message: '', issues: [] } };
  assert.deepEqual(benchmarkPreparationReference(preparation, selection), reference);
  assert.equal(benchmarkPreparationReference({ ...preparation, task: { ...preparation.task, state: 'preparing' } }, selection), undefined);
  assert.equal(benchmarkPreparationReference(preparation, { ...selection, caseIds: ['case-2'] }), undefined);
  assert.equal(benchmarkPreparationReference(preparation, { ...selection, model: 'different-model' }), undefined);
});

test('uses scoped report, Case and artifact requests and presents official and supplementary scores', async () => {
  const calls: Array<{ url: string; method?: string; body?: BodyInit | null }> = [];
  const client = createBenchmarkClient(async (url, init) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body });
    return new Response(String(url).endsWith('/content') ? 'result' : '{}', {
      headers: { 'Content-Type': String(url).endsWith('/content') ? 'text/plain' : 'application/json' },
    });
  });
  await client.targets('team one', dataset);
  await client.prepare('team one', dataset, selection, 'request-key');
  await client.report('team one', 'experiment#1', { page: 2, pageSize: 20, verdict: 'pass' });
  assert.equal(await (await client.artifact('team one', 'artifact/1', 'eval/1')).text(), 'result');
  await client.report('team one', 'experiment#1', { page: 1, pageSize: 1, caseId: 'case/2' });
  assert.equal(calls[0].url, '/v1/platform/execution-targets?projectId=team+one&datasetId=set&revision=3');
  assert.equal(calls[1].url, '/v1/projects/team%20one/evaluation/experiments/environment-preparations');
  assert.deepEqual(JSON.parse(String(calls[1].body)), {
    requestId: 'request-key', datasetId: 'set', datasetRevision: '3', datasetDigest: 'sha256:fixed',
    clientId: 'host', agent: 'agent', platform: 'platform', model: 'model',
    caseIds: ['case-2', 'case-1'], mode: 'generate', timeoutSeconds: 600, concurrency: 1,
  });
  assert.equal(calls[2].url, '/v1/projects/team%20one/evaluation/benchmark/experiments/experiment%231?page=2&pageSize=20&verdict=pass');
  assert.equal(calls[3].url, '/v1/projects/team%20one/evaluation/benchmark/evaluations/eval%2F1/artifacts/artifact%2F1/content');
  assert.equal(calls[4].url, '/v1/projects/team%20one/evaluation/benchmark/experiments/experiment%231?page=1&pageSize=1&caseId=case%2F2');

  const item: BenchmarkCaseResult = {
    caseId: 'case-2', externalCaseId: 'example/task', instruction: 'Frozen task prompt', runStatus: 'evaluated',
    score: 0, outcome: 'fail', summary: null, primaryMetric: { key: 'reward', value: 0 }, nativeMetrics: { reward: 0, accuracy: .5 },
    execution: { runId: 'br-test', submissionSource: 'device', traceId: null }, submissions: [], evaluation: null,
    evidenceArtifacts: [], failure: null,
  };
  const trajectory = { key: 'trajectory', version: '1', required: ['trajectory'] };
  const additional = { caseId: 'case-2', evaluator: trajectory, status: 'scored' as const, score: 4, minimum: 0, maximum: 5 };
  assert.deepEqual(harborCaseScores(item, [additional], 'harbor', [trajectory]), { overall: 40, result: 0, trajectory: 80 });
  assert.deepEqual(harborCaseScores(item, [], 'harbor', []), { overall: 0, result: 0, trajectory: undefined });
  const booleanLabels = { pass: 'Pass', fail: 'Fail', yes: 'Yes', no: 'No' };
  const metrics = (value: typeof item) => harborMetrics(value, 'en-US', booleanLabels).map(({ key, text }) => [key, text]);
  assert.deepEqual(metrics(item), [['accuracy', '0.5']], 'zero is a valid official score and hides raw reward');
  assert.deepEqual(metrics({ ...item, score: 100, nativeMetrics: { reward: 1 } }), []);
  assert.deepEqual(metrics({ ...item, score: null }), [['reward', '0'], ['accuracy', '0.5']]);
  assert.deepEqual(metrics({ ...item, score: null, nativeMetrics: {} }), [['reward', '0']]);
  assert.deepEqual(metrics({ ...item, score: null, nativeMetrics: { accuracy: .5, valid: true, missing: null, report: 'Legacy check' } }),
    [['accuracy', '0.5'], ['valid', 'Yes'], ['missing', '—'], ['report', 'Legacy check']]);
  assert.deepEqual(metrics({ ...item, nativeMetrics: { accuracy: 0.85, points: 0 }, metricDefinitions: {
    accuracy: { label: 'Accuracy', format: 'percentage', scale: 100, precision: 1 },
    points: { label: 'Score', unit: ' pts' },
  } }), [['accuracy', '85.0%'], ['points', '0 pts']]);
  const archive = { artifactId: 'verifier', name: 'verifier.zip', kind: 'verifier', mediaType: 'application/zip', sha256: 'digest', sizeBytes: 3 };
  const stdout = { ...archive, artifactId: 'stdout', name: 'test-stdout.txt', mediaType: 'text/plain' };
  const trial = { ...archive, artifactId: 'trial', name: 'harbor-trial.json', kind: 'submission', mediaType: 'application/json' };
  const evaluated = { ...item, evaluation: { evaluationId: 'eval-1', status: 'completed' }, submissions: [trial] };
  assert.equal(harborVerifierArchive({ ...evaluated, evidenceArtifacts: [stdout, archive] }), archive);
  assert.equal(harborVerifierArchive({ ...evaluated, evidenceArtifacts: [stdout] }), undefined);
  const agent = { ...archive, artifactId: 'agent', name: 'agent.zip', kind: 'agent' };
  const reliability = { ...archive, artifactId: 'reliability', name: 'reliability.zip', kind: 'reliability' };
  const standard = { archive, reliabilityArtifacts: [] };
  assert.deepEqual(harborCaseEvidence({ ...evaluated, evidenceArtifacts: [archive] }), standard);
  assert.deepEqual(harborCaseEvidence({ ...evaluated, reliability: null, evidenceArtifacts: [archive, agent] }), standard);
  assert.deepEqual(harborCaseEvidence({ ...evaluated, evidenceArtifacts: [agent] }),
    { archive: undefined, reliabilityArtifacts: [] });
  assert.deepEqual(harborCaseEvidence({
    ...evaluated, reliability: { condition: 'normal', class: null, repeat: 1, evidence: null },
    evidenceArtifacts: [archive, reliability, agent, stdout],
  }), { archive, reliabilityArtifacts: [reliability, agent] });
  assert.equal(harborCaseCanRerun(item, 'completed'), true);
  assert.equal(harborCaseCanRerun(item, 'running'), false);
  assert.equal(harborCaseCanRerun({ ...item, execution: { ...item.execution, submissionSource: 'imported' } }, 'completed'), false);
  assert.deepEqual([undefined, false, true].map(started => harborCaseWaitingForStart('running_agent', started)), [true, true, false]);
  assert.equal(harborCaseWaitingForStart('evaluated'), false);
  const running = { ...item, runStatus: 'running_agent' as const, trialStarted: true };
  const legacy = harborCaseProgress(running);
  assert.equal(legacy.label, 'evaluation.harborReport.trialRunning');
  assert.equal(harborCaseProgress({ ...running, trialStarted: false }).label, 'evaluation.harborReport.trialWaiting');
  assert.equal(legacy.steps.find(step => step.stage === 'trial')?.state, 'running');
  const activeScoring = { ...running, scoringStartedAt: 1200 };
  assert.deepEqual(harborCaseProgress(activeScoring), legacy);
  assert.deepEqual(harborCaseProgress({ ...activeScoring, trialStarted: false }), legacy);
  for (const [runStatus, expected] of [['submitted', 'completed'], ['evaluated', 'completed'],
    ['execution_failed', 'failed'], ['cancelled', 'cancelled']] as const) {
    const progress = harborCaseProgress({ ...activeScoring, runStatus });
    assert.equal(progress.steps.length, 7);
    assert.equal(progress.steps.find(step => step.stage === 'trial')?.state, expected);
  }
  for (const [locale, waiting, running] of [['zh', '等待执行', '作答与评分中'], ['en', 'Waiting to run', 'Answering and scoring']] as const) {
    const t = createTranslator(locale);
    assert.equal(t('evaluation.harborReport.trialWaiting'), waiting);
    assert.equal(t('evaluation.harborReport.trialRunning'), running);
  }
  assert.deepEqual(harborProgressSteps('evaluation_failed', false),
    ['completed', 'completed', 'completed', 'completed', 'completed', 'failed', 'unreached']);
  assert.deepEqual(harborProgressSteps('cancelled', false, 'running_agent'),
    ['completed', 'completed', 'cancelled', 'unreached', 'unreached', 'unreached', 'unreached']);
  assert.deepEqual(harborProgressSteps('evaluated', true), ['skipped', 'skipped', 'skipped', 'skipped', 'completed', 'completed', 'completed']);
  assert.equal(isNativeBenchmarkExperiment('benchmark-native-test'), true);
  assert.equal(isNativeBenchmarkExperiment('bexp_' + 'a'.repeat(32)), true);
  assert.equal(isNativeBenchmarkExperiment('af282644-ffff-4fd6-90c5-844fe1c949e0'), false);
});

test('offers HTML inline previews only within the existing artifact size limit', () => {
  assert.equal(benchmarkArtifactPreview('text/HTML; charset=utf-8', 128 * 1024), 'html');
  assert.equal(benchmarkArtifactPreview('text/html', 128 * 1024 + 1), undefined);
  assert.equal(benchmarkArtifactPreview('text/plain', 10), 'text');
  assert.equal(benchmarkArtifactPreview('text/html-unknown', 10), undefined);
  assert.equal(benchmarkArtifactPreview('application/pdf', 10), undefined);
});
test('ordinary experiments can select server OpenCode without enrolled devices', () => {
  const choices = experimentAgentChoices([], false, undefined, true);
  assert.deepEqual(choices.map(({ name, status, disabled }) => ({ name, status, disabled })),
    [{ name: 'opencode', status: 'server', disabled: false }]);
  assert.deepEqual(experimentAgentChoices([], true, undefined, true), []);
});

test('supports reliability plans, catalog, report filters, and target filtering for the 4 reliability agents', async () => {
  const reliability = { classes: ['FAULT'], conditions: ['tool-timeout'] };
  const relSelection = { ...selection, reliability };
  const plan = buildBenchmarkPlan(dataset, 'harbor', 'harbor', relSelection);
  assert.deepEqual(plan.reliability, reliability);
  assert.equal(sameBenchmarkPreparation(selection, relSelection), false);
  assert.equal(sameBenchmarkPreparation(relSelection, { ...selection, reliability: { classes: ['FAULT', 'STRUCT'], conditions: ['tool-timeout'] } }), false);

  const calls: Array<{ url: string; method?: string; body?: BodyInit | null }> = [];
  const client = createBenchmarkClient(async (url, init) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body });
    return new Response('{}', { headers: { 'Content-Type': 'application/json' } });
  });
  await client.reliabilityCatalog('team one');
  await client.prepare('team one', dataset, relSelection, 'req-rel');
  await client.report('team one', 'bexp_1', { page: 1, pageSize: 10, condition: 'tool-timeout', class: 'FAULT' });
  assert.equal(calls[0].url, '/v1/projects/team%20one/evaluation/benchmark/reliability/catalog');
  assert.equal(JSON.parse(String(calls[1].body)).reliability.classes[0], 'FAULT');
  assert.equal(calls[2].url, '/v1/projects/team%20one/evaluation/benchmark/experiments/bexp_1?page=1&pageSize=10&condition=tool-timeout&class=FAULT');

  assert.equal(isReliabilitySupportedAgent('opencode', 'build'), true);
  assert.equal(isReliabilitySupportedAgent('opencode', 'opencode'), false);
  assert.equal(isReliabilitySupportedAgent('xiaoo', 'xiaoo'), true);
  assert.equal(isReliabilitySupportedAgent('xiaoo', 'defaultagent'), true);
  assert.equal(isReliabilitySupportedAgent('openjiuwen', 'jiuwenswarm'), true);
  assert.equal(isReliabilitySupportedAgent('jiuwenswarm', 'main_agent'), true);
  assert.equal(isReliabilitySupportedAgent('openjiuwen', 'jiuwenswarm-enterprise'), true);
  assert.equal(isReliabilitySupportedAgent('openjiuwen', 'jiuwen-ee-' + 'a'.repeat(32)), true);
  assert.equal(isReliabilitySupportedAgent('pi-mcts', 'mcts-coordinator'), false);

  const targets: BenchmarkTarget[] = [
    { clientId: 'c1', name: 'c1', hostname: null, platform: 'opencode', agents: ['opencode', 'build'], models: ['m'], ready: true, canPrepare: true, unavailableReasons: [], missingCapabilities: [], parameterDefinitions: [] },
    { clientId: 'c2', name: 'c2', hostname: null, platform: 'xiaoo', agents: ['defaultagent', 'other'], models: ['m'], ready: true, canPrepare: true, unavailableReasons: [], missingCapabilities: [], parameterDefinitions: [] },
    { clientId: 'c3', name: 'c3', hostname: null, platform: 'openjiuwen', agents: ['main_agent', 'jiuwenswarm-enterprise'], models: ['m'], ready: true, canPrepare: true, unavailableReasons: [], missingCapabilities: [], parameterDefinitions: [] },
  ];
  const relChoices = experimentAgentChoices([], true, targets, false, true, true);
  assert.deepEqual(relChoices.map(item => [item.harness, item.name]), [
    ['opencode', 'build'],
    ['openjiuwen', 'jiuwenswarm'],
    ['openjiuwen', 'jiuwenswarm-enterprise'],
    ['xiaoo', 'xiaoo'],
  ]);

  assert.deepEqual(
    reliabilityClassConditions([{ name: 'unavailable', class: 'FAULT' }, { name: 'tool-timeout', class: 'FAULT' }], { key: 'FAULT', defaults: ['tool-timeout'] }),
    ['tool-timeout', 'unavailable'],
  );
  assert.deepEqual(
    reliabilitySlots({ baselineRepeats: 2, perturbedRepeats: 1 }, ['tool-timeout']),
    [{ condition: 'normal', repeat: 1 }, { condition: 'normal', repeat: 2 }, { condition: 'tool-timeout', repeat: 1 }],
  );
  const zh = createTranslator('zh');
  assert.equal(reliabilityConditionLabel('normal', 1, zh), '基准运行');
  assert.equal(reliabilityConditionLabel('normal', 2, zh), '基准复测');
  assert.equal(reliabilityConditionLabel('tool-timeout', 1, zh), '工具超时');

  assert.equal(recommendedMinTimeoutSeconds([{ id: '1' }], new Set(['1'])), undefined);
  assert.equal(recommendedMinTimeoutSeconds([
    { id: '1', values: { harborAgentTimeouts: [{ seconds: 900 }] } },
    { id: '2', values: { harborAgentTimeouts: [{ step: 's1', seconds: 4200 }] } },
  ], new Set(['1'])), 900);
  assert.equal(recommendedMinTimeoutSeconds([
    { id: '1', values: { harborAgentTimeouts: [{ seconds: 900 }] } },
    { id: '2', values: { harborAgentTimeouts: [{ step: 's1', seconds: 4200 }] } },
  ], new Set(['1', '2'])), 3600);
});
