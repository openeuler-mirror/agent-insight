import { traceCaseSourceKey } from '../../api/modules/evaluation/dataset-backflow';
import type { DatasetVersion, EvaluatorDescriptor, EvaluatorRef, Experiment, ExperimentResult } from '../../api/modules/evaluation/evaluation';
import type { ExperimentCaseRow } from '../../api/modules/evaluation/experiment-management';
import { readConversationPreview } from './dataset-presentation';
import { effectiveExperimentScore, indexExperimentResults, metricId } from './experiment-score';

type Exclusion = 'duplicate' | 'missing' | 'input' | 'reference' | 'score';
export type ComparisonIssue = Exclusion | 'noCases' | 'noMetrics' | 'noOverlap' | 'dataset' | 'traces' | 'incompleteTraces';
export type ComparisonStatus = 'regressed' | 'improved' | 'unchanged' | 'excluded';

export interface ComparisonMetric extends EvaluatorRef {
  id: string;
  name: string;
  reference: boolean;
}

export interface ComparisonCase {
  id: string;
  key: string;
  input: string;
  inputKey: string;
  turns: string[];
  context: string;
  reference: string;
  referenceKey: string;
  output?: string;
  sourceTrace?: string;
  traceId?: string;
  executionSpanId?: string;
  scores: Map<string, number>;
  results: Map<string, ExperimentResult>;
}

export interface ComparisonRun {
  experiment: Experiment;
  datasetId?: string;
  datasetName?: string;
  traceSignature?: string;
  metrics: ComparisonMetric[];
  cases: ComparisonCase[];
}

export interface ComparisonRow {
  key: string;
  items: (ComparisonCase | undefined)[];
  issue?: Exclusion;
}

export interface Comparison {
  runs: ComparisonRun[];
  byTrace: boolean;
  metrics: ComparisonMetric[];
  shared: ComparisonMetric[];
  rows: ComparisonRow[];
  reason?: ComparisonIssue;
}

export function experimentSkillLabel({ skill, optimization }: Pick<Experiment, 'skill' | 'optimization'>, disabled = 'Off') {
  if (!skill) return;
  if (skill.disabled) return skill.name + ' · ' + disabled;
  const draft = optimization ?? skill.draft;
  const base = skill.name + ' · v' + skill.version;
  return draft ? base + '.' + draft.round + ' · #' + draft.taskId.slice(-8) : base;
}

export function comparisonSelection(ids: readonly string[], baseline?: string) {
  const unique = new Set(ids);
  return baseline && unique.delete(baseline) ? [baseline, ...unique] : [...unique];
}

export function comparisonLetter(index: number): string {
  return (index >= 26 ? comparisonLetter(Math.floor(index / 26) - 1) : '') + String.fromCharCode(65 + index % 26);
}

function asText(value: unknown): string {
  return value == null ? '' : typeof value === 'string' ? value : JSON.stringify(value);
}

export function prepareComparisonRun(
  experiment: Experiment, rows: readonly ExperimentCaseRow[], results: readonly ExperimentResult[],
  dataset: DatasetVersion | undefined, catalog: readonly EvaluatorDescriptor[],
): ComparisonRun {
  const { plan } = experiment;
  const raw = plan.mode === 'score_only';
  const evidence = new Map(raw ? plan.evidence.map(record => [record.caseId, record]) : []);
  const records = new Map(dataset?.cases.map(item => [item.id, item]));
  const { grouped, refs } = indexExperimentResults(plan, results);
  const metrics = [...refs].map(([id, ref]) => {
    const descriptor = catalog.find(item => metricId(item) === id);
    return { ...ref, id, name: descriptor?.name || ref.key,
      reference: ref.key === 'preset-skill-trigger' || ref.key === 'skill-trigger-analyzer' || (descriptor ? descriptor.required.includes('reference') : plan.mode !== 'benchmark') };
  });
  const cases = rows.map(row => {
    const record = records.get(row.datasetCaseId ?? row.id);
    const detail = grouped.get(row.id) ?? new Map<string, ExperimentResult>();
    const scores = new Map<string, number>();
    for (const [id, result] of detail) {
      const value = effectiveExperimentScore(result);
      if (value !== undefined && Number.isFinite(value)) scores.set(id, value);
    }
    const binding = evidence.get(row.id);
    const source = raw ? { traceId: binding?.traceId ?? row.traceId, spanId: binding?.executionSpanId ?? row.executionSpanId } : record?.traceSource;
    const values = record?.values;
    const dialogue = readConversationPreview(values?.turns);
    const turns = dialogue?.map(turn => turn.input) ?? [row.input];
    const context = asText(values?.context);
    const reference = row.expectedOutput ?? record?.expectedOutput ?? '';
    const output = row.actualOutput ?? [...detail.values()].find(result => result.actualOutput !== undefined)?.actualOutput;
    return {
      id: row.id, key: row.datasetCaseId ?? row.id, input: row.input, context, turns, reference, output,
      inputKey: JSON.stringify([turns, context, values?.fault_injection_type]),
      referenceKey: JSON.stringify([reference, dialogue?.map(turn => turn.expectedOutput), values?.should_trigger]),
      sourceTrace: source?.traceId ? traceCaseSourceKey({ traceId: source.traceId, spanId: source.spanId }) : undefined,
      executionSpanId: row.executionSpanId ?? binding?.executionSpanId,
      traceId: row.traceId ?? binding?.traceId ?? [...detail.values()].find(result => result.traceId)?.traceId,
      scores, results: detail,
    };
  });
  const traces = cases.map(item => item.sourceTrace);
  const traceSignature = traces.length && traces.every(Boolean) && new Set(traces).size === traces.length
    ? JSON.stringify(traces.sort()) : undefined;
  return { experiment, metrics, cases, traceSignature, datasetId: raw ? undefined : plan.dataset.id, datasetName: dataset?.name };
}

function different(values: readonly unknown[]) {
  return values.some(value => value !== values[0]);
}

export function comparisonIssue(row: ComparisonRow, metric: ComparisonMetric): Exclusion | undefined {
  if (row.issue) return row.issue;
  if (metric.reference && different(row.items.map(item => item?.referenceKey))) return 'reference';
  if (row.items.some(item => !item?.scores.has(metric.id))) return 'score';
}

// A dash in the experiment's own cell already identifies missing data.
export function comparisonWarning(issue: Exclusion | undefined) {
  return issue === 'missing' || issue === 'score' ? undefined : issue;
}

export function buildComparison(runs: ComparisonRun[]): Comparison {
  const first = runs[0];
  const metrics = [...new Map(runs.flatMap(run => run.metrics.map(item => [item.id, item] as const))).values()];
  const comparison: Comparison = { runs, byTrace: false, metrics, shared: [], rows: [] };
  const fail = (reason: ComparisonIssue) => ({ ...comparison, reason });
  if (!first) return fail('noCases');
  if (!first.datasetId || !runs.every(run => run.datasetId === first.datasetId)) {
    if (!first.traceSignature || !runs.every(run => run.traceSignature === first.traceSignature)) {
      if (runs.some(run => run.datasetId && !run.cases.some(item => item.sourceTrace))) return fail('dataset');
      return fail(runs.every(run => run.traceSignature) ? 'traces' : 'incompleteTraces');
    }
    comparison.byTrace = true;
  }
  const common = metrics.filter(metric => runs.every(run => run.metrics.some(item => item.id === metric.id)));
  if (!common.length) return fail('noMetrics');
  const align = new Map<string, ComparisonRow>();
  runs.forEach((run, index) => {
    for (const item of run.cases) {
      const key = comparison.byTrace ? item.sourceTrace! : item.key;
      let row = align.get(key);
      if (!row) {
        row = { key, items: Array(runs.length).fill(undefined) };
        align.set(key, row);
      }
      if (row.items[index]) row.issue = 'duplicate';
      else row.items[index] = item;
    }
  });
  comparison.rows = [...align.values()];
  for (const row of comparison.rows) {
    if (row.items.some(item => !item)) row.issue = 'missing';
    else if (!row.issue && different(row.items.map(item => item?.inputKey))) row.issue = 'input';
  }
  comparison.shared = common.filter(metric => comparison.rows.some(row => !comparisonIssue(row, metric)));
  if (!comparison.shared.length) {
    const sharedCases = comparison.rows.filter(row => row.issue !== 'missing');
    if (!sharedCases.length) return fail('noCases');
    const reasons = new Set(sharedCases.flatMap(row => common.map(metric => comparisonIssue(row, metric))));
    return fail(reasons.size === 1 ? [...reasons][0]! : 'noOverlap');
  }
  return comparison;
}

export function comparisonView(table: Comparison, selectedId?: string) {
  const metric = table.shared.find(item => item.id === selectedId) ?? table.shared[0];
  const columns = metric ? [metric, ...table.metrics.filter(item => item.id !== metric.id)] : table.metrics;
  const detailOnly = table.metrics.filter(item => !table.shared.includes(item)).map(item => ({
    metric: item, scored: table.runs.filter(run => run.cases.some(c => c.scores.has(item.id))).length,
  }));
  return { metric, columns, detailOnly };
}

export function compareRow(row: ComparisonRow, metric: ComparisonMetric) {
  const reason = comparisonIssue(row, metric);
  const base = row.items[0]?.scores.get(metric.id);
  const differences = row.items.map((item, i) => {
    const score = item?.scores.get(metric.id);
    return !i || reason || base === undefined || score === undefined ? undefined : score - base;
  });
  const status: ComparisonStatus = reason ? 'excluded' : differences.some(n => n !== undefined && n < 0) ? 'regressed'
    : differences.some(n => n !== undefined && n > 0) ? 'improved' : 'unchanged';
  return { status, reason, differences };
}

export function outputDifference(baseline: string, output: string) {
  if (baseline === output) return;
  const a = Array.from(baseline);
  const b = Array.from(output);
  let start = 0;
  let end = 0;
  const size = Math.min(a.length, b.length);
  while (start < size && a[start] === b[start]) start++;
  while (end < size - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return {
    before: b.slice(0, start).join(''), after: b.slice(b.length - end).join(''),
    removed: a.slice(start, a.length - end).join(''), added: b.slice(start, b.length - end).join(''),
  };
}

export function roundRecovery(table: Comparison, metric: ComparisonMetric) {
  const [base, ...candidates] = table.runs;
  const taskId = candidates[0]?.experiment.optimization?.taskId;
  if (!taskId || candidates.length < 2) return;
  const rounds = new Map<number, number>();
  for (const [index, { experiment }] of candidates.entries()) {
    const source = experiment.optimization;
    if (source?.taskId !== taskId || source.sourceExperimentId !== base.experiment.id || rounds.has(source.round)) return;
    rounds.set(source.round, index + 1);
  }
  const [latest, ...earlier] = [...rounds.keys()].sort((a, b) => b - a).map(round => rounds.get(round)!);
  const comparable = table.rows.filter(row => !comparisonIssue(row, metric));
  const lost = comparable.filter(({ items }) => earlier.some(index =>
    items[index]!.scores.get(metric.id)! < items[0]!.scores.get(metric.id)!));
  if (!lost.length) return;
  const restored = lost.filter(({ items }) => items[latest]!.scores.get(metric.id)! >= items[0]!.scores.get(metric.id)!);
  return {
    prior: earlier.length === 1 ? earlier[0] : undefined, latest,
    lost: lost.map(row => row.key), restored: restored.map(row => row.key),
  };
}

export function comparisonStats(table: Comparison, metric: ComparisonMetric) {
  const rows = table.rows.filter(row => !comparisonIssue(row, metric));
  const values = table.runs.map((_, i) => {
    const scores = rows.map(row => row.items[i]!.scores.get(metric.id)!);
    const deltas = scores.map((value, j) => value - rows[j].items[0]!.scores.get(metric.id)!);
    return { average: rows.length ? scores.reduce((a, b) => a + b, 0) / scores.length : undefined,
      regressed: deltas.filter(n => n < 0).length, improved: deltas.filter(n => n > 0).length };
  });
  return { values, count: rows.length };
}

export function scoreLabel(item: ComparisonCase | undefined, metric: ComparisonMetric) {
  const value = item?.results.get(metric.id);
  if (!item?.scores.has(metric.id) || value?.status !== 'scored') return '-';
  return String(value.humanScore ?? value.score);
}

function csvCell(value: string) {
  const content = value !== '-' && /^[\s]*[=+@-]/.test(value) ? "'" + value : value;
  return '"' + content.replaceAll('"', '""') + '"';
}

export function comparisonCsv(table: Comparison, rows: ComparisonRow[], metric: ComparisonMetric) {
  const labels = table.runs.map(({ experiment }, i) => comparisonLetter(i) + ' ' + experiment.name);
  const { columns } = comparisonView(table, metric.id);
  const contents = [
    ['case_id', 'input', 'reference', metric.name + ' status', 'excluded_reason',
      ...columns.flatMap(m => labels.map(label => m.name + '@' + m.version + ' / ' + label)),
      ...labels.map(label => label + ' output'), ...labels.map(label => label + ' trace_id')],
    ...rows.map(row => {
      const first = row.items.find(Boolean)!;
      const diff = compareRow(row, metric);
      return [row.key, first.turns.join('\n'), first.reference, diff.status, diff.reason ?? '',
        ...columns.flatMap(m => row.items.map(item => scoreLabel(item, m))),
        ...row.items.map(item => item?.output ?? ''), ...row.items.map(item => item?.traceId ?? '')];
    }),
  ];
  return '\uFEFF' + contents.map(line => line.map(csvCell).join(',')).join('\r\n');
}
