import { pairedTeamMatrix, teamAssetHint, availableTeams, experimentTeamCapacity, validateTeamChecks, teamCheckList, teamComparisonIds, compareTeamReports, teamRetestDrafts, teamReviewCalls, teamReviewChecks, teamScoreSummary } from '../../../../../apps/web/src/lib/modules/evaluation/experiment-score';
import type { ExperimentReport } from '../../../../../apps/web/src/lib/api/modules/evaluation/evaluation';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ExperimentPlan, ExperimentResult } from '../../../../../apps/web/src/lib/api/modules/evaluation/evaluation';
import { evaluatorScoreSummary } from '../../../../../apps/web/src/lib/modules/evaluation/experiment-score';
import { readExperimentCase, readExperimentDatasetVersion } from '../../../../../apps/web/src/lib/api/modules/evaluation/evaluation-details';

test('the experiment picker loads the selected published revision with its own cases and digest', async () => {
  const calls: string[] = [];
  const transport: typeof fetch = async url => {
    calls.push(String(url));
    const revision = new URL(String(url), 'http://example.test').searchParams.get('revision');
    return Response.json({ id: 'orders', itemsView: true, revisions: ['5', '2'], revision,
      digest: 'digest-' + revision, cases: [{ id: 'order-' + revision, values: {} }] });
  };
  const latest = await readExperimentDatasetVersion('p', 'orders', '5', undefined, transport);
  assert.deepEqual(latest.revisions, ['5', '2']);
  const previous = await readExperimentDatasetVersion('p', 'orders', '2', undefined, transport);
  assert.equal(previous.digest, 'digest-2');
  assert.equal(previous.cases[0].id, 'order-2');
  assert.deepEqual(calls, [
    '/v1/projects/p/evaluation/datasets/orders?view=items&revision=5',
    '/v1/projects/p/evaluation/datasets/orders?view=items&revision=2',
  ]);
  await assert.rejects(readExperimentDatasetVersion('p', 'orders', '2', undefined,
    async () => Response.json(latest)), /WEB_CASE_DATASET_MISMATCH/);
});

test('the experiment picker fetches full trajectories from the same revision and rejects a mismatched digest', async () => {
  const asset = { id: 'orders', revision: '2', digest: 'd2' };
  const preview = { ...asset, revisions: ['5', '2'], itemsView: true, cases: [{ id: 'a', values: { trace: '…' } }] };
  const complete = { ...asset, cases: [{ id: 'a', values: { trace: 'complete' } }] };
  const transport: typeof fetch = async url => Response.json(String(url).endsWith('orders?revision=2') ? complete : preview);
  const dataset = await readExperimentDatasetVersion('p', 'orders', undefined, undefined, transport);
  assert.deepEqual(dataset.revisions, preview.revisions);
  assert.deepEqual(dataset.cases, complete.cases);
  complete.digest = 'wrong';
  await assert.rejects(readExperimentDatasetVersion('p', 'orders', undefined, undefined, transport), /WEB_CASE_DATASET_MISMATCH/);
});

test('the case reader uses the recorded dataset version and keeps only the requested case results', async () => {
  const calls: string[] = [];
  const dataset = { id: 'dataset', revision: '2', digest: 'sha256:1' };
  const other = { caseId: 'b' };
  const result = { caseId: 'a', traceId: 'archive' };
  const evidence = { caseId: 'a', traceId: 'pinned', revision: 'original', spanId: 'span-a' };
  const report = {
    experiment: { name: 'Experiment', state: 'completed', plan: { dataset, mode: 'score_only', evidence: [evidence] } },
    results: [other, result],
  };
  const testCase = { id: 'a', input: 'question', expectedOutput: 'answer' };
  const transport: typeof fetch = async url => {
    calls.push(String(url));
    return Response.json(calls.length === 1 ? report : { ...dataset, cases: [{ id: 'b' }, testCase] });
  };

  const detail = await readExperimentCase('project', 'experiment', 'a', undefined, transport);
  assert.equal(detail.item.input, 'question');
  assert.deepEqual(detail.results, [result]);
  assert.deepEqual(detail.selectedTrace, evidence);
  assert.deepEqual(calls, [
    '/v1/projects/project/evaluation/experiments/experiment/report',
    '/v1/projects/project/evaluation/datasets/dataset?revision=2',
  ]);
});

test('the case reader rejects a dataset different from the one used for evaluation', async () => {
  const dataset = { id: 'dataset', revision: '2', digest: 'sha256:original' };
  const transport: typeof fetch = async url => Response.json(String(url).endsWith('/report')
    ? { experiment: { plan: { dataset } }, results: [] }
    : { ...dataset, digest: 'sha256:different', cases: [] });

  await assert.rejects(() => readExperimentCase('project', 'experiment', 'a', undefined, transport),
    /WEB_CASE_DATASET_MISMATCH/);
});

test('the case reader rejects an unselected case in a score-only experiment', async () => {
  const dataset = { id: 'dataset', revision: '2', digest: 'sha256:original' };
  const transport: typeof fetch = async url => Response.json(String(url).endsWith('/report')
    ? { experiment: { plan: { dataset, mode: 'score_only', evidence: [] } }, results: [] }
    : { ...dataset, cases: [{ id: 'unselected' }] });

  await assert.rejects(() => readExperimentCase('project', 'experiment', 'unselected', undefined, transport),
    /WEB_EXPERIMENT_CASE_NOT_FOUND/);
});

test('the case reader opens a saved failure before Trace evidence is available', async () => {
  const dataset = { id: 'dataset', revision: '1', digest: 'sha256:failed' };
  const testCase = { id: 'failure', input: 'missing archive', expectedOutput: '' };
  const transport: typeof fetch = async url => Response.json(String(url).endsWith('/report')
    ? { experiment: { plan: { dataset, mode: 'score_only', evidence: [] } }, results: [] }
    : { ...dataset, cases: [testCase] });

  const row = { ...testCase, state: 'failed' as const };
  const detail = await readExperimentCase('project', 'experiment', testCase.id, undefined, transport, Promise.resolve(row));
  assert.equal(detail.item.input, testCase.input);
  assert.equal(detail.selectedTrace, undefined);
  await assert.rejects(() => readExperimentCase('project', 'experiment', testCase.id, undefined,
    transport, Promise.resolve({ ...row, state: 'completed' })), /WEB_EXPERIMENT_CASE_NOT_FOUND/);
});

test('the case reader uses pinned Trace evidence when the experiment has no dataset', async () => {
  const evidence = { caseId: 'a', traceId: 'pinned', revision: 'original', spanId: 'span-a', referenceOutput: 'answer' };
  const result = { caseId: 'a', traceId: 'pinned' };
  const transport: typeof fetch = async url => {
    assert.match(String(url), /\/report$/);
    return Response.json({
      experiment: { plan: { mode: 'score_only', evidence: [evidence] } },
      results: [{ caseId: 'b' }, result],
    });
  };

  const detail = await readExperimentCase('project', 'experiment', 'a', undefined, transport);
  assert.equal(detail.item.expectedOutput, 'answer');
  assert.deepEqual(detail.selectedTrace, evidence);
  assert.deepEqual(detail.results, [result]);
  await assert.rejects(() => readExperimentCase('project', 'experiment', 'b', undefined, transport), /WEB_EXPERIMENT_CASE_NOT_FOUND/);
});

test('a paired case uses the server-generated pair even when the comparison has a dataset', async () => {
  const evidence = { caseId: 'pair:a', traceId: 'trace-a', revision: 'r1', spanId: 'span-a',
    comparisonCaseId: 'pair', comparisonSide: 'a' };
  const plan = { mode: 'score_only', evidence: [evidence], dataset: { id: 'dataset', revision: '1', digest: 'sha256:1' },
    comparison: { agentName: 'build', modelA: 'A', modelB: 'B' },
    comparisonPairs: [{ id: 'pair', input: 'Question', status: 'paired', caseA: 'pair:a', caseB: 'pair:b' }] };
  const transport: typeof fetch = async url => {
    assert.match(String(url), /\/report$/);
    return Response.json({ experiment: { plan }, results: [{ caseId: 'pair:a', score: 100 }] });
  };
  const detail = await readExperimentCase('project', 'experiment', 'pair:a', undefined, transport);
  assert.equal(detail.item.input, 'Question');
  assert.equal(detail.selectedTrace?.comparisonSide, 'a');
  assert.equal(detail.results.length, 1);
});

test('team report comparison pairs cases by ID, rejects unrelated runs and preserves missing evidence', () => {
  const enterprise = 'jiuwen-ee-' + 'a'.repeat(32);
  assert.equal(teamAssetHint('build', { agent: 'build' }, 0, false, false), 'team.enterpriseRequired');
  assert.equal(teamAssetHint(enterprise, undefined, 0, false, true), 'team.loadingDevices');
  assert.equal(teamAssetHint(enterprise, undefined, 0, true, true), 'team.devicesFailed');
  assert.equal(teamAssetHint(enterprise, undefined, 0, false, false), 'team.deviceRequired');
  assert.equal(teamAssetHint(enterprise, { agent: enterprise }, 0, false, false), 'team.unavailable');
  assert.equal(teamAssetHint(enterprise, { agent: enterprise }, 3, false, false), 'team.hint');
  const device = { agent: enterprise };
  assert.equal(teamAssetHint(enterprise, device, 0, false, false, { state: 'failed' }), 'team.syncFailed');
  assert.equal(teamAssetHint(enterprise, device, 0, false, false, { state: 'ready', observedAt: 20 }), 'team.catalogEmpty');
  assert.equal(teamAssetHint(enterprise, device, 0, false, false, { state: 'ready', observedAt: 20, total: 70 }), 'team.syncFailed');
  assert.equal(teamAssetHint(enterprise, device, 1, false, false, { state: 'cached', observedAt: 20 }), 'team.cached');
  assert.equal(teamAssetHint(enterprise, device, 1, false, false, { state: 'ready', observedAt: 20 }), 'team.hint');
  const quota = { used: 4, limit: 5, observedAt: 20000 };
  assert.equal(availableTeams(quota, 20001), 1);
  assert.equal(availableTeams({ ...quota, used: 6 }, 20002), 0);
  assert.equal(availableTeams(quota, 150000), undefined);
  assert.equal(availableTeams(quota, 0), undefined);
  const full = { ...quota, used: 5 };
  assert.deepEqual(experimentTeamCapacity(full, 0, 20001), { required: undefined, seats: 0, shortage: 1 });
  assert.deepEqual(experimentTeamCapacity(full, 1, 20001), { required: 1, seats: 0, shortage: 1 });
  assert.deepEqual(experimentTeamCapacity(quota, 0, 20001), { required: undefined, seats: 1, shortage: 0 });
  assert.deepEqual(experimentTeamCapacity(quota, 3, 20001), { required: 3, seats: 1, shortage: 2 });
  assert.deepEqual(experimentTeamCapacity(quota, 1, 20001), { required: 1, seats: 1, shortage: 0 });
  assert.deepEqual(experimentTeamCapacity({ ...quota, used: 1 }, 1, 20001), { required: 1, seats: 4, shortage: 0 });
  for (const stale of [full, undefined]) {
    assert.deepEqual(experimentTeamCapacity(stale, 1, 150000), { required: 1, seats: undefined, shortage: 0 });
  }
  assert.equal(teamCheckList('{}'), undefined);
  assert.equal(teamCheckList('invalid'), undefined);
  const check = { member: 'auditor', skill: 'audit', label: 'Review' };
  assert.deepEqual(teamCheckList(JSON.stringify({ teamChecks: [check] })), [check]);
  const merge = { member: 'leader', tool: 'delivery', label: 'merge', validIds: { mergeFrom: [1], exclude: [] } };
  const receipt = { member: 'auditor', tool: 'send_message', label: 'receipt' };
  for (const source of [check, receipt]) {
    assert.deepEqual(validateTeamChecks({ teamChecks: [source, merge] }), { check: 2, reference: 1 });
  }
  const handoff = { ...receipt, validIds: { expected: [] } };
  assert.deepEqual(teamCheckList({ teamChecks: [handoff, merge] }), [handoff, merge]);
  assert.equal(teamCheckList({ teamChecks: [merge, handoff] }), undefined);
  const scoped = { ...check, taskId: 'dispatch-1' };
  assert.deepEqual(teamCheckList({ teamChecks: [scoped] }), [scoped]);
  for (const taskId of ['', ' ', ' padded', 'a'.repeat(161), null, 1, {}]) {
    assert.equal(teamCheckList({ teamChecks: [{ ...check, taskId }] }), undefined);
  }
  assert.equal(teamCheckList({ teamChecks: [{ ...check, tool: 'ambiguous' }] }), undefined);
  assert.deepEqual(teamComparisonIds('id-1，id-2 id-1', 'base'), ['id-1', 'id-2']);
  for (const value of ['', 'base', '../x', 'a,b,c,d,e,f,g', 'https://example.com']) {
    assert.equal(teamComparisonIds(value, 'base'), undefined);
  }
  const evaluator = { key: 'preset-team-valid-ids', version: '1.0.0' };
  const run = (id: string, model = 'flash'): ExperimentReport => ({
    experiment: { id, createdAt: '2026-01-01', name: id, state: 'completed', plan: {
      mode: 'device_execute_then_score', deviceSelection: { clientId: 'device', platform: 'openjiuwen', agent: 'jiuwenswarm-enterprise', model },
      dataset: { id: 'mail', revision: '1', digest: 'd' }, executionTarget: 'registered-device',
      collaboration: { mode: 'team', assetRef: { name: 'mail', kind: 'swarm_skill' } }, evaluators: [evaluator],
    } },
    job: { id, totalCases: 2, completedCases: 2, state: 'completed' },
    results: [{ caseId: 'M374', traceId: id + 'a', evaluator, status: 'scored', score: id === 'base' ? 57.1 : 75, minimum: 0, maximum: 100 },
      { caseId: 'M375', traceId: id + 'b', evaluator, status: 'unscored', reason: 'unknown' }],
  });
  const before = run('base');
  const after = run('candidate');
  after.results.reverse();
  const rows = compareTeamReports(before, after);
  assert.deepEqual(rows?.map(row => row.delta?.toFixed(1)), ['17.9', undefined]);
  assert.equal(compareTeamReports(before, run('candidate', 'other')), undefined);
  assert.equal(compareTeamReports(before, before), undefined);
  assert.deepEqual(teamScoreSummary(rows!), [{ evaluator, mean: undefined, pairs: 1, total: 2, regressions: [] }]);
  const available = ['mail', 'pagination', 'case', 'batch', 'all'].map(name => ({ name, kind: 'swarm_skill' as const }));
  assert.equal(teamRetestDrafts(before, available, [available[1]])?.length, 2);
  assert.equal(teamRetestDrafts(before, available, [available[0]]), undefined);
  assert.equal(teamRetestDrafts(before, available.slice(1), [available[1]]), undefined);
  assert.equal(teamRetestDrafts(before, available, available.slice(1, 4)), undefined);
  const matrix = teamRetestDrafts(before, available, available.slice(1, 4), available[4]);
  assert.deepEqual(matrix?.map(draft => draft.plan.mode === 'device_execute_then_score' &&
    draft.plan.collaboration?.assetRef.name), available.map(a => a.name));
  assert.equal(JSON.stringify(matrix![0].plan.dataset), JSON.stringify(before.experiment.plan.dataset));
  assert.deepEqual(teamScoreSummary([{ ...rows![0], delta: -2 }, { ...rows![1], delta: 3 }]),
    [{ evaluator, mean: 0.5, pairs: 2, total: 2, regressions: ['M374'] }]);
  const drafts = teamRetestDrafts(before, available, [available[1]], undefined, 3)!;
  assert.equal(drafts.length, 6);
  const repeats = drafts.map(({ plan }, i) => {
    const report = run('round' + i);
    report.experiment.plan = plan;
    report.results = report.results.slice(0, 1).map(row => ({ ...row, status: 'scored' as const, minimum: 0, maximum: 100,
      score: 50 + i * 5, evidence: i === 5 ? { formatViolation: true } : undefined }));
    report.job!.totalCases = report.job!.completedCases = 1;
    return report;
  });
  const groups = pairedTeamMatrix(repeats, 3);
  assert.equal(groups?.length, 1);
  assert.equal(groups![0].pairs[2].rejectedIds, true);
  assert.equal(teamScoreSummary(groups![0].pairs)[0].mean, 15);
  const checked = run('review');
  const traceId = 'a'.repeat(32), spanId = 'b'.repeat(16);
  const event = { traceId, spanId, check: { skill: 'collect' }, subjectId: 'collector', output: 'private' };
  checked.results = [{ ...checked.results[0], traceId, evaluator: { key: 'preset-team-checks', version: '1.0.0' },
    evidence: { points: [{ score: 100, evidence: { json: event } },
      { score: 100, evidence: { json: { ...event, traceId: 'f'.repeat(32) } } }] } }];
  assert.deepEqual(teamReviewCalls(checked), [{ caseId: 'M374', run: 'review', member: 'collector', skill: 'collect',
    traceId, spanId, passed: true }]);
  const review = teamReviewChecks(groups![0].pairs);
  assert.equal(review.meetsScoreCriteria, false);
  assert.deepEqual(review.violations, ['M374']);
  const valid = groups![0].pairs.map(r => ({ ...r, rejectedIds: false, delta: 1 }));
  assert.equal(teamReviewChecks(valid).meetsScoreCriteria, true);
  for (const change of [{ delta: 0 }, { delta: undefined }, { incomplete: true }, { lostCheck: true }]) {
    assert.equal(teamReviewChecks(valid.map(r => ({ ...r, ...change }))).meetsScoreCriteria, false);
  }
  assert.equal(teamReviewChecks([{ ...valid[0], delta: 6 }, { ...valid[1], delta: -1 }]).meetsScoreCriteria, false);
  assert.equal(pairedTeamMatrix(repeats.slice(1), 3), undefined);
  assert.equal(pairedTeamMatrix([...repeats.slice(0, 5), repeats[3]], 3), undefined);
  repeats[5].results[0].traceId = repeats[4].results[0].traceId;
  assert.equal(pairedTeamMatrix(repeats, 3), undefined);
  assert.equal(teamComparisonIds('a,b,c,d', 'base', 3), undefined);
  assert.equal(teamComparisonIds('a,b,c,d,e', 'base', 3)?.length, 5);
  after.results.pop();
  assert.equal(compareTeamReports(before, after), undefined);
});

test('experiment detail keeps unscored columns, separates versions and averages only final scores including zero', () => {
  const v1 = { key: 'match', version: '1' };
  const v2 = { key: 'match', version: '2' };
  const missing = { key: 'latency', version: '1' };
  const plan: ExperimentPlan = { mode: 'score_only', evidence: [], evaluators: [v2, missing, v1] };
  const result = { caseId: 'a', status: 'scored', score: 3, minimum: 1, maximum: 5, evaluator: v1 } as const;
  const rows: (ExperimentResult & { provisional?: true })[] = [
    result, { ...result, caseId: 'b', humanScore: 0 }, { ...result, caseId: 'c', provisional: true },
    { ...result, caseId: 'b', evaluator: v2, humanScore: 80 },
    { caseId: 'a', evaluator: v2, status: 'unscored', reason: 'timeout' },
    { ...result, evaluator: { key: 'custom-test', version: '1' }, evidence: { evaluatorName: 'Order accuracy' } },
  ];
  const { columns, byCase } = evaluatorScoreSummary(plan, rows);
  assert.deepEqual(columns.map(c => [c.key, c.version, c.average, c.count]), [
    ['match', '2', 80, 1], ['latency', '1', undefined, 0], ['match', '1', 25, 2], ['custom-test', '1', 50, 1],
  ]);
  assert.equal(columns[3].name, 'Order accuracy');
  assert.equal(byCase.has('c'), false);
  assert.deepEqual(byCase.get('a'), [rows[0], rows[4], rows[5]]);
  assert.deepEqual(byCase.get('b'), [rows[1], rows[3]]);
  assert.deepEqual(evaluatorScoreSummary(plan, []).columns.map(c => c.count), [0, 0, 0]);
});

test('benchmark detail keeps the official column first and extra metrics separate even when only extras scored', () => {
  const extra = { key: 'custom', version: '1' };
  const plan: ExperimentPlan = {
    mode: 'benchmark', dataset: { id: 'd', revision: '1', digest: 'sha256:1' }, adapterKey: 'native',
    evaluatorKey: 'artifact-match', additionalEvaluators: [extra], caseIds: ['one'], clientId: 'device',
    agent: 'build', platform: 'opencode', model: 'model', concurrency: 1,
  };
  const { columns } = evaluatorScoreSummary(plan, [
    { caseId: 'one', status: 'scored', score: 1, minimum: 0, maximum: 1, evaluator: extra },
  ]);
  assert.deepEqual(columns.map(c => [c.key, c.average, c.count]), [['artifact-match', undefined, 0], ['custom', 100, 1]]);
});
