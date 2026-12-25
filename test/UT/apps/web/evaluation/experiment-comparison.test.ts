import assert from 'node:assert/strict';
import test from 'node:test';
import {
  experimentSkillLabel, buildComparison, compareRow, comparisonCsv, comparisonLetter, comparisonSelection,
  comparisonStats, comparisonView, comparisonWarning, prepareComparisonRun, roundRecovery, outputDifference, scoreLabel,
} from '../../../../../apps/web/src/lib/modules/evaluation/experiment-comparison';
import type { Experiment, DatasetVersion, ExperimentResult } from '../../../../../apps/web/src/lib/api/modules/evaluation/evaluation';

const exact = { key: 'exact', version: '1' };
const stable = { key: 'finished', version: '2' };
const catalog = [{ ...exact, required: ['reference'] }, { ...stable, required: [] }];
const score = (caseId: string, score: number, evaluator = exact): ExperimentResult =>
  ({ evaluator, caseId, status: 'scored', score, minimum: 0, maximum: 1 });
const dataset = { id: 'orders', digest: 'd', revision: '1' };

function run(id: string, values: (number | null)[], options: {
  asset?: string; ids?: string[]; origins?: string[]; spans?: string[]; raw?: boolean; refs?: string[]; prompts?: string[]; contexts?: string[];
  extra?: boolean; results?: ExperimentResult[]; turns?: string[]; output?: string; version?: string;
} = {}) {
  const { origins, raw, extra } = options;
  const ref = { ...dataset, id: options.asset ?? dataset.id };
  const rows = values.map((_, i) => ({
    id: options.ids?.[i] ?? 'c' + i, state: 'completed' as const, input: options.prompts?.[i] ?? 'order',
    expectedOutput: options.refs?.[i] ?? 'yes', actualOutput: options.output ?? 'out', traceId: raw ? origins![i] : id + i,
  }));
  const evaluators = [{ ...exact, version: options.version ?? exact.version }, ...(extra ? [stable] : [])];
  const experiment: Experiment = { id, name: 'Run ' + id, state: 'completed', createdAt: '', plan: raw
    ? { mode: 'score_only', evaluators, evidence: rows.map((row, i) => ({
        caseId: row.id, traceId: row.traceId, executionSpanId: options.spans?.[i], revision: 'v', spanId: 's',
      })) }
    : { mode: 'execute_then_score', dataset: ref, evaluators, executionTarget: 'host' } };
  const saved = { ...ref, name: 'Orders', cases: rows.map(({ id, expectedOutput, input }, i) => ({
    id, expectedOutput, input, values: { context: options.contexts?.[i], turns: options.turns?.map(input => ({ input })) },
    traceSource: origins?.[i] && { traceId: origins[i], spanId:options.spans?.[i] },
  })) } as DatasetVersion;
  return prepareComparisonRun(experiment, rows, options.results ?? rows.flatMap(({ id }, i) => [
    ...(values[i] === null ? [] : [score(id, values[i]!, evaluators[0])]), ...(extra ? [score(id, 1, stable)] : []),
  ]), raw ? undefined : saved, catalog);
}

test('aligns rows by case ID, keeps all evaluator groups and all experiment slots, and never calls an unrelated third run a fix', () => {
  const runs = [run('a', [1, 0], { extra: true }), run('b', [0, 0], { ids: ['c1', 'c0'] }), run('c', [1, 1])];
  const table = buildComparison(runs);
  assert.equal(table.reason, undefined);
  assert.equal(table.metrics.length, 2);
  assert.equal(table.shared.length, 1);
  const { metric, columns, detailOnly } = comparisonView(table, table.metrics[1].id);
  assert.equal(metric, table.shared[0]);
  assert.deepEqual(columns, table.metrics);
  assert.deepEqual(detailOnly, [{ metric: table.metrics[1], scored: 1 }]);
  assert.deepEqual(table.rows.map(r => r.key), ['c0', 'c1']);
  assert.equal(compareRow(table.rows[0], metric).status, 'regressed');
  assert.deepEqual(compareRow(table.rows[0], metric).differences, [undefined, -100, 0]);
  assert.equal(compareRow(table.rows[1], metric).status, 'improved');
  assert.deepEqual(table.rows[0].items.map(r => r?.scores.get(table.metrics[1].id)), [100, undefined, undefined]);
  assert.deepEqual(table.rows[0].items.map(r => r?.scores.get(metric.id)), [100, 0, 100]);
});

test('allows overlap within a dataset, excludes changed input, context, expected, missing case and missing score', () => {
  const a = run('a', [1, 1, 1, 1, 1, 1], { extra: true });
  const b = run('b', [1, 1, 1, null, 0], { extra: true, prompts: ['different'], refs: ['yes', 'no'], contexts: ['', '', 'new'] });
  const table = buildComparison([a, b]);
  assert.equal(table.reason, undefined);
  assert.deepEqual(table.rows.map(r => compareRow(r, table.shared[0]).reason), ['input', 'reference', 'input', 'score', undefined, 'missing']);
  const metric = table.shared[0];
  assert.deepEqual(table.rows.map(r => comparisonWarning(compareRow(r, metric).reason)),
    ['input', 'reference', 'input', undefined, undefined, undefined]);
  assert.deepEqual(table.rows.slice(3).map(r => scoreLabel(r.items[1], metric)), ['-', '0', '-']);
  assert.equal(comparisonStats(table, metric).count, 1);
  assert.equal(comparisonStats(table, metric).values[1].regressed, 1);
  assert.equal(compareRow(table.rows[1], table.shared[1]).status, 'unchanged');
  const view = comparisonView(table, table.shared[1].id);
  assert.equal(view.metric, table.shared[1]);
  assert.deepEqual(view.columns, [table.shared[1], table.shared[0]]);
  assert.deepEqual(view.detailOnly, []);
  assert.deepEqual(comparisonStats(table, table.shared[0]).values.map(v => v.average), [100, 0]);
  assert.deepEqual(comparisonStats(table, view.metric).values.map(v => v.average), [100, 100]);
  const [header] = comparisonCsv(table, table.rows, view.metric).split('\r\n');
  assert.ok(header.indexOf('finished@2') >= 0 && header.indexOf('finished@2') < header.indexOf('exact@1'));
  assert.deepEqual(comparisonView(buildComparison([run('x', [1, null], { extra: true }),
    run('y', [null, 1], { extra: true })])).detailOnly, [{ metric: table.metrics[0], scored: 2 }]);
  assert.equal(buildComparison([run('a', [1], { turns: ['a', 'b'] }), run('b', [1], { turns: ['a', 'c'] })]).reason, 'input');
  assert.equal(buildComparison([a, run('b', [1], { ids: ['new'] })]).reason, 'noCases');
  assert.equal(buildComparison([run('a', [1]), run('b', [1], { version: '2' })]).reason, 'noMetrics');
  assert.equal(buildComparison([a, run('b', [1], { asset: 'different' })]).reason, 'dataset');
});

test('only identical complete sets of source traces may cross dataset boundaries, independent of saved IDs and order', () => {
  const raw = run('raw', [1, 0], { origins: ['x', 'y'], raw: true });
  const saved = run('saved', [0, 1], { origins: ['y', 'x'], ids: ['z', 'q'] });
  const copy = run('copy', [1, 0], { origins: ['x', 'y'], asset: 'second' });
  const table = buildComparison([raw, saved, copy]);
  assert.equal(table.reason, undefined);
  assert.equal(table.byTrace, true);
  assert.equal(table.rows[0].items[1]?.id, 'q');
  assert.equal(buildComparison([saved, copy]).byTrace, true);
  for (const origins of [['x'], ['y', 'x', 'z'], ['x', 'x'], ['y', 'z'], ['x', '']]) {
    assert.ok(buildComparison([raw, run('other', origins.map(() => 1), { origins })]).reason);
  }
  assert.ok(buildComparison([raw, run('a', [1, 0])]).reason);
});

test('keeps the selected baseline first across pages, supports more than three, and recomputes against the new baseline', () => {
  const ids = Array.from({ length: 11 }, (_, i) => String(i));
  assert.deepEqual(comparisonSelection(ids, '5'), ['5', ...ids.filter(id => id !== '5')]);
  assert.deepEqual(comparisonSelection(['x', 'x', 'y'], 'z'), ['x', 'y']);
  const table = buildComparison(comparisonSelection(ids, '5').map(id => run(id, [id === '5' ? 0 : 1])));
  assert.equal(table.rows[0].items.length, 11);
  assert.equal(compareRow(table.rows[0], table.shared[0]).status, 'improved');
  assert.equal(comparisonLetter(26), 'AA');
});

test('uses effective human scores on a common scale and exports missing values without spreadsheet formula injection', () => {
  const results = [{ ...score('c0', 0), humanScore: 87 }];
  const table = buildComparison([run('a', [1], { prompts: ['=1+1'], results, extra: true }), run('b', [1], { prompts: ['=1+1'], output: 'changed' })]);
  assert.equal(table.rows[0].items[0]?.scores.get(table.shared[0].id), 87);
  const csv = comparisonCsv(table, table.rows, table.shared[0]);
  assert.ok(csv.includes("'=1+1"));
  assert.ok(csv.includes('"-"'));
  assert.ok(csv.includes('finished') && csv.includes('87'));
  assert.ok(csv.includes('"changed"'));
});

import { createComparisonReader } from '../../../../../apps/web/src/lib/api/modules/evaluation/experiment-comparison';

test('loads all published pages, preserves human overrides and shares the pinned dataset across two runs', async () => {
  let datasets = 0;
  const paths: string[] = [];
  const reader = createComparisonReader('demo', new AbortController().signal, async input => {
    const path = String(input);
    paths.push(path);
    if (path.includes('/datasets/')) {
      datasets++;
      assert.ok(path.endsWith('/orders?revision=1'));
      return Response.json({ ...dataset, name: 'Orders', cases: [] });
    }
    if (path.includes('/evaluators')) return Response.json({ items: catalog });
    const id = path.includes('cursor=next') ? 'two' : 'one';
    return Response.json({ cases: [{ id, input: id }], results: [{ ...score(id, 1), humanScore: id === 'two' ? 23 : null }],
      nextCursor: id === 'one' ? 'next' : undefined, caseTotal: 2 });
  });
  const rows = await Promise.all(['a', 'b'].map(id => reader.load(run(id, [1, 1]).experiment)));
  assert.equal(rows[0].cases.length, 2);
  assert.equal(rows[1].cases[1].scores.get(rows[0].metrics[0].id), 23);
  assert.equal(datasets, 1);
  assert.equal(paths.filter(path => path.includes('cursor=next')).length, 2);
});

test('benchmark results retain official and additional scores using the dataset case identity', async () => {
  const experiment: Experiment = { ...run('benchmark', [1]).experiment, plan: { mode: 'benchmark', dataset, adapterKey: 'harbor',
    evaluatorKey: 'official', caseIds: ['A'], platform: 'cli', agent: 'code', clientId: 'host', model: 'x', concurrency: 1,
    additionalEvaluators: [stable] } };
  const reader = createComparisonReader('demo', new AbortController().signal, async input => {
    const path = String(input);
    if (path.includes('/evaluators')) return Response.json({ items: catalog });
    if (path.endsWith('/report')) return Response.json({ experiment, results: [
      { ...score('exec', 77, { key: 'official', version: '1' }), maximum: 100 }, score('exec', 0, stable)] });
    if (path.includes('/datasets/')) return Response.json({ ...dataset, name: 'Suite', cases: [] });
    return Response.json({ cases: [{ caseId: 'exec', datasetCaseId: 'A', instruction: 'do', execution: { traceId: 'trace' } }],
      pagination: { total: 1 } });
  });
  const data = await reader.load(experiment);
  assert.equal(data.cases[0].key, 'A');
  assert.equal(data.cases[0].traceId, 'trace');
  assert.deepEqual([...data.cases[0].scores.values()], [77, 0]);
});

test('different child executions of a trace cannot be substituted for each other when comparing saved and raw results', () => {
  const original = run('raw', [1, 0], { origins:['x','x'], spans:['a','b'], raw:true });
  const saved = run('saved',[0,1],{origins:['x','x'], spans:['b','a']});
  const table = buildComparison([original,saved]);
  assert.equal(table.reason, undefined);
  assert.equal(table.rows[0].items[1]?.id,'c1');
  const third = run('other',[1,1],{origins:['x','x'], spans:['a','c']});
  assert.ok(buildComparison([original,third]).reason);
});

test('draft labels distinguish parallel optimization tasks and retain the draft identity after a rerun', () => {
  const skill = {name:'orders',version:2,preset:'use-case' as const};
  const optimization = { taskId:'candidate-12345678', round:1, maxRounds:3, sourceExperimentId:'x' };
  assert.equal(experimentSkillLabel({}),undefined);
  assert.equal(experimentSkillLabel({skill}),'orders · v2');
  assert.equal(experimentSkillLabel({skill,optimization}),'orders · v2.1 · #12345678');
  assert.equal(experimentSkillLabel({skill:{...skill, draft:optimization}}),'orders · v2.1 · #12345678');
});

test('only compares real rounds of one task against their original source and counts recovered cases by round number', () => {
  const base = run('a', [1, 1, 1]);
  const last = run('c', [1, 0, null]);
  const prior = run('b', [0, 0, 0]);
  const recovery = () => roundRecovery(buildComparison([base, last, prior]), base.metrics[0]);
  assert.equal(recovery(), undefined);
  const origin = { taskId: 'task', round: 1, maxRounds: 3, sourceExperimentId: 'a' };
  prior.experiment.optimization = origin;
  last.experiment.optimization = { ...origin, round: 3 };
  assert.equal(roundRecovery(buildComparison([base, prior]), base.metrics[0]), undefined);
  assert.deepEqual(recovery(), { prior: 2, latest: 1, lost: ['c0', 'c1'], restored: ['c0'] });
  last.experiment.optimization = { ...origin, round: 2, taskId: 'other' };
  assert.equal(recovery(), undefined);
  last.experiment.optimization = { ...origin, round: 2, sourceExperimentId: 'other' };
  assert.equal(recovery(), undefined);
  last.experiment.optimization = origin;
  assert.equal(recovery(), undefined);
});

test('comparison highlights only the changed span, including insertions, deletions and Unicode', () => {
  assert.deepEqual(outputDifference('包裹已发货', '包裹尚未发货'), { before:'包裹', removed:'已', added:'尚未', after:'发货' });
  assert.deepEqual(outputDifference('订单🚀', '订单🚗'), { before:'订单', removed:'🚀', added:'🚗', after:'' });
  assert.deepEqual(outputDifference('OK', 'OK!'), { before:'OK', removed:'', added:'!', after:'' });
  assert.deepEqual(outputDifference('已取消', ''), { before:'', removed:'已取消', added:'', after:'' });
  assert.equal(outputDifference('是', '是'), undefined);
});

test('keeps the selected execution span when drilling into a subagent score', () => {
  const raw = run('a', [1], { raw:true, origins:['trace'], spans:['child'] });
  assert.equal(raw.cases[0].executionSpanId, 'child');
});

test('recovery covers earlier distinct regressions and counts repeated losses only once, even when columns are reordered', () => {
  const base = run('source', [1, 1, 1, 1]);
  const rounds = [[0, 1, 1, 0], [1, 0, 1, 0], [1, 0, 0, 1]].map((scores, i) => {
    const result = run('round-' + (i + 1), scores);
    result.experiment.optimization = { taskId: 'task', round: i + 1, maxRounds: 3, sourceExperimentId: 'source' };
    return result;
  });
  const table = buildComparison([base, rounds[2], rounds[0], rounds[1]]);
  assert.deepEqual(roundRecovery(table, base.metrics[0]), {
    prior: undefined, latest: 1, lost: ['c0', 'c1', 'c3'], restored: ['c0', 'c3'],
  });
});

test('a disabled Skill has an explicit label, distinct from a loaded version or the normal host configuration', () => {
  const skill = { name: 'orders', version: 2, preset: 'use-case' as const };
  assert.equal(experimentSkillLabel({ skill: { ...skill, disabled: true } }, '未启用'), 'orders · 未启用');
  assert.equal(experimentSkillLabel({ skill }, '未启用'), 'orders · v2');
  assert.equal(experimentSkillLabel({}, '未启用'), undefined);
});

test('benchmark artifact verdicts describe scoring evidence and keep pinned questions when the report omits instructions', async () => {
  const experiment: Experiment = { ...run('benchmark', [1]).experiment, plan: { mode: 'benchmark', dataset, adapterKey: 'delivery',
    evaluatorKey: 'official', caseIds: ['c1'], platform: 'cli', agent: 'code', clientId: 'host', model: 'x', concurrency: 1 } };
  const reader = createComparisonReader('demo', new AbortController().signal, async input => {
    const path = String(input);
    if (path.includes('/evaluators')) return Response.json({ items: [] });
    if (path.endsWith('/report')) return Response.json({ experiment, results: [score('c1', 1, { key: 'official', version: '1' })] });
    if (path.includes('/datasets/')) return Response.json({ ...dataset, name: 'Suite',
      cases: [{ id: 'c1', externalCaseId: 'deliver', input: 'Ship the parcel', values: {} }] });
    return Response.json({ cases: [{ caseId: 'c1', externalCaseId: 'deliver', summary: 'Artifact matched', execution: {} }],
      pagination: { total: 1 } });
  });
  const data = await reader.load(experiment);
  assert.equal(data.cases[0].input, 'Ship the parcel');
  assert.equal(data.cases[0].output, undefined);
  assert.equal(data.cases[0].results.get(data.metrics[0].id)?.evidence?.summary, 'Artifact matched');
});
