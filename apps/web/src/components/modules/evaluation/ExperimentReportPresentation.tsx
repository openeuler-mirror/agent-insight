'use client';

import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import type { CSSProperties } from 'react';
import type { EvaluatorScoreColumn } from './ExperimentEvaluatorScores';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import { casePageParams, experimentBackLink, experimentCaseHref, experimentCasePageSizes, type ExperimentCaseLocation, type ExperimentCasePage } from '@/lib/modules/evaluation/experiment-case-page';

export function ExperimentBackButton({ fromCase, onBack }: { fromCase?: ExperimentCaseLocation; onBack?: () => void }) {
  const { t } = useI18n();
  const { href, labelKey } = experimentBackLink(fromCase);
  const content = <><ArrowLeft size={14} aria-hidden="true" />{t(labelKey)}</>;
  return <Button asChild size="sm" variant="ghost" className="shrink-0 px-2 text-foreground-secondary">
    {onBack ? <button type="button" onClick={onBack}>{content}</button> : <Link href={href}>{content}</Link>}
  </Button>;
}

export function replaceCasePageUrl(page: ExperimentCasePage) {
  const url = new URL(window.location.href);
  for (const key of ['casePage', 'casePageSize', 'caseLimit', 'caseCursor', 'focusCaseId', 'caseStatus', 'caseVerdict']) url.searchParams.delete(key);
  casePageParams(page).forEach((value, key) => url.searchParams.append(key, value));
  if (url.href !== window.location.href) window.history.replaceState(null, '', url);
}

export const box = 'rounded-[10px] border border-border bg-card';
export const head: CSSProperties = {
  textAlign: 'left', padding: '8px 12px', fontSize: 11, fontWeight: 600,
  color: 'var(--foreground-muted)', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap',
  position: 'sticky', top: 0, zIndex: 1, background: 'var(--card-bg)',
};
export const cell: CSSProperties = {
  padding: '9px 12px', fontSize: 12, color: 'var(--foreground)',
  borderBottom: '1px solid var(--border)', verticalAlign: 'top',
};
export const action: CSSProperties = {
  fontSize: 11.5, padding: '3px 10px', borderRadius: 6, lineHeight: 1.5,
  border: '1px solid var(--border)', background: 'var(--card-bg)',
  cursor: 'pointer', textDecoration: 'none', whiteSpace: 'nowrap',
  display: 'inline-flex', alignItems: 'center',
};
export const pinned = {
  width: 128, whiteSpace: 'nowrap', position: 'sticky', right: 0,
  background: 'var(--card-bg)', boxShadow: '-6px 0 8px -6px rgba(0,0,0,.18)',
} as const;

export function truncate(text: string, max: number) {
  const value = text.replace(/\s+/g, ' ').trim();
  return value.length > max ? value.slice(0, max) + '…' : value;
}

export function scoreText(value: number | undefined, locale: string) {
  return value?.toLocaleString(locale, { maximumFractionDigits: 1 }) ?? '—';
}

export function CaseDetailsLink({ id, caseId, casePage, onOpenCase, className, style }: {
  id: string; caseId: string; casePage: string; onOpenCase?: (caseId: string) => void; className?: string; style?: CSSProperties;
}) {
  const { t } = useI18n();
  const label = t('evaluation.experimentAnalytics.details');
  return onOpenCase
    ? <button type="button" onClick={event => {
      event.currentTarget.focus({ preventScroll: true });
      onOpenCase(caseId);
    }} className={className} style={style}>{label}</button>
    : <Link href={experimentCaseHref(id, caseId, casePage)} className={className} style={style}>{label}</Link>;
}

export function ExperimentOverallScore({ total, score, columns, official }: {
  total?: number; score?: number; columns: readonly EvaluatorScoreColumn[]; official?: boolean;
}) {
  const { t, localeTag } = useI18n();
  return <section className={box + ' grid items-center gap-4 px-5 py-4 lg:grid-cols-[auto_minmax(0,1fr)]'}>
    <div>
      <h2 className="mb-2 text-xs font-semibold text-foreground-secondary">{t('evaluation.experimentAnalytics.overall', { total: total ?? '—' })}</h2>
      <div className="flex items-center gap-3">
        <strong className="text-[34px] leading-none text-primary tabular-nums">{scoreText(score, localeTag)}</strong>
        <span className="max-w-40 text-[11px] text-foreground-muted">{t(official
          ? 'evaluation.experimentAnalytics.officialMean' : 'evaluation.experimentAnalytics.averageNote')}</span>
      </div>
    </div>
    {columns.length > 0 && <EvaluatorMeans columns={columns} total={total}
      className="min-w-0 border-t border-border pt-3 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-5" />}
  </section>;
}

export function EvaluatorMeans({ columns, total, className }: {
  columns: readonly EvaluatorScoreColumn[]; total?: number; className: string;
}) {
  const { t, localeTag } = useI18n();
  return <div className={className}>
    <h2 className="mb-2 text-xs font-semibold text-foreground-secondary">{t('evaluation.experimentAnalytics.evaluatorMeans')}</h2>
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] gap-x-6 gap-y-3 text-xs">
      {columns.map(column => <div key={column.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5">
        <span className="wrap-anywhere" title={column.title}>{column.name}</span>
        <span className="flex items-baseline gap-2 tabular-nums">
          <strong className="text-sm">{column.average === undefined ? '-' : scoreText(column.average, localeTag)}</strong>
          <span className="text-[11px] text-foreground-muted">{t('evaluation.experimentAnalytics.scoredCases',
            { count: column.count, total: total ?? '—' })}</span>
        </span>
        <div className="col-span-2 h-1.5 overflow-hidden rounded-full bg-background-secondary" aria-hidden="true">
          <div className="h-full rounded-full bg-primary" style={{ width: (column.average ?? 0) + '%' }} />
        </div>
      </div>)}
    </div>
  </div>;
}

export function ExperimentReportPagination({ page, limit, total, lastPage, hasNextPage, onPage, onLimit }: {
  page: number; limit: number; total?: number; lastPage?: number; hasNextPage: boolean;
  onPage: (page: number) => void; onLimit: (limit: number) => void;
}) {
  const { t } = useI18n();
  const buttonClass = 'rounded-md border border-border bg-background-secondary px-2 py-0.5 text-foreground disabled:opacity-50';
  return <div className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-2 text-xs text-foreground-muted">
    {total !== undefined && <span>{t('evaluation.experimentReport.caseTotal', { total })}</span>}
    <label className="inline-flex items-center gap-1.5">{t('evaluation.experimentList.pageSize')}
      <ChoiceSelect label={t('evaluation.experimentList.pageSize')} className="h-7 w-20 text-xs" value={limit}
        onValueChange={nextValue => onLimit(Number(nextValue))}>
        {experimentCasePageSizes.map(size => <option key={size} value={size}>{size}</option>)}
        {!experimentCasePageSizes.includes(limit) && <option value={limit}>{limit}</option>}
      </ChoiceSelect>
    </label>
    <span className="flex-1" />
    <button className={buttonClass} type="button" disabled={page <= 1} onClick={() => onPage(page - 1)}>
      {t('evaluation.benchmarkResultView.previousPage')}
    </button>
    <span>{page}{lastPage !== undefined ? ' / ' + lastPage : ''}</span>
    <button className={buttonClass} type="button" disabled={!hasNextPage} onClick={() => onPage(page + 1)}>
      {t('evaluation.benchmarkResultView.nextPage')}
    </button>
  </div>;
}
