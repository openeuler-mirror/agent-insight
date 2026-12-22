'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import { tracePageSizes } from '@/lib/api/modules/observation/trace-operations';
import { tracePageItems } from '@/lib/modules/observation/trace-page-items';

export function TraceListPagination({ page, size, total, itemCount, hasMore, onPage, onSize }: {
  page: number; size: number; total?: number; itemCount: number; hasMore: boolean;
  onPage(value: number): void; onSize(value: number): void;
}) {
  const { t, localeTag } = useI18n();
  const format = (value: number) => value.toLocaleString(localeTag);
  const lastPage = total === undefined ? page : Math.max(1, Math.ceil(total / size));
  const first = itemCount === 0 ? 0 : (page - 1) * size + 1;
  const end = itemCount === 0 ? 0 : first - 1 + itemCount;
  return <div className="flex w-full flex-wrap items-center justify-between gap-3">
    <p className="text-xs text-foreground-muted">
      {total === undefined ? t('tracePage.pageUnknownTotal', { page: format(page) })
        : t('tracePage.pageSummary', { start: format(first), end: format(end), total: format(total) })}
    </p>
    <div className="flex flex-wrap items-center gap-1.5">
      <Button type="button" variant="outline" size="sm" className="size-8 p-0" aria-label={t('dashboard.table.previous')}
        disabled={page <= 1} onClick={() => onPage(page - 1)}><ChevronLeft size={16} /></Button>
      {(total === undefined ? [page] : tracePageItems(page, Math.max(page, lastPage))).map(value =>
        typeof value === 'string' ? <span key={value} aria-hidden="true" className="px-1 text-xs text-foreground-muted">…</span>
          : <Button type="button" key={value} variant={value === page ? 'default' : 'outline'} size="sm"
            className="size-8 p-0 text-xs tabular-nums" aria-current={value === page ? 'page' : undefined}
            aria-label={t('tracePage.pageNumber', { page: format(value) })}
            onClick={() => onPage(value)}>{format(value)}</Button>)}
      <Button type="button" variant="outline" size="sm" className="size-8 p-0" aria-label={t('dashboard.table.next')}
        disabled={total === undefined ? !hasMore : page >= lastPage} onClick={() => onPage(page + 1)}><ChevronRight size={16} /></Button>
      <select aria-label={t('tracePage.rowsPerPage')} value={size} onChange={event => onSize(Number(event.target.value))}
        className="ml-2 h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground">
        {tracePageSizes.map(value => <option key={value} value={value}>{t('tracePage.pageSize', { n: format(value) })}</option>)}
      </select>
    </div>
  </div>;
}
