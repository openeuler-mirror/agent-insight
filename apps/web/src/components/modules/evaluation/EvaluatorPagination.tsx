'use client';

import { useI18n } from '@/i18n/provider';
import { cn } from '@/lib/shared/utils';

export const EVALUATORS_PER_PAGE = 6;

export function EvaluatorPagination({ total, page, setPage, className }: {
  total: number;
  page: number;
  setPage: (page: number) => void;
  className?: string;
}) {
  const { t } = useI18n();
  if (!total) return null;
  const pages = Math.ceil(total / EVALUATORS_PER_PAGE);
  const first = (page - 1) * EVALUATORS_PER_PAGE + 1;
  const last = Math.min(page * EVALUATORS_PER_PAGE, total);
  const button = 'ai-btn-s disabled:cursor-not-allowed disabled:opacity-45';

  return <nav aria-label={t('evaluation.evaluatorLibrary.pagination')} className={cn(
    'flex shrink-0 flex-wrap items-center justify-end gap-2.5 text-xs text-foreground-muted', !className && 'mt-4', className,
  )}>
    <span>{t('evaluation.evaluatorLibrary.pageRange', { first, last, total })}</span>
    <button className={button} type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>
      {t('evaluation.benchmarkResultView.previousPage')}
    </button>
    <span aria-live="polite">{t('evaluation.evaluatorLibrary.page', { page, pages })}</span>
    <button className={button} type="button" disabled={page >= pages} onClick={() => setPage(page + 1)}>
      {t('evaluation.benchmarkResultView.nextPage')}
    </button>
  </nav>;
}
