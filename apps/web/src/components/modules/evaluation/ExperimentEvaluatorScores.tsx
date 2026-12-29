import { useMemo } from 'react';
import { useI18n } from '@/i18n/provider';
import type { EvaluatorDescriptor, Experiment, ExperimentResult } from '@/lib/api/modules/evaluation/evaluation';
import { evaluationPublicText } from '@/lib/shared/evaluation-public-text';
import { evaluatorFailureMessage } from '@/lib/modules/evaluation/experiment-case-progress';
import { effectiveExperimentScore, evaluatorScoreSummary, metricId } from '@/lib/modules/evaluation/experiment-score';
import { evaluatorLabels } from './EvaluatorCatalog';
import { cell, head, scoreText } from './ExperimentReportPresentation';

export function useEvaluatorScores(plan: Experiment['plan'] | undefined, results?: readonly ExperimentResult[],
  descriptors?: readonly EvaluatorDescriptor[]) {
  const { t } = useI18n();
  const summary = useMemo(() => evaluatorScoreSummary(plan, results ?? []), [plan, results]);
  return useMemo(() => {
    const labels = evaluatorLabels(t);
    const catalog = new Map(descriptors?.map(item => [metricId(item), item.name]));
    const named = summary.columns.map(column => {
      const name = column.key === 'preset-skill-trigger' ? t('evaluation.flow.triggerMetric')
        : labels[column.key]?.name || column.name || catalog.get(column.id) || column.key;
      const version = column.version.startsWith('v') ? column.version : 'v' + column.version;
      return { ...column, name: evaluationPublicText(name), versionLabel: version, title: column.key + ' · ' + version };
    });
    const columns = named.map(column => {
      const duplicate = named.filter(other => other.name === column.name && other.id !== column.id);
      if (!duplicate.length) return column;
      const suffix = duplicate.some(item => item.key !== column.key) ? column.title : column.versionLabel;
      return { ...column, name: column.name + ' · ' + suffix };
    });
    return { columns, byCase: summary.byCase };
  }, [summary, descriptors, t]);
}

export type EvaluatorScoreColumn = ReturnType<typeof useEvaluatorScores>['columns'][number];

export function EvaluatorScoreHeaders({ columns, totalForMean }: { columns: readonly EvaluatorScoreColumn[]; totalForMean?: number }) {
  const { t, localeTag } = useI18n();
  return <>{columns.map(column => <th key={column.id} scope="col" style={{ ...head, minWidth: 112, textAlign: 'center', textTransform: 'none' }}
    title={column.name + ' · ' + column.title}>
    <span className="mx-auto block max-w-44 whitespace-normal wrap-anywhere">{column.name}</span>
    {totalForMean !== undefined && <span className="mt-0.5 block font-normal text-foreground-secondary"
      title={t('evaluation.experimentAnalytics.scoredCases', { count: column.count, total: totalForMean })}>
      {t('evaluation.experimentAnalytics.allRunsMean', { score: scoreText(column.average, localeTag) })}
    </span>}
  </th>)}</>;
}

export function EvaluatorScoreCells({ columns, results, fallback }: {
  columns: readonly EvaluatorScoreColumn[]; results?: readonly ExperimentResult[]; fallback?: number;
}) {
  const { localeTag, t } = useI18n();
  const row = new Map(results?.map(result => [metricId(result.evaluator), result]));
  return <>{columns.map((column, index) => {
    const result = row.get(column.id);
    const score = result ? effectiveExperimentScore(result) : index === 0 ? fallback : undefined;
    const adjusted = result?.status === 'scored' && result.humanScore != null;
    const reason = result?.status === 'unscored' ? evaluatorFailureMessage(t, result.failureCode, result.reason) : undefined;
    const verdict = adjusted ? undefined : result?.evidence?.verdict;
    const tone = verdict === 'pass' || verdict === 'fail' || verdict === 'warn' ? verdict
      : score === undefined ? undefined : score >= 80 ? 'pass' : score >= 60 ? 'warn' : 'fail';
    return <td key={column.id} style={{ ...cell, textAlign: 'center' }} className="tabular-nums">
      {score === undefined
        ? <span className="text-foreground-muted" title={reason ? evaluationPublicText(reason) : undefined}>-</span>
        : <span className={'inline-block min-w-10 rounded-md px-2 py-0.5 font-semibold ' +
          (tone === 'pass' ? 'bg-success-subtle text-success' : tone === 'warn' ? 'bg-warning-subtle text-warning' : 'bg-error-subtle text-error')}>
          {scoreText(score, localeTag)}
        </span>}
      {adjusted && <span className="ml-1 text-[10px] font-semibold text-warning"
        title={t('evaluation.experimentAnalytics.humanScoreTitle', { count: 1 })}>{t('evaluation.experimentAnalytics.humanScore')}</span>}
    </td>;
  })}</>;
}
