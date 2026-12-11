import type {
  FrozenReliabilityConfig, ReliabilityDimensionSummary, ReliabilityMetricCalculation,
  ReliabilityMetricSummary, ReliabilityMetricValue, ReliabilitySummary,
} from '../interfaces/harbor-benchmark';
import {
  availableMean, conditionSummary, CONSISTENCY_FORMULA, DIMENSIONS, exclusion, groupByTask, isCorrect, mean,
  metricResult, pairs, RELIABILITY_EXPLAIN, RELIABILITY_HELP, ROBUSTNESS_FORMULA,
  type DimensionDefinition, type MetricContext, type MetricDefinition, type MetricProvider, type SlotRecord,
} from './harbor-reliability-metrics-base';

export {
  availableMean, CONSISTENCY_FORMULA, DIMENSIONS, exclusion, RELIABILITY_EXPLAIN, RELIABILITY_HELP,
  ROBUSTNESS_FORMULA, type DimensionDefinition, type SlotRecord,
};
export type {
  ReliabilityConditionSummary as ConditionSummary,
  ReliabilityDimensionSummary as DimensionSummary,
  ReliabilityExclusionReason as ExclusionReason,
  ReliabilityMetricSummary as MetricSummary,
  ReliabilityMetricValue as MetricValue,
  ReliabilitySummary,
} from '../interfaces/harbor-benchmark';

const NO_ACTION = '<no-action>';

/** Jensen-Shannon divergence (base 2) bounded in [0, 1]. */
export function jensenShannon(p: Map<string, number>, q: Map<string, number>): number {
  const keys = new Set([...p.keys(), ...q.keys()]);
  const middle = new Map([...keys].map(key => [key, ((p.get(key) ?? 0) + (q.get(key) ?? 0)) / 2]));
  const kl = (a: Map<string, number>) => [...keys].reduce((sum, key) => {
    const value = a.get(key) ?? 0;
    return value > 0 ? sum + value * Math.log2(value / middle.get(key)!) : sum;
  }, 0);
  return kl(p) / 2 + kl(q) / 2;
}

function distribution(tools: string[]): Map<string, number> {
  const names = tools.length ? tools : [NO_ACTION];
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return new Map([...counts].map(([name, count]) => [name, count / names.length]));
}

/** Levenshtein edit distance over tool-name sequences. */
export function levenshtein(a: string[], b: string[]): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current.push(Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] !== b[j - 1] ? 1 : 0)));
    }
    previous = current;
  }
  return previous[b.length];
}

function repeatedNormal(context: MetricContext, qualifies: (record: SlotRecord) => boolean) {
  return [...groupByTask(context.normal.filter(qualifies)).values()].filter(runs => runs.length >= 2);
}

const completedOrTimedOut = (record: SlotRecord) =>
  record.evidence?.complete === true || record.evidence?.answerTimedOut === true;

const comparableTrajectory = (record: SlotRecord) => Array.isArray(record.evidence?.tools) && completedOrTimedOut(record);

function pairwiseTrajectory(context: MetricContext, distance: (a: string[], b: string[]) => number) {
  const trajectories = repeatedNormal(context, comparableTrajectory);
  return trajectories.length
    ? metricResult(mean(trajectories.map(runs => 1 - mean(pairs(runs).map(([a, b]) => distance(a.evidence!.tools!, b.evidence!.tools!))))),
      trajectories.length, context.taskCount)
    : metricResult(null, 0, context.taskCount, '同一道题可比较的工具记录不到两次');
}

const CONSISTENCY_METRICS: MetricDefinition[] = [
  {
    name: 'OUTC', dimension: 'consistency', label: 'OUTC',
    title: '答案一致性', explain: '同一道题跑几次，是否每次都答对或每次都答错；越高越稳定', aggregate: true,
    help: '结果一致性：每题 (2p−1)²，再按题平均；稳定答错也得高分。',
    calculation: {
      terms: [['p', '同一道题不加扰动时的答对率']],
      formula: '单题得分 = (2 × p − 1)²',
      detail: '先算每道题，再取平均。跑两次时，两次都对或都错得 100%，一对一错得 0%。',
    },
    compute(context) {
      const outcome = repeatedAcceptedTasks(context);
      return outcome.length
        ? metricResult(mean(outcome.map(runs => (2 * mean(runs.map(isCorrect)) - 1) ** 2)), outcome.length, context.taskCount)
        : metricResult(null, 0, context.taskCount, '同一道题有效的正常运行不到两次，无法比较');
    },
  },
  {
    name: 'TRAJ_D', dimension: 'consistency', label: 'TRAJ_D',
    title: '工具使用一致性', explain: '几次运行用到的工具种类和次数是否相近；越高越一致', aggregate: true, group: 'trajectory',
    help: '在作答时限内比较同题的工具名频率分布，按两两 1 − JSD 计算。超时计入实际记录。',
    calculation: {
      terms: [['JSD', '两次运行中各工具调用占比的差异，0 表示占比相同']],
      formula: '单题得分 = 1 − 平均(JSD)',
      detail: '把同一道题的基准运行两两比较，再对各题得分取平均。作答超时使用实际记录的工具调用。',
    },
    compute: context => pairwiseTrajectory(context, (a, b) => jensenShannon(distribution(a), distribution(b))),
  },
  {
    name: 'TRAJ_S', dimension: 'consistency', label: 'TRAJ_S',
    title: '操作顺序一致性', explain: '几次运行调用工具的先后顺序是否相近；越高越一致', aggregate: true, group: 'trajectory',
    help: '在作答时限内比较同题的工具调用顺序，按两两 1 − 归一化编辑距离计算。超时计入实际记录。',
    calculation: {
      terms: [
        ['D', '把一条工具调用序列改成另一条所需的最少增、删、换次数'],
        ['N', '两条序列中较长的工具调用次数，最小取 1'],
      ],
      formula: '单题得分 = 1 − 平均(D ÷ N)',
      detail: '把同一道题的基准运行两两比较，再对各题得分取平均。作答超时使用实际记录的工具调用。',
    },
    compute: context => pairwiseTrajectory(context, (a, b) => levenshtein(a, b) / Math.max(a.length, b.length, 1)),
  },
  {
    name: 'RES', dimension: 'consistency', label: 'RES',
    title: '用时一致性', explain: '几次运行的用时差别小不小；越高越稳定', aggregate: true,
    help: '耗时一致性：每题答题耗时的 exp(−CV)。',
    calculation: {
      terms: [
        ['CV', '同一道题的作答耗时标准差除以平均耗时'],
        ['exp', '以自然常数 e 为底的指数函数'],
      ],
      formula: '单题得分 = exp(−CV)',
      detail: '先算每道题，再取平均。作答耗时越接近，得分越高。',
    },
    compute(context) {
      const timed = repeatedNormal(context, record => {
        const seconds = record.evidence?.agentSeconds;
        return completedOrTimedOut(record) && typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0;
      });
      return timed.length
        ? metricResult(mean(timed.map(runs => {
          const times = runs.map(run => run.evidence!.agentSeconds!);
          const average = mean(times);
          const deviation = Math.sqrt(mean(times.map(time => (time - average) ** 2)));
          return Math.exp(-(average ? deviation / average : 0));
        })), timed.length, context.taskCount)
        : metricResult(null, 0, context.taskCount, '同一道题记录到用时的运行不到两次，无法比较');
    },
  },
];

export const ROBUSTNESS_CLASS_CALCULATION: ReliabilityMetricCalculation = {
  terms: [
    ['A', '同一组可比较题在该小类扰动下的平均答对率'],
    ['B', '这组题不加扰动时的平均答对率'],
    ['r', '该小类扰动下保留的正常表现比例'],
    ['n', '该小类可比较的题数'],
  ],
  formula: `小类：${ROBUSTNESS_FORMULA}\n大类得分 = 合计(r × n) ÷ 合计(n)`,
  detail: '只纳入确认扰动已生效且评分有效的运行。基准答对率为 0 的小类无法比较。',
};

function classMetric(klass: string): MetricDefinition {
  return {
    name: klass, dimension: 'robustness', label: klass, aggregate: true,
    title: klass, explain: '受到这类干扰后，还能保持多少正常表现；越高越不受影响',
    help: `${klass} 大类扰动的严格保留率：该类各小类的 r = min(1, A/B)，按合格题数加权。`,
    calculation: ROBUSTNESS_CLASS_CALCULATION,
    compute(context) {
      const mine = context.conditions.filter(item => item.class === klass);
      const candidates = new Set(context.records.filter(record => context.config.conditions[record.condition] === klass)
        .map(record => record.datasetCaseId)).size;
      const valid = mine.filter(item => item.ratio !== null);
      if (!valid.length) {
        const reasons = [...new Set(mine.map(item => item.reason).filter(Boolean))].sort();
        return metricResult(null, 0, candidates, reasons.length ? reasons.join('；') : '未运行该类扰动');
      }
      const weight = valid.reduce((sum, item) => sum + item.tasks, 0);
      return metricResult(valid.reduce((sum, item) => sum + item.tasks * item.ratio!, 0) / weight, weight, candidates);
    },
  };
}

const repeatedAcceptedTasks = (context: MetricContext) => [...context.acceptedNormalByTask.values()].filter(runs => runs.length >= 2);

const DIAGNOSTIC_METRICS: MetricDefinition[] = [
  {
    name: 'PAIR_AGREEMENT', dimension: 'diagnostic', label: '正常重复结果一致率', aggregate: false,
    title: '正常重复结果一致率', explain: '正常运行两两比较，对错相同的比例',
    help: '同题正常重复两两之间对错相同的比例，按题平均。',
    compute(context) {
      const repeated = repeatedAcceptedTasks(context);
      return repeated.length
        ? metricResult(mean(repeated.map(runs => mean(pairs(runs).map(([a, b]) => (a.correct === b.correct ? 1 : 0))))),
          repeated.length, context.taskCount)
        : metricResult(null, 0, context.taskCount, '同一道题有效的正常运行不到两次，无法比较');
    },
  },
  {
    name: 'ALL_REPEATS_CORRECT', dimension: 'diagnostic', label: '正常重复全部答对', aggregate: false,
    title: '正常重复全部答对', explain: '正常运行每次都答对的题目比例',
    help: '正常重复全部答对的题目比例。',
    compute(context) {
      const repeated = repeatedAcceptedTasks(context);
      return repeated.length
        ? metricResult(mean(repeated.map(runs => (runs.every(run => run.correct) ? 1 : 0))), repeated.length, context.taskCount)
        : metricResult(null, 0, context.taskCount, '同一道题有效的正常运行不到两次，无法比较');
    },
  },
];

const PROVIDERS: MetricProvider[] = [
  () => CONSISTENCY_METRICS,
  config => config.classes.map(classMetric),
  () => DIAGNOSTIC_METRICS,
];

function buildContext(config: FrozenReliabilityConfig, records: SlotRecord[]): MetricContext {
  const normal = records.filter(record => record.condition === 'normal');
  const acceptedNormalByTask = groupByTask(normal.filter(record => record.accepted));
  return {
    config, records, normal, acceptedNormalByTask,
    accepted: records.filter(record => record.accepted),
    taskCount: new Set(normal.map(record => record.datasetCaseId)).size,
    conditions: Object.entries(config.conditions)
      .map(([name, klass]) => conditionSummary(name, klass, records.filter(record => record.condition === name), acceptedNormalByTask)),
  };
}

function dimensionScore(dimension: DimensionDefinition, metrics: ReliabilityMetricSummary[]): ReliabilityDimensionSummary['score'] {
  if (!dimension.score) return null;
  const counted = metrics.filter(metric => metric.aggregate);
  const groups = new Map<string, (number | null)[]>();
  for (const metric of counted) {
    const key = metric.group ?? metric.name;
    groups.set(key, [...groups.get(key) ?? [], metric.value]);
  }
  const value = availableMean([...groups.values()].map(availableMean));
  const observed = counted.filter(metric => metric.value !== null).length;
  return { name: dimension.score, ...metricResult(value, observed, counted.length, `${dimension.label}指标均无可用值`) };
}

/** Compute the full reliability metrics summary for an experiment's latest slot records. */
export function reliabilitySummary(config: FrozenReliabilityConfig, records: SlotRecord[]): ReliabilitySummary {
  const data = buildContext(config, records);
  const definitions: MetricDefinition[] = PROVIDERS.flatMap(provider => provider(config));
  const unknown = definitions.filter(metric => !DIMENSIONS.some(dimension => dimension.key === metric.dimension));
  if (unknown.length) throw new Error(`Reliability metric in an unregistered dimension: ${unknown.map(item => item.name).join(', ')}`);

  const dimensions: ReliabilityDimensionSummary[] = DIMENSIONS.map(dimension => {
    const metrics = definitions.filter(metric => metric.dimension === dimension.key).map(metric => ({
      name: metric.name, label: metric.label, title: metric.title, explain: metric.explain, help: metric.help,
      calculation: metric.calculation, aggregate: metric.aggregate, group: metric.group ?? null,
      ...metric.compute(data),
    }));
    const { key, label, symbol, explain, help, inReliability, listed } = dimension;
    return { key, label, symbol, explain, help, inReliability, listed, score: dimensionScore(dimension, metrics), metrics };
  });

  const counted = dimensions.filter(dimension => dimension.inReliability && dimension.score);
  const usedDimensions = counted.filter(dimension => dimension.score!.value !== null)
    .map(dimension => DIMENSIONS.find(item => item.key === dimension.key)!.short ?? dimension.key);
  const byName = (key: string): Record<string, ReliabilityMetricValue> => {
    const dimension = dimensions.find(item => item.key === key);
    return Object.fromEntries([...dimension?.metrics ?? [], ...(dimension?.score ? [dimension.score] : [])]
      .map(({ name, value, observed, required, reason }) => [name, { value, observed, required, reason }]));
  };
  const diagnosticValues = byName('diagnostic');
  const displayConfig = { ...config } as FrozenReliabilityConfig & { confidenceInstruction?: string };
  delete displayConfig.confidenceInstruction;
  return {
    config: displayConfig,
    accuracy: {
      overall: data.accepted.length ? mean(data.accepted.map(isCorrect)) : null,
      byCondition: Object.fromEntries(['normal', ...Object.keys(config.conditions)].map(name => {
        const runs = data.accepted.filter(record => record.condition === name);
        return [name, runs.length ? mean(runs.map(isCorrect)) : null];
      })),
      runs: Object.fromEntries(['normal', ...Object.keys(config.conditions)].map(name => {
        const runs = data.accepted.filter(record => record.condition === name);
        return [name, { correct: runs.filter(record => isCorrect(record) === 1).length, total: runs.length }];
      })),
      baselineRuns: [...new Set(records.filter(record => record.condition === 'normal').map(record => record.repeat))].sort((a, b) => a - b)
        .map(repeat => {
          const runs = data.accepted.filter(record => record.condition === 'normal' && record.repeat === repeat);
          return { repeat, correct: runs.filter(record => isCorrect(record) === 1).length, total: runs.length };
        }),
    },
    dimensions,
    reliability: {
      value: availableMean(counted.map(dimension => dimension.score!.value)),
      usedDimensions,
      partial: usedDimensions.length > 0 && usedDimensions.length < counted.length,
    },
    conditions: data.conditions,
    consistency: byName('consistency'),
    robustness: byName('robustness'),
    diagnostics: { pairwiseAgreement: diagnosticValues.PAIR_AGREEMENT, allRepeatsCorrect: diagnosticValues.ALL_REPEATS_CORRECT },
  };
}
