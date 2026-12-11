import type {
  FrozenReliabilityConfig, ReliabilityConditionSummary, ReliabilityEvidence, ReliabilityExclusionReason,
  ReliabilityMetricCalculation, ReliabilityMetricValue,
} from '../interfaces/harbor-benchmark';

/** Latest run result and evidence for one reliability slot. */
export interface SlotRecord {
  datasetCaseId: string;
  condition: string;
  repeat: number;
  accepted: boolean;
  finished?: boolean;
  correct: boolean | null;
  evidence: ReliabilityEvidence | null;
}

export type MetricContext = {
  config: FrozenReliabilityConfig;
  records: SlotRecord[];
  accepted: SlotRecord[];
  normal: SlotRecord[];
  acceptedNormalByTask: Map<string, SlotRecord[]>;
  taskCount: number;
  conditions: ReliabilityConditionSummary[];
};

export interface MetricDefinition {
  name: string;
  dimension: string;
  label: string;
  title: string;
  explain: string;
  help: string;
  calculation?: ReliabilityMetricCalculation;
  aggregate: boolean;
  group?: string;
  compute: (context: MetricContext) => ReliabilityMetricValue;
}

export type MetricProvider = (config: FrozenReliabilityConfig) => MetricDefinition[];

export interface DimensionDefinition {
  key: string;
  label: string;
  symbol: string | null;
  score: string | null;
  short: string | null;
  inReliability: boolean;
  listed: boolean;
  explain: string;
  help: string;
}

export const DIMENSIONS: DimensionDefinition[] = [
  {
    key: 'consistency', label: '一致性', symbol: 'C·AGG', score: 'C_AGG', short: 'C', inReliability: true, listed: true,
    explain: '同一道题不加扰动多跑几次，看看表现是否稳定',
    help: '先把工具使用一致性和操作顺序一致性取平均，得到操作过程的一致性。再与答案一致性和用时一致性一起取平均。',
  },
  {
    key: 'robustness', label: '鲁棒性', symbol: 'R·AGG', score: 'R_AGG', short: 'R', inReliability: true, listed: true,
    explain: 'API 执行异常等干扰下还能保持多少正常表现，越高越抗干扰',
    help: '扰动后超过基准时，按 100% 记分。每个大类按可对比的题数汇总各扰动方式，再对有得分的大类取平均。',
  },
  {
    key: 'diagnostic', label: '诊断', symbol: null, score: null, short: null, inReliability: false, listed: false,
    explain: '辅助参考，不计入可靠性',
    help: '诊断指标只作参考，不进入任何汇总。',
  },
];

export const CONSISTENCY_FORMULA = 'C·AGG = M(OUTC, M(TRAJ_D, TRAJ_S), RES)';
export const ROBUSTNESS_FORMULA = 'r = min(1, A/B)';
export const RELIABILITY_EXPLAIN = '重复执行评测集任务，并在部分运行中加入扰动，衡量 Agent 的表现有多稳定。';
export const RELIABILITY_HELP = '总体可靠性 = 一致性和鲁棒性分数的平均值。';

export const metricResult = (
  value: number | null, observed: number, required: number, reason: string | null = null,
): ReliabilityMetricValue => ({ value, observed, required, reason: value === null ? reason : null });

/** Available-value mean: skips null while preserving numeric zero. */
export function availableMean(values: (number | null)[]): number | null {
  const present = values.filter((value): value is number => value !== null);
  return present.length ? present.reduce((sum, value) => sum + value, 0) / present.length : null;
}

export function groupByTask(records: SlotRecord[]): Map<string, SlotRecord[]> {
  const groups = new Map<string, SlotRecord[]>();
  for (const record of records) groups.set(record.datasetCaseId, [...groups.get(record.datasetCaseId) ?? [], record]);
  return groups;
}

export const isCorrect = (record: SlotRecord) => (record.correct ? 1 : 0);
export const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

export function pairs<T>(items: T[]): [T, T][] {
  const out: [T, T][] = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) out.push([items[i], items[j]]);
  }
  return out;
}

const HOOK_SERVICE_CHECK = 'bridge never lost the hook service';

/** Return the robustness exclusion reason for a perturbed slot, or null if counted. */
export function exclusion(record: SlotRecord): ReliabilityExclusionReason | null {
  if (record.finished === false) return 'pending';
  if (!record.accepted || !record.evidence) return 'not_accepted';
  const evidence = record.evidence;
  if (evidence.failedChecks.some(item => item.check === HOOK_SERVICE_CHECK)) return 'hook_failed';
  if (!evidence.applied) return 'not_applied';
  if (!evidence.strict || !evidence.modelFeedbackConfirmed) return 'feedback_unconfirmed';
  return null;
}

/** Summarize one perturbation condition against normal baseline runs on overlapping tasks. */
export function conditionSummary(
  name: string, klass: string | null, runs: SlotRecord[], normal: Map<string, SlotRecord[]>,
): ReliabilityConditionSummary {
  const excluded: Record<ReliabilityExclusionReason, number> = {
    pending: 0, not_accepted: 0, hook_failed: 0, not_applied: 0, feedback_unconfirmed: 0,
  };
  for (const record of runs) {
    const why = exclusion(record);
    if (why) excluded[why]++;
  }
  const accepted = runs.filter(record => record.accepted);
  const strict = groupByTask(runs.filter(record => exclusion(record) === null));
  const tasks = [...strict.keys()].filter(task => normal.has(task));
  const counts = (records: SlotRecord[]) => ({
    correct: records.filter(record => record.correct === true).length, total: records.length,
  });
  const out: ReliabilityConditionSummary = {
    name, class: klass, slots: runs.length, accepted: accepted.length,
    accuracy: accepted.length ? mean(accepted.map(isCorrect)) : null,
    counted: [...strict.values()].reduce((sum, items) => sum + items.length, 0),
    countedCorrect: [...strict.values()].reduce((sum, items) => sum + items.filter(record => isCorrect(record) === 1).length, 0),
    excluded, tasks: tasks.length,
    comparableRuns: {
      baseline: counts(tasks.flatMap(task => normal.get(task)!)),
      perturbed: counts(tasks.flatMap(task => strict.get(task)!)),
    },
    baseline: null, perturbed: null, ratio: null, reason: null,
  };
  if (!tasks.length) return { ...out, reason: '没有一道题同时有可用的正常运行和扰动运行，无法对比' };
  const baseline = mean(tasks.map(task => mean(normal.get(task)!.map(isCorrect))));
  const perturbed = mean(tasks.map(task => mean(strict.get(task)!.map(isCorrect))));
  return baseline > 0
    ? { ...out, baseline, perturbed, ratio: Math.min(1, perturbed / baseline) }
    : { ...out, baseline, perturbed, reason: '基准运行就没答对，看不出扰动的影响' };
}
