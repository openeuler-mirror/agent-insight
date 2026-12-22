'use client';

import { useId, useMemo, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { useI18n } from '@/i18n/provider';
import type { TrajectoryResult } from '@/lib/api/modules/evaluation/trajectory-evaluation';
import { summarizeTrajectoryAnalysis } from '@/lib/modules/evaluation/trajectory-analysis';

const prefix = 'evaluation.trajectoryAnalysisSummary.';

function scoreColor(score: number | null, highlightMiddle = false) {
  if (score === null) return 'text-foreground-muted';
  if (score >= 80) return 'text-success';
  if (score < 60) return 'text-error';
  return highlightMiddle ? 'text-warning' : 'text-foreground';
}

export function TrajectoryAnalysisSummary({ rows, traceCount }: { rows?: readonly TrajectoryResult[]; traceCount: number }) {
  const { t, localeTag } = useI18n();
  const [expanded, setExpanded] = useState(true);
  const heading = useId();
  const content = useId();
  const summary = useMemo(() => rows && summarizeTrajectoryAnalysis(rows), [rows]);
  const format = (value: number | null) => value === null ? '—' : value.toLocaleString(localeTag);
  const total = Math.max(rows?.length ?? 0, traceCount);
  const limited = !!rows && rows.length < total;

  const metrics = summary && [
    { label: 'resultAverage', value: format(summary.resultAverage), hint: 'resultHint', className: scoreColor(summary.resultAverage) },
    { label: 'trajectoryAverage', value: format(summary.trajectoryAverage), hint: 'trajectoryHint', className: scoreColor(summary.trajectoryAverage) },
    { label: 'passRate', value: summary.passRate === null ? '—' : (summary.passRate / 100).toLocaleString(localeTag, { style: 'percent' }),
      hint: 'passHint', className: scoreColor(summary.passRate) },
    { label: 'progress', value: format(summary.scored) + ' / ' + format(total), className: 'text-foreground' },
  ];

  return <section aria-labelledby={heading} className="overflow-hidden rounded-[10px] border border-border bg-card">
    <h2>
      <button id={heading} type="button" aria-expanded={expanded} aria-controls={content}
        onClick={() => setExpanded(value => !value)} className="flex w-full min-w-0 items-center gap-3 px-4 py-3 text-left hover:bg-background-secondary">
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-foreground">{t(prefix + 'title')}</span>
          {summary && !limited && <span className="block text-xs font-normal text-foreground-muted">
            {summary.scored ? t(prefix + 'evaluated', { scored: summary.scored, total }) : t(prefix + 'notEvaluated')}
          </span>}
        </span>
        {summary?.overall != null && <span className="hidden text-xs text-foreground-muted sm:inline">
          {t(prefix + 'collapsedSummary', { score: summary.overall, passed: summary.passed, scored: summary.scored })}
        </span>}
        <ChevronRight aria-hidden className={'size-4 shrink-0 text-foreground-muted' + (expanded ? ' rotate-90' : '')} />
      </button>
    </h2>
    <div id={content} hidden={!expanded} className="border-t border-border px-4 py-3">
      {rows && summary && metrics && <>
        <div className="flex flex-col gap-[18px] rounded-[10px] border border-border bg-linear-to-br from-card from-60% to-primary-subtle px-[26px] py-[22px] min-[901px]:flex-row min-[901px]:items-center min-[901px]:gap-8">
          <div className="flex shrink-0 flex-col gap-1">
            <div className={'flex items-baseline text-[52px] leading-none font-extrabold tabular-nums ' + scoreColor(summary.overall, true)}>
              {format(summary.overall)}
              <span className="ml-1.5 text-2xl font-semibold">{t(prefix + 'points')}</span>
            </div>
            <p className="text-[13px] font-semibold text-foreground-muted">{t(prefix + 'overall')}</p>
          </div>
          <dl className="grid min-w-0 flex-1 grid-cols-2 gap-4 sm:grid-cols-4 min-[901px]:border-l min-[901px]:border-border min-[901px]:pl-6">
            {metrics.map(metric => <div className="flex min-w-0 flex-col gap-0.5" key={metric.label}>
              <dt className="text-[11.5px] font-semibold text-foreground-muted">{t(prefix + metric.label)}</dt>
              <dd className={'order-first break-words text-xl font-bold tabular-nums ' + metric.className}>{metric.value}</dd>
              {metric.hint && <dd className="text-[10.5px] text-foreground-muted">{t(prefix + metric.hint)}</dd>}
            </div>)}
          </dl>
        </div>
        {limited && <p className="mt-2 text-xs text-foreground-muted">{t(prefix + 'limited', { loaded: rows.length, total })}</p>}
      </>}
    </div>
  </section>;
}
