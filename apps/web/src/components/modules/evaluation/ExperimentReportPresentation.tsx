'use client';

import Link from 'next/link';
import type { CSSProperties } from 'react';
import { useI18n } from '@/i18n/provider';
import { casePageParams, experimentCasePageSizes, type ExperimentCasePage } from '@/lib/modules/evaluation/experiment-case-page';

export function replaceCasePageUrl(page: ExperimentCasePage) {
  const url = new URL(window.location.href);
  for (const key of ['casePage', 'casePageSize', 'caseLimit', 'caseCursor', 'focusCaseId']) url.searchParams.delete(key);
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

function experimentCaseHref(id: string, caseId: string, casePage: string) {
  return `/experiments/${encodeURIComponent(id)}/cases/${encodeURIComponent(caseId)}` + (casePage ? `?${casePage}` : '');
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

export function ExperimentOverallScore({ total, score }: { total?: number; score?: number }) {
  const { t, localeTag } = useI18n();
  return <section className={`${box} px-5 py-[18px]`}>
    <h2 className="mb-2 text-xs font-semibold text-foreground-secondary">{t('evaluation.experimentAnalytics.overall', { total: total ?? '—' })}</h2>
    <p className="flex flex-wrap items-baseline gap-2.5"><strong className="text-[34px] leading-none text-primary">
      {scoreText(score, localeTag)}</strong>
      <span className="text-[11px] text-foreground-muted">{t('evaluation.experimentAnalytics.averageNote')}</span>
    </p>
  </section>;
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
      <select className="rounded-md border border-border bg-card px-1 py-0.5 text-foreground" value={limit} onChange={event => onLimit(Number(event.target.value))}>
        {experimentCasePageSizes.map(size => <option key={size} value={size}>{size}</option>)}
        {!experimentCasePageSizes.includes(limit) && <option value={limit}>{limit}</option>}
      </select>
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
