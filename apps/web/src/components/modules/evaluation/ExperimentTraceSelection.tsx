'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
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
  projectId, agentName, agentHarness, traceAgentName, watch, filters, onFiltersChange, selectedInputs, selectedIds, pending,
  pendingCount, onToggle, onClear, renderBindings, allowSubagents,
}: {
  projectId: string; agentName: string; agentHarness?: string; traceAgentName?: string; watch: boolean; filters?: ExperimentTraceFilters;
  onFiltersChange(value: ExperimentTraceFilters | undefined): void;
  selectedInputs: ReadonlyMap<string, { input?: string; taskId?: string }>; selectedIds: ReadonlySet<string>; pending: ReadonlyMap<string, AbortController>;
  pendingCount: number; allowSubagents?: boolean;
  onToggle(executionId: string, input?: string, signal?: AbortSignal, taskId?: string): Promise<boolean>;
  onClear(): void;
  renderBindings?: (traces: ExperimentTraceChoice[]) => ReactNode;
}) {
  const { t, localeTag } = useI18n();
  const [position, setPosition] = useState<{ scope: string; page: number }>();
  const [result, setResult] = useState<{ key: string; rows: Row[]; hasMore?: boolean; error?: string }>();
  const [count, setCount] = useState<{ scope: string; total: number }>();
  const [tags, setTags] = useState<TraceTag[]>([]);
  const [batch, setBatch] = useState(false);
  const [batchError, setBatchError] = useState('');
  const activeBatch = useRef<AbortController>(undefined);
  const table = useRef<HTMLDivElement>(null);
  const pageToggle = useRef<HTMLInputElement>(null);

  const [showChildren, setShowChildren] = useState(false);
  const children = allowSubagents && !watch && showChildren;
  const query = useMemo(() => ({
    scope: children ? 'subagent' : 'main', ...(children && { view: 'experiment' as const }), ...experimentTraceFilters({ agentName, agentHarness, traceAgentName }), query: filters?.query, timeFrom: filters?.timeFrom,
    timeTo: filters?.timeTo, tagIds: filters?.tagIds,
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
  const blocked = !visible || batch || pendingCount > 0;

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
    setBatch(true);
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
      for (const item of candidates) {
        if (controller.signal.aborted) break;
        if (!await onToggle(item.executionId, item.input, controller.signal, item.taskId)) rejected++;
      }
      if (!controller.signal.aborted && rejected > 0) setBatchError(t(copy + 'skippedTraces', { count: rejected }));
    } catch (failure) {
      if (!controller.signal.aborted) setBatchError(errorMessage(failure));
    } finally {
      if (activeBatch.current === controller) {
        activeBatch.current = undefined;
        setBatch(false);
      }
    }
  }

  const selected = [...selectedIds];
  const limitReached = selectedIds.size >= experimentTraceSelectionLimit;
  const hasFilters = Boolean(filters?.query || filters?.period || filters?.tagIds);
  const format = (value: number) => value.toLocaleString(localeTag);
  return <section className="space-y-3" aria-label={t(copy + 'choose')}>
    <div className="rounded-lg border border-border">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5 text-xs">
        <span className="text-foreground-muted">Agent</span>
        <span className="rounded-full bg-background-secondary px-2 py-1 font-medium">{agentName || t('tracePage.filterAgentAll')}</span>
        {allowSubagents && !watch && <select aria-label={t('traceFilter.scope')} className="rounded border border-border bg-background p-1"
          disabled={batch || pendingCount > 0} value={children ? 'subagent' : 'main'} onChange={event => setShowChildren(event.target.value === 'subagent')}>
          <option value="main">{t('traceFilter.rootOnly')}</option>
          <option value="subagent">{t(copy + 'childScope')}</option>
        </select>}
        {!renderBindings && (total === undefined ? visible?.hasMore : total > experimentTracePageSize) && <Button
          className="ml-auto" type="button" size="sm" variant="outline" disabled={blocked || limitReached}
          onClick={() => void selectMany('all')}>
          {batch ? t(copy + 'selecting') : t(copy + 'selectFiltered', { count: Math.min(total ?? experimentTraceSelectionLimit, experimentTraceSelectionLimit) })}
        </Button>}
      </div>
      <ExperimentTraceFilter filters={filters} tags={tags} total={total} watch={watch} onApply={onFiltersChange} />
      {!renderBindings && selected.length > 0 && <section className="mx-3 my-2 rounded-md border border-border">
        <div className="flex flex-wrap items-center gap-2 border-b border-border bg-background-secondary px-2.5 py-1.5 text-xs">
          <h3 className="font-semibold">{t('evaluation.experimentForm.selectedTraces', { count: selected.length })}</h3>
          <span className="text-foreground-muted">{t(copy + 'selectedHelp')}</span>
          <Button type="button" className="ml-auto h-7" size="sm" variant="ghost" onClick={onClear} disabled={batch}>{t(copy + 'clearSelected')}</Button>
        </div>
        <ul className="max-h-28 divide-y divide-border overflow-auto overscroll-contain">
          {selected.map(id => {
            const input = selectedInputs.get(id)?.input;
            return <li key={id} className="flex items-center gap-2 px-2.5 py-1 text-xs">
            <span className="max-w-48 truncate font-mono text-foreground-muted" title={id}>{id}</span>
            <span className="min-w-0 flex-1 truncate" title={input}>{input || '—'}</span>
            <Button type="button" variant="ghost" className="h-7 shrink-0" size="sm" disabled={batch}
              aria-label={t(copy + 'removeTrace', { id })} onClick={() => void onToggle(id)}>
              <X className="size-3.5" aria-hidden />{t(copy + 'remove')}
            </Button>
          </li>; })}
        </ul>
      </section>}
      {batchError && <p role="alert" className="px-3 py-1 text-xs text-error">{batchError}</p>}
      <div ref={table} className="max-h-[min(42dvh,420px)] overflow-auto overscroll-contain">
        <table className="w-full min-w-[760px] border-collapse text-left text-xs" aria-busy={!visible}>
          <thead className="sticky top-0 bg-background-secondary text-foreground-muted">
            <tr className="border-b border-border">
              {!renderBindings && <th scope="col" className="w-10 px-3 py-2">
                <input ref={pageToggle} type="checkbox" className="accent-primary" checked={allOnPage}
                  aria-label={t('tracePage.selectPageTraces')} disabled={blocked || !rows.length || (limitReached && !allOnPage)}
                  onChange={() => void selectMany('page')} />
              </th>}
              <th scope="col" className="px-3 py-2">{t('tracePage.columnTraceId')}</th>
              <th scope="col" className="px-3 py-2">{t(copy + 'taskInput')}</th>
              <th scope="col" className="px-3 py-2 text-right">{t(copy + 'latency')}</th>
              <th scope="col" className="px-3 py-2 text-right">{t('tracePage.columnTokens')}</th>
              <th scope="col" className="px-3 py-2">{t('tracePage.columnTime')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(item => {
              const traceLabel = item.isSubagent ? item.executionId : item.traceId;
              const missingAnswer = (item.traceStatus ?? item.status) === 'failed' && !item.output?.trim();
              const checked = selectedIds.has(item.executionId);
              const disabled = batch || pending.has(item.executionId) || (!checked && limitReached);
              return <tr key={item.executionId} className={'border-b border-border last:border-b-0 ' + (checked ? 'bg-primary-subtle' : '')}
                onClick={renderBindings || disabled ? undefined : () => void onToggle(item.executionId, item.input, undefined, item.taskId)}>
                {!renderBindings && <td className="px-3 py-2">
                  <input type="checkbox" className="accent-primary" checked={checked} disabled={disabled}
                    aria-label={t(copy + 'toggleTrace', { id: traceLabel })}
                    onClick={event => event.stopPropagation()} onChange={() => void onToggle(item.executionId, item.input, undefined, item.taskId)} />
                </td>}
                <td className="max-w-56 truncate px-3 py-2 font-mono" title={traceLabel}>{traceLabel}
                  {item.taskId && item.taskId !== traceLabel && <div className="truncate text-xs text-foreground-muted" title={item.taskId}>{t('evaluation.experimentForm.sessionOrTask')} · {item.taskId}</div>}
                </td>
                <td className="max-w-96 truncate px-3 py-2" title={item.input}>{item.isSubagent && <strong className="mr-2">{item.agentName}</strong>}{item.input || '—'}
                  {missingAnswer && <div className="whitespace-normal text-xs text-warning">{t('evaluation.experimentForm.failedTraceNoSummary')}</div>}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{formatDurationMs(item.latencyMs, localeTag)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{item.tokens == null ? '—' : format(item.tokens)}</td>
                <td className="whitespace-nowrap px-3 py-2 text-foreground-muted">
                  {new Date(item.timestamp).toLocaleString(localeTag, { hour12: false })}
                </td>
              </tr>;
            })}
            {!rows.length && <tr><td colSpan={renderBindings ? 5 : 6} className="p-4 text-center text-foreground-muted">
              {visible?.error ? <p role="alert" className="text-error">{visible.error}</p>
                : <p role="status">{!visible ? t('evaluation.experimentForm.loadingTraces') : t(copy + (hasFilters ? 'noMatches' : 'noTraces'))}</p>}
              {visible && !visible.error && !hasFilters && !watch &&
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
