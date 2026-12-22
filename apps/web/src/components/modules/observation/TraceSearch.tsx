'use client';

import Link from 'next/link';
import { Download } from 'lucide-react';
import { EmptyState } from '@/components/shared/feedback/EmptyState';
import { TraceBackflowNotice } from '@/components/modules/evaluation/TraceDatasetBackflow';
import { TraceListTable } from './TraceListTable';
import { useTraceListSession } from './TraceListSession';
import { TraceListPagination } from './TraceListPagination';
import { TraceListBackflowDialog } from './TraceListBackflowDialog';
import { PageContainer, PageFooter } from '@/components/shared/layout/PageContainer';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { TraceImportDialog } from './TraceImportDialog';
import { TraceFilterBar, TraceFilterSidebar } from './TraceFilterBar';
import { parseTraceClauses, type TraceClause } from '@/lib/api/modules/observation/trace-clauses';
import { createClientInstallApi } from '@/lib/api/modules/foundation/device-management/client-install';
import type { BackflowResult } from '@/lib/api/modules/evaluation/dataset-backflow';
import { createTrajectoryEvaluationApi } from '@/lib/api/modules/evaluation/trajectory-evaluation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button } from '@/components/shared/ui/button';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { createTraceOperations, hasTracePageFilters, readTracePageFilters, resolveTracePageFilters, tracePageFilterParams, type TraceFilterOptions, type TracePageFilters, type TraceListStatistics, type TraceRun } from '@/lib/api/modules/observation/trace-operations';
import { createVersionManagementApi, type TraceTag } from '@/lib/api/modules/observation/version-management';
import { useI18n } from '@/i18n/provider';
import { formatDurationMs } from '@/lib/shared/trace-duration';

const api = createTraceOperations();
const catalog = createVersionManagementApi();
const identity = createClientInstallApi();
const trajectories = createTrajectoryEvaluationApi();
export function TraceSearch({ projectId }: { projectId: string }) {
  const { t: translate, localeTag } = useI18n();
  const router = useRouter();
  const queryString = useSearchParams().toString();
  const locationHref = queryString ? `/trace?${queryString}` : '/trace';
  const filters = useMemo(() => readTracePageFilters(new URLSearchParams(queryString)), [queryString]);
  const [memoryKey, setMemoryKey] = useState<string>();
  const [choices, setChoices] = useState<TraceFilterOptions>();
  const [choicesError, setChoicesError] = useState<unknown>();

  const [items, setItems] = useState<TraceRun[]>([]);
  const evaluationRequest = useRef<AbortController | null>(null);
  useEffect(() => () => evaluationRequest.current?.abort(), [projectId, queryString]);
  const tagRevision = useRef(0);
  const refreshTaggedPage = useRef<(() => void) | undefined>(undefined);
  const { page, size, ...filterOptions } = filters;
  const pageNumber = Number(page ?? 1);
  const pageSize = Number(size ?? 20);
  const [hasMore, setHasMore] = useState(false);
  const { selected, setSelected, filtersOpen, setFiltersOpen, bindAccount } = useTraceListSession();
  const [backflowSelection, setBackflowSelection] = useState<readonly string[]>();
  const [backflowReceipt, setBackflowReceipt] = useState<BackflowResult>();
  const [showImport, setShowImport] = useState(false);
  const [defaultFiltersOpen] = useState(() => !!filters.filters);
  const showFilters = filtersOpen ?? defaultFiltersOpen;
  const [loading, setLoading] = useState(true);
  const [tags, setTags] = useState<TraceTag[]>([]);
  const [tagError, setTagError] = useState<unknown>();
  const [error, setError] = useState<unknown>();
  const [revision, setRevision] = useState(0);
  const [inputError, setInputError] = useState<unknown>();
  const [statsResult, setStatsResult] = useState<{ key: string; data: TraceListStatistics }>();
  const [statsError, setStatsError] = useState<unknown>();
  const [statsRetry, setStatsRetry] = useState(0);
  const filterKey = JSON.stringify(filterOptions);
  const stats = statsResult?.key === filterKey ? statsResult.data : undefined;
  const clauses = useMemo(() => {
    try { return filters.filters ? parseTraceClauses(filters.filters) : []; } catch { return []; }
  }, [filters.filters]);

  useEffect(() => {
    const active = new AbortController();
    void identity.identity(projectId, active.signal).then(result => {
      if (active.signal.aborted) return;
      const key = `trace.filters.v2:${projectId}:${encodeURIComponent(result.principalId)}`;
      bindAccount(key);
      try {
        const stored = sessionStorage.getItem(key);
        if (stored && !location.search) window.history.replaceState(null, '', location.pathname + '?' + stored);
      } catch {}
      setMemoryKey(key);
    }, () => {});
    return () => active.abort();
  }, [projectId, bindAccount]);

  useEffect(() => {
    if (!memoryKey) return;
    try { sessionStorage.setItem(memoryKey, location.search.slice(1)); } catch {}
  }, [queryString, memoryKey]);

  useEffect(() => {
    const active = new AbortController();
    setChoicesError(undefined);
    setTagError(undefined);
    void catalog.tags(projectId, active.signal).then(
      result => { if (!active.signal.aborted) setTags(result); },
      failure => { if (!active.signal.aborted) setTagError(failure); },
    );
    void api.filterOptions(projectId, active.signal).then(
      result => { if (!active.signal.aborted) setChoices(result); },
      failure => { if (!active.signal.aborted) setChoicesError(failure); },
    );
    return () => active.abort();
  }, [projectId, revision]);

  useEffect(() => {
    const active = new AbortController();
    const filter = JSON.parse(filterKey) as TracePageFilters;
    let pending = false;
    setItems([]);
    setLoading(true);
    setHasMore(false);
    setError(undefined);
    async function load() {
      if (pending || active.signal.aborted) return;
      pending = true;
      const tagSnapshot = tagRevision.current;
      try {
        const result = await api.page(projectId, resolveTracePageFilters(filter, Date.now()), pageNumber, pageSize, active.signal);
        if (!active.signal.aborted && tagSnapshot === tagRevision.current) {
          setItems(result.items);
          setHasMore(Boolean(result.nextCursor));
          setError(undefined);
        }
      } catch (failure) {
        if (!active.signal.aborted) {
          if (failure instanceof ApiRequestError && failure.status === 401) {
            setSelected([]);
            setBackflowSelection(undefined);
            setBackflowReceipt(undefined);
          }
          setError(failure);
        }
      } finally {
        pending = false;
        if (!active.signal.aborted) {
          if (tagSnapshot !== tagRevision.current) void load();
          else setLoading(false);
        }
      }
    }
    refreshTaggedPage.current = () => { tagRevision.current++; void load(); };
    const refreshVisible = () => { if (document.visibilityState === 'visible') void load(); };
    void load();
    const timer = window.setInterval(refreshVisible, 5_000);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      active.abort();
      refreshTaggedPage.current = undefined;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  }, [projectId, filterKey, pageNumber, pageSize, revision, setSelected]);

  useEffect(() => {
    const active = new AbortController();
    const filter = JSON.parse(filterKey) as TracePageFilters;
    let pending = false;
    setStatsError(undefined);
    async function load() {
      if (pending || active.signal.aborted) return;
      pending = true;
      try {
        const data = await api.statistics(projectId, resolveTracePageFilters(filter, Date.now()), active.signal);
        if (!active.signal.aborted) {
          setStatsResult({ key: filterKey, data });
          setStatsError(undefined);
        }
      } catch (failure) {
        if (!active.signal.aborted) setStatsError(failure);
      } finally {
        pending = false;
      }
    }
    const refreshVisible = () => { if (document.visibilityState === 'visible') void load(); };
    void load();
    const timer = window.setInterval(refreshVisible, 30_000);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      active.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  }, [projectId, filterKey, revision, statsRetry]);

  const setPagination = useCallback((nextPage: number, nextSize: number) => {
    const params = new URLSearchParams(location.search);
    if (nextPage === 1) params.delete('page'); else params.set('page', String(nextPage));
    if (nextSize === 20) params.delete('size'); else params.set('size', String(nextSize));
    window.history.replaceState(null, '', location.pathname + (params.size ? '?' + params : ''));
  }, []);

  useEffect(() => {
    if (!stats) return;
    const lastPage = Math.max(1, Math.ceil(stats.total / pageSize));
    if (pageNumber > lastPage) setPagination(lastPage, pageSize);
  }, [stats, pageSize, pageNumber, setPagination]);

  const refresh = () => setRevision(previous => previous + 1);

  const changeFilters = useCallback((changes: TracePageFilters, reset = false) => {
    setInputError(undefined);
    try {
      const current = readTracePageFilters(new URLSearchParams(location.search));
      const next = reset ? changes : { ...current, ...changes };
      const params = tracePageFilterParams(next);
      if (current.size) params.set('size', current.size);
      const query = params.size ? '?' + params : '';
      if (query !== location.search) window.history.replaceState(null, '', location.pathname + query);
    } catch (failure) {
      setInputError(failure);
    }
  }, []);

  function updateClauses(next: TraceClause[]) {
    changeFilters({ filters: next.length ? JSON.stringify(next) : undefined });
  }

  const returnFilters = new URLSearchParams(Object.entries(filters)).toString();

  function traceHref(item: TraceRun) {
    if (!item.traceId) return analysisHref(item);
    const detailQuery = new URLSearchParams();
    if (item.isSubagent && item.spanId) detailQuery.set('spanId', item.spanId);
    if (returnFilters) detailQuery.set('returnFilters', returnFilters);
    return `/trace/${encodeURIComponent(item.traceId)}${detailQuery.size ? '?' + detailQuery : ''}`;
  }

  function analysisHref(item: TraceRun) {
    return `/diagnosis?${new URLSearchParams({ executionId: item.executionId })}`;
  }

  async function openEvaluation(item: TraceRun) {
    evaluationRequest.current?.abort();
    const controller = evaluationRequest.current = new AbortController();
    const { signal } = controller;
    let destination = traceHref(item);
    try {
      const [exact] = await trajectories.results(projectId, 'experiment', { executionId: item.executionId, limit: 1 }, signal);
      let result = (exact?.executionId ?? exact?.taskId) === item.executionId ? exact : undefined;
      if (!result && item.taskId && item.taskId !== item.executionId && !signal.aborted) {
        const [legacy] = await trajectories.results(projectId, 'experiment', { taskId: item.taskId, limit: 1 }, signal);
        if (legacy?.taskId === item.taskId && (legacy.executionId === item.executionId || (!legacy.executionId && !item.isSubagent))) {
          result = legacy;
        }
      }
      if (result?.evaluatorRunId && result.caseId && (!result.traceId || !item.traceId || result.traceId === item.traceId)) {
        destination = `/experiments/${encodeURIComponent(result.evaluatorRunId)}/cases/${encodeURIComponent(result.caseId)}`;
      }
    } catch {
      // A failed result lookup can still open the Trace itself.
    } finally {
      if (evaluationRequest.current === controller) evaluationRequest.current = null;
    }
    if (!signal.aborted) router.push(destination);
  }

  function togglePage(ids: string[]) {
    setSelected(previous => ids.every(id => previous.includes(id))
      ? previous.filter(id => !ids.includes(id)) : [...new Set([...previous, ...ids])]);
  }

  return <>
    <WorkspaceTopBar title={translate('nav.trace')} actions={<>
      <Button asChild variant="outline" size="sm"><Link href="/observe/collaborations">{translate('web.nav.collaborations')}</Link></Button>
      <Button variant="outline" size="sm" onClick={() => setShowImport(true)}>
        <Download size={15} />{translate('observation.trace-workspace.import-trace')}
      </Button>
    </>} />
    <PageContainer>
      <section aria-label={translate('nav.trace')} className="flex min-h-0 flex-1 flex-col">
        {backflowReceipt && <TraceBackflowNotice result={backflowReceipt} onDismiss={() => setBackflowReceipt(undefined)} />}
        <dl className="mb-4 grid shrink-0 grid-cols-2 gap-3 md:grid-cols-4">
          {[
            ['statTotal', stats?.total.toLocaleString(localeTag)],
            ['statFailed', stats?.failedCount.toLocaleString(localeTag)],
            ['statAvgLatency', stats && formatDurationMs(stats.avgLatencyMs, localeTag)],
            ['statToolErrorRate', stats && `${stats.toolErrorRate.toLocaleString(localeTag)}%`],
          ].map(([label, value]) => <div key={label} className="rounded-md border border-card-border bg-card p-3">
            <dt className="text-xs text-foreground-muted">{translate('tracePage.' + label)}</dt>
            <dd className={`mt-1 text-xl font-semibold tabular-nums ${label === 'statFailed' && stats?.failedCount ? 'text-error' : ''}`}>{value ?? '—'}</dd>
          </div>)}
        </dl>
        {statsError !== undefined && <div role="alert" className="mb-3 flex shrink-0 flex-wrap items-center gap-2 text-xs text-foreground-muted">
          <p>{translate('tracePage.statsError')} {errorMessage(statsError)}</p>
          <Button size="sm" variant="ghost" onClick={() => setStatsRetry(value => value + 1)}>{translate('tracePage.retry')}</Button>
        </div>}
        <div className="mb-2 shrink-0">
          <TraceFilterBar projectId={projectId} filters={filters} clauses={clauses} choices={choices} tags={tags} showFilters={showFilters}
            onToggle={() => setFiltersOpen(!showFilters)} onChange={changeFilters} onRefresh={refresh}
            onReset={() => { setFiltersOpen(false); changeFilters({ ownership: 'all' }, true); }}
            onAdd={clause => updateClauses([...clauses, clause])} onRemove={index => updateClauses(clauses.filter((_, i) => i !== index))} />
        </div>
        {[inputError, choicesError, tagError].filter(failure => failure !== undefined).map((failure, index) =>
          <p key={index} role="alert" className="break-words text-xs text-error">{errorMessage(failure)}</p>)}
        <div className="flex min-h-0 flex-1 flex-col gap-3 lg:flex-row">
          {showFilters && <aside id="trace-filters" className="max-h-48 shrink-0 overflow-auto rounded-md border border-card-border bg-card lg:max-h-none lg:w-60">
            <h2 className="border-b border-card-border px-3 py-2 text-sm font-semibold">{translate('traceFilter.panel')}</h2>
            <div className="p-3"><TraceFilterSidebar projectId={projectId} clauses={clauses} onChange={updateClauses} /></div>
          </aside>}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <TraceListTable projectId={projectId} items={items} loading={loading} total={stats?.total} selection={selected}
              showTraceUser={choices?.users !== undefined}
              availableTags={tags} onTagsChanged={(id, value) => {
                setItems(current => current.map(item => item.executionId === id ? { ...item, tags: value } : item));
                refreshTaggedPage.current?.();
                void catalog.tags(projectId).then(setTags, setTagError);
              }}
              onTagCreated={created => setTags(current => [...current.filter(tag => tag.id !== created.id), created])}
              listError={error !== undefined && <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
                <p role="alert" className="break-words text-error">{errorMessage(error)}</p>
                {error instanceof ApiRequestError && error.status === 401 && <Link href={'/login?' + new URLSearchParams({ returnTo: locationHref })} className="text-primary hover:underline">
                  {translate('observation.trace-workspace.connect-session')}</Link>}
                <Button size="sm" variant="outline" onClick={refresh}>{translate('observation.trace-search.reload')}</Button>
              </div>}
              empty={loading ? <div role="status" className="space-y-2 p-4">
                <span className="sr-only">{translate('observation.trace-search.querying-records')}</span>
                {Array.from({ length: 5 }, (_, index) => <div key={index} aria-hidden className="h-8 w-full animate-pulse rounded-md bg-background-secondary" />)}
              </div> : error === undefined && <EmptyState title={translate('observation.trace-search.no-matching-execution-records')}
                description={hasTracePageFilters(filters) ? translate('tracePage.emptyDescription') : undefined}
                action={hasTracePageFilters(filters) ? <Button size="sm" variant="outline" onClick={() => changeFilters({ ownership: 'all' }, true)}>
                  {translate('tracePage.resetFilters')}
                </Button> : undefined} />}
              sort={filters.sort ?? 'timestamp'} direction={filters.dir ?? 'desc'} hrefFor={traceHref}
              onOpen={href => router.push(href)} onAnalyze={analysisHref} onEvaluate={item => void openEvaluation(item)}
              onSort={sort => changeFilters({ sort: sort === 'timestamp' ? undefined : sort,
                dir: (filters.sort ?? 'timestamp') === sort
                  ? (filters.dir ?? 'desc') === 'desc' ? 'asc' : undefined : sort === 'agent' || sort === 'status' ? 'asc' : undefined })}
              onToggle={id => togglePage([id])} onTogglePage={togglePage} onClear={() => setSelected([])}
              onBackflow={() => setBackflowSelection(selected)} />
            {(items.length > 0 || pageNumber > 1) && <PageFooter className="mt-3 shrink-0 border-0 pt-0">
              <TraceListPagination page={pageNumber} size={pageSize} total={stats?.total} itemCount={items.length} hasMore={hasMore}
                onPage={next => setPagination(next, pageSize)} onSize={next => setPagination(1, next)} />
            </PageFooter>}
          </div>
        </div>
        {backflowSelection && <TraceListBackflowDialog projectId={projectId} selection={backflowSelection}
          onClose={() => setBackflowSelection(undefined)} onSaved={result => { setSelected([]); setBackflowReceipt(result); }} />}
        {showImport && <TraceImportDialog projectId={projectId} onClose={() => setShowImport(false)} onImported={refresh} />}
      </section>
    </PageContainer>
  </>;
}
