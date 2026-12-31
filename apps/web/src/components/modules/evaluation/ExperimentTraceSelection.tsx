'use client';

import { ChoiceSelect } from '@/components/shared/ui/choice-select';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import { createTraceOperations, type TraceRun } from '@/lib/api/modules/observation/trace-operations';
import { createVersionManagementApi, type TraceTag } from '@/lib/api/modules/observation/version-management';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { experimentTraceCandidates, experimentTracePageNumbers, experimentTracePageSize, experimentTraceSelectionLimit, type ExperimentTraceFilters } from '@/lib/modules/evaluation/experiment-trace-source';
import { formatDurationMs } from '@/lib/shared/trace-duration';
import { experimentTraceFilters } from '@/lib/modules/evaluation/experiment-agent-choices';
import { ExperimentTraceFilter } from './ExperimentTraceFilter';

const api = createTraceOperations();
const tagApi = createVersionManagementApi();
const copy = 'evaluation.experimentTraceSource.';
type Row = TraceRun & { traceId: string };
export interface ExperimentTraceChoice { traceId: string; executionId?: string; name?: string }

function validRows(items: readonly TraceRun[]): Row[] {
  const rows = new Map<string, Row>();
  for (const row of items) {
    if (row.traceId && !rows.has(row.executionId)) rows.set(row.executionId, { ...row, traceId: row.traceId });
  }
  return [...rows.values()];
}

export function ExperimentTraceSelection({
  projectId, agentName, agentHarness, traceAgentName, filters, onFiltersChange, selectedIds, pending,
  batch, onBatchChange, onToggle, onClear, renderBindings, allowSubagents, agentFilter, onResetAgent,
}: {
  projectId: string; agentName: string; agentHarness?: string; traceAgentName?: string; filters?: ExperimentTraceFilters;
  onFiltersChange(value: ExperimentTraceFilters | undefined): void;
  selectedIds: ReadonlySet<string>; pending: ReadonlySet<string>;
  batch: boolean; onBatchChange(busy: boolean): void; allowSubagents?: boolean; agentFilter?: ReactNode; onResetAgent?: () => void;
  onToggle(row: TraceRun, signal?: AbortSignal): Promise<boolean>;
  onClear(): void;
  renderBindings?: (traces: ExperimentTraceChoice[]) => ReactNode;
}) {
  const { t, localeTag } = useI18n();
  const [position, setPosition] = useState<{ scope: string; page: number }>();
  const [result, setResult] = useState<{ key: string; rows: Row[]; hasMore?: boolean; error?: string }>();
  const [count, setCount] = useState<{ scope: string; total: number }>();
  const [tags, setTags] = useState<TraceTag[]>([]);
  const [batchError, setBatchError] = useState('');
  const activeBatch = useRef<AbortController>(undefined);
  const table = useRef<HTMLDivElement>(null);
  const pageToggle = useRef<HTMLInputElement>(null);

  const [showChildren, setShowChildren] = useState(false);
  const children = allowSubagents && showChildren;
  const query = useMemo(() => ({
    scope: children ? 'subagent' : 'main', view: 'experiment' as const, ...experimentTraceFilters({ agentName, agentHarness, traceAgentName }), query: filters?.query, timeFrom: filters?.timeFrom,
    timeTo: filters?.timeTo, traceHost: filters?.traceHost, tagIds: filters?.tagIds,
  }), [agentName, agentHarness, traceAgentName, filters, children]);
  const scope = JSON.stringify([projectId, query]);
  const total = count?.scope === scope ? count.total : undefined;
  const last = total === undefined ? undefined : Math.max(1, Math.ceil(total / experimentTracePageSize));
  const requestedPage = position?.scope === scope ? position.page : 1;
  const page = Math.min(last ?? requestedPage, requestedPage);
  const key = scope + ':' + page;
  const visible = result?.key === key ? result : undefined;
  const rows = visible?.rows ?? [];
  const allOnPage = rows.length > 0 && rows.every(item => selectedIds.has(item.executionId));
  const someOnPage = rows.some(item => selectedIds.has(item.executionId));
  const blocked = !visible || batch;

  useEffect(() => {
    const active = new AbortController();
    api.page(projectId, query, page, experimentTracePageSize, active.signal).then(data => {
      if (!active.signal.aborted) setResult({ key, rows: validRows(data.items), hasMore: !!data.nextCursor });
    }).catch(failure => {
      if (!active.signal.aborted) setResult({ key, rows: [], error: errorMessage(failure) });
    });
    return () => active.abort();
  }, [projectId, query, page, key]);

  useEffect(() => {
    const active = new AbortController();
    api.statistics(projectId, query, active.signal).then(stats => {
      if (!active.signal.aborted) setCount({ scope, total: stats.total });
    }).catch(() => { if (!active.signal.aborted) setCount(undefined); });
    return () => active.abort();
  }, [projectId, query, scope]);

  useEffect(() => {
    const active = new AbortController();
    tagApi.tags(projectId, active.signal).then(items => { if (!active.signal.aborted) setTags(items); })
      .catch(() => { if (!active.signal.aborted) setTags([]); });
    return () => active.abort();
  }, [projectId]);

  useEffect(() => () => activeBatch.current?.abort(), [scope]);
  useEffect(() => {
    if (pageToggle.current) pageToggle.current.indeterminate = someOnPage && !allOnPage;
  }, [someOnPage, allOnPage]);

  function go(next: number) {
    setPosition({ scope, page: next });
    if (table.current) table.current.scrollTop = 0;
  }

  async function selectMany(which: 'page' | 'all') {
    if (blocked || activeBatch.current) return;
    const controller = new AbortController();
    activeBatch.current = controller;
    onBatchChange(true);
    setBatchError('');
    let rejected = 0;
    try {
      let candidates = allOnPage ? rows : experimentTraceCandidates(rows, selectedIds);
      if (which === 'all') {
        candidates = [];
        const used = new Set(selectedIds);
        for (let index = 1; used.size < experimentTraceSelectionLimit; index++) {
          const result = await api.page(projectId, query, index, experimentTraceSelectionLimit, controller.signal);
          if (controller.signal.aborted) return;
          const next = experimentTraceCandidates(validRows(result.items), used);
          for (const item of next) used.add(item.executionId);
          candidates.push(...next);
          if (!result.nextCursor || !result.items.length) break;
        }
      }
      // Bound concurrent detail requests, including on a full 100-trace selection.
      const concurrency = 4;
      for (let i = 0; i < candidates.length; i += concurrency) {
        if (controller.signal.aborted) break;
        const group = candidates.slice(i, i + concurrency);
        const accepted = await Promise.all(group.map(row => onToggle(row, controller.signal)));
        rejected += accepted.filter(ok => !ok).length;
      }
      if (!controller.signal.aborted && rejected > 0) setBatchError(t(copy + 'skippedTraces', { count: rejected }));
    } catch (failure) {
      if (!controller.signal.aborted) setBatchError(errorMessage(failure));
    } finally {
      if (activeBatch.current === controller) {
        activeBatch.current = undefined;
        onBatchChange(false);
      }
    }
  }

  const limitReached = selectedIds.size >= experimentTraceSelectionLimit;
  const hasFilters = Boolean(agentName || filters?.traceHost || filters?.query || filters?.period || filters?.tagIds);
  const format = (value: number) => value.toLocaleString(localeTag);
  return <section className="space-y-3" aria-label={t(copy + 'choose')}>
    <div className="rounded-lg border border-border">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5 text-xs empty:hidden">
        {agentFilter}
        {allowSubagents && <ChoiceSelect label={t('traceFilter.scope')} className="h-8 text-xs"
          disabled={batch} value={children ? 'subagent' : 'main'} onValueChange={value => setShowChildren(value === 'subagent')}>
          <option value="main">{t('team.wholeExecution')}</option>
          <option value="subagent">{t('team.onlyExecution')}</option>
        </ChoiceSelect>}
        {!renderBindings && <Button type="button" size="sm" variant="ghost" className={selectedIds.size ? undefined : 'invisible'}
          disabled={batch} onClick={onClear}>{t(copy + 'clearSelected')}</Button>}
        {!renderBindings && (total === undefined ? visible?.hasMore : total > experimentTracePageSize) && <Button
          className="ml-auto" type="button" size="sm" variant="outline" disabled={blocked || limitReached}
          onClick={() => void selectMany('all')}>
          {batch ? t(copy + 'selecting') : t(copy + 'selectFiltered', { count: Math.min(total ?? experimentTraceSelectionLimit, experimentTraceSelectionLimit) })}
        </Button>}
      </div>
      <ExperimentTraceFilter projectId={projectId} filters={filters} tags={tags} total={total} onApply={onFiltersChange}
        extraActive={Boolean((onResetAgent && agentName) || children)}
        onReset={() => { onResetAgent?.(); setShowChildren(false); }} />
      {batchError && <p role="alert" className="px-3 py-1 text-xs text-error">{batchError}</p>}
      <div key={scope} ref={table} className="max-h-[min(42dvh,420px)] overflow-auto overscroll-contain">
        <table className="w-full min-w-[720px] table-fixed border-collapse text-left text-xs" aria-busy={!visible}>
          <thead className="sticky top-0 bg-background-secondary text-foreground-muted">
            <tr className="border-b border-border">
              {!renderBindings && <th scope="col" className="w-10 px-3 py-2">
                <input ref={pageToggle} type="checkbox" className="accent-primary" checked={allOnPage}
                  aria-label={t(copy + 'selectPage')} disabled={blocked || !rows.length || (limitReached && !allOnPage)}
                  onChange={() => void selectMany('page')} />
              </th>}
              <th scope="col" className="w-[20%] px-3 py-2">{t(copy + 'traceId')}</th>
              <th scope="col" className="w-[19%] px-3 py-2">{t(copy + 'destination')}</th>
              <th scope="col" className="px-3 py-2">{t(copy + 'taskInput')}</th>
              <th scope="col" className="w-[76px] px-2 py-2 text-right">{t(copy + 'latency')}</th>
              <th scope="col" className="w-[76px] px-2 py-2 text-right">{t('tracePage.columnTokens')}</th>
              <th scope="col" className="w-[104px] px-3 py-2">{t('tracePage.columnTime')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(item => {
              const traceLabel = item.isSubagent ? item.executionId : item.traceId;
              const missingAnswer = (item.traceStatus ?? item.status) === 'failed' && !item.output?.trim();
              const checked = selectedIds.has(item.executionId);
              const disabled = batch || (!checked && limitReached);
              return <tr key={item.executionId} className={'border-b border-border last:border-b-0 ' + (checked ? 'bg-primary-subtle' : '')}
                onClick={renderBindings || disabled ? undefined : () => void onToggle(item)}>
                {!renderBindings && <td className="px-3 py-2">
                  <input type="checkbox" className="accent-primary" checked={checked} aria-busy={pending.has(item.executionId)} disabled={disabled}
                    aria-label={t(copy + 'toggleTrace', { id: traceLabel })}
                    onClick={event => event.stopPropagation()} onChange={() => void onToggle(item)} />
                </td>}
                <td className="max-w-56 truncate px-3 py-2 font-mono" title={traceLabel}>{traceLabel}
                  {item.taskId && item.taskId !== traceLabel && <div className="truncate text-xs text-foreground-muted" title={item.taskId}>{t('evaluation.experimentForm.sessionOrTask')} · {item.taskId}</div>}
                </td>
                <td className="max-w-40 px-3 py-2">
                  <div className="truncate" title={item.agentName}>{item.agentLabel || item.agentName || item.framework || '-'}</div>
                  <div className="truncate text-foreground-muted" title={item.traceHost}>{item.traceHost || '-'}</div>
                </td>
                <td className="px-3 py-2" title={item.input}>
                  <div className="line-clamp-2 break-words">{item.isSubagent && <strong className="mr-2">{item.agentName}</strong>}{item.input || '—'}</div>
                  {missingAnswer && <div className="whitespace-normal text-xs text-warning">{t('evaluation.experimentForm.failedTraceNoSummary')}</div>}
                </td>
                <td className="break-words px-2 py-2 text-right tabular-nums">{formatDurationMs(item.latencyMs, localeTag)}</td>
                <td className="break-words px-2 py-2 text-right tabular-nums">{item.tokens == null ? '—' : format(item.tokens)}</td>
                <td className="px-3 py-2 text-foreground-muted">
                  {new Date(item.timestamp).toLocaleString(localeTag, { hour12: false })}
                </td>
              </tr>;
            })}
            {!rows.length && <tr><td colSpan={renderBindings ? 6 : 7} className="p-4 text-center text-foreground-muted">
              {visible?.error ? <p role="alert" className="text-error">{visible.error}</p>
                : <p role="status">{!visible ? t('evaluation.experimentForm.loadingTraces') : t(copy + (hasFilters ? 'noMatches' : 'noTraces'))}</p>}
              {visible && !visible.error && !hasFilters &&
                <Link className="mt-1 inline-block text-primary hover:underline" href="/trace">{t('evaluation.experimentForm.importATraceFirst')}</Link>}
            </td></tr>}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2.5 text-xs">
        <span className="text-foreground-muted">
          {total === undefined ? t('tracePage.pageUnknownTotal', { page: format(page) })
            : t(copy + 'pageTotal', { total: format(total), size: experimentTracePageSize })}
        </span>
        <div className="flex items-center gap-1">
          <Button type="button" variant="outline" size="sm" className="size-8 p-0" disabled={blocked || page <= 1}
            aria-label={t('dashboard.table.previous')} onClick={() => go(page - 1)}><ChevronLeft size={15} /></Button>
          {(last === undefined ? [page] : experimentTracePageNumbers(page, last)).map((number, index) =>
            number === 'ellipsis' ? <span key={'ellipsis-' + index} className="px-1 text-foreground-muted">…</span>
              : <Button type="button" key={number} variant={number === page ? 'default' : 'outline'} size="sm" className="size-8 p-0"
                disabled={blocked} aria-current={number === page ? 'page' : undefined} onClick={() => go(number)}>{format(number)}</Button>)}
          <Button type="button" variant="outline" size="sm" className="size-8 p-0"
            disabled={blocked || (last === undefined ? !visible?.hasMore : page >= last)} aria-label={t('dashboard.table.next')}
            onClick={() => go(page + 1)}><ChevronRight size={15} /></Button>
        </div>
      </div>
    </div>
    {renderBindings?.(rows.map(row => ({ traceId: row.traceId, executionId: row.executionId, name: [row.isSubagent && row.agentName, row.input || row.taskId || row.traceId].filter(Boolean).join(' · ') })))}
  </section>;
}
