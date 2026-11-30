'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, ArrowLeft, ChevronRight, Download, FileJson, LogIn, Moon, RefreshCw, Sun, Upload } from 'lucide-react';
import { TraceRejudgePanel } from '@/components/evaluation/TraceRejudgePanel';
import { TraceDatasetBackflow } from '@/components/evaluation/TraceDatasetBackflow';
import { ExecutionEvidence } from './ExecutionEvidence';
import { TraceTagEditor } from './TraceTagEditor';
import { TraceImportDialog } from './TraceImportDialog';
import { TraceTimeline } from './TraceTimeline';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/feedback/EmptyState';
import { PageContainer, PageHeader } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';
import { ApiRequestError, createObservationClient, errorMessage, type TraceDetail, type TraceImportResult, type TraceSummary } from '@/lib/api/observation';
import { useTheme } from '@/lib/client/theme-context';
import { useI18n } from '@/i18n/provider';

const api = createObservationClient();
const formatTime = (localeTag: string, value: string) => {
  const time = new Date(value);
  return Number.isNaN(time.valueOf()) ? value : time.toLocaleString(localeTag, { hour12: false });
};

export function TraceWorkspace({ projectId, initialTraceId, initialSpanId }: {
  projectId: string;
  initialTraceId?: string;
  initialSpanId?: string;
}) {
  const { t: translate, localeTag } = useI18n();
  const router = useRouter();
  const { isDark, toggleTheme } = useTheme();
  const [backflowSelection, setBackflowSelection] = useState<string[]>([]);
  const [traces, setTraces] = useState<TraceSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [needsLogin, setNeedsLogin] = useState(false);
  const [detail, setDetail] = useState<TraceDetail>();
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<unknown>();
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [refreshInterval, setRefreshInterval] = useState(5);
  const [lastRefreshed, setLastRefreshed] = useState<string>();
  const [importOpen, setImportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const listRequest = useRef<AbortController | undefined>(undefined);
  const detailRequest = useRef<AbortController | undefined>(undefined);
  const exportRequest = useRef<AbortController | undefined>(undefined);

  const load = useCallback(async (cursor?: string) => {
    listRequest.current?.abort();
    const controller = listRequest.current = new AbortController();
    setLoading(true); setError(undefined); setNeedsLogin(false);
    try {
      const result = await api.list(projectId, controller.signal, cursor);
      if (controller.signal.aborted) return;
      setTraces(previous => cursor ? [...previous, ...result.items] : result.items);
      setNextCursor(result.nextCursor);
    } catch (failure) {
      if (controller.signal.aborted) return;
      setError(errorMessage(failure));
      setNeedsLogin(failure instanceof ApiRequestError && failure.status === 401);
    } finally { if (!controller.signal.aborted) setLoading(false); }
  }, [projectId]);

  useEffect(() => {
    void load();
    return () => listRequest.current?.abort();
  }, [load]);

  const refreshDetail = useCallback(async () => {
    if (!initialTraceId || detailRequest.current) return;
    const controller = detailRequest.current = new AbortController();
    setDetailLoading(true);
    try {
      const value = await api.detail(projectId, initialTraceId, controller.signal);
      if (controller.signal.aborted) return;
      setDetail(previous => previous?.revision === value.revision && previous.indexing === value.indexing ? previous : value);
      setDetailError(undefined);
      setLastRefreshed(new Date().toISOString());
    } catch (failure) {
      if (!controller.signal.aborted) setDetailError(failure);
    } finally {
      if (detailRequest.current === controller) detailRequest.current = undefined;
      if (!controller.signal.aborted) setDetailLoading(false);
    }
  }, [projectId, initialTraceId]);

  useEffect(() => {
    setDetail(undefined);
    setDetailError(undefined);
    setLastRefreshed(undefined);
    setExporting(false); setExportError(undefined);
    void refreshDetail();
    return () => {
      detailRequest.current?.abort(); detailRequest.current = undefined;
      exportRequest.current?.abort();
    };
  }, [refreshDetail]);

  const waitingForIndex = detailError instanceof ApiRequestError && detailError.details.code === 'TRACE_INDEXING';
  const canAutoRefresh = waitingForIndex || detail?.indexing || detail?.status === 'running' || detail?.status === 'timed_out';
  useEffect(() => {
    if (!autoRefresh || !canAutoRefresh) return;
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void refreshDetail();
    };
    const timer = window.setInterval(refreshWhenVisible, refreshInterval * 1000);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [autoRefresh, canAutoRefresh, refreshDetail, refreshInterval]);

  function refreshAfterImport(result?: TraceImportResult) {
    void load();
    if (!result) return;
    setImportOpen(false);
    setNotice(result.spanCount === undefined
      ? translate('observation.trace-workspace.import-complete-execution-records-and-subagents', { executionCount: String(result.executionCount), subagentCount: String(result.subagentCount) })
      : translate('observation.trace-workspace.import-complete-spans', { spanCount: String(result.spanCount) }));
    router.push(`/trace/${encodeURIComponent(result.rootExecutionId)}`);
  }

  async function exportDetail(traceId: string) {
    const controller = exportRequest.current = new AbortController();
    setExporting(true); setExportError(undefined);
    try {
      const content = await api.exportTrace(projectId, traceId, controller.signal);
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(content);
      const download = document.createElement('a');
      download.href = url;
      download.download = `trace-${traceId}.json`;
      document.body.append(download);
      download.click();
      download.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (failure) {
      if (!controller.signal.aborted) setExportError(errorMessage(failure));
    } finally {
      if (!controller.signal.aborted) setExporting(false);
    }
  }

  return <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
    <WorkspaceNavigation active="/trace" projectId={projectId} />
    <main className="flex min-w-0 flex-1 flex-col">
      <header className="flex h-16 shrink-0 items-center justify-between gap-4 border-b border-border px-6">
        <div className="flex items-center gap-2 text-sm"><span className="text-foreground-muted">{translate('observation.trace-workspace.observe')}</span><ChevronRight size={14} /><span>Trace</span></div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="icon" aria-label={isDark ? translate('observation.trace-workspace.toggle-light-theme') : translate('observation.trace-workspace.toggle-dark-theme')} onClick={toggleTheme}>{isDark ? <Sun /> : <Moon />}</Button>
          <Button variant="ghost" size="sm" asChild><Link href="/login"><LogIn />{translate('observation.trace-workspace.connect-session')}</Link></Button>
        </div>
      </header>
      <PageContainer>
        <PageHeader title="Trace" description={translate('observation.trace-workspace.import-agent-execution-records-and-inspect-the-trace')} actions={<>
          <Button asChild variant="outline"><Link href="/trace?view=search">{translate('observation.trace-workspace.filter-records')}</Link></Button>
          <Button variant="outline" disabled={loading} onClick={() => void load()}><RefreshCw className={loading ? 'animate-spin' : ''} />{translate('observation.trace-workspace.refresh')}</Button>
          <Button onClick={() => { setNotice(undefined); setImportOpen(true); }}><Upload />{translate('observation.trace-workspace.import-trace')}</Button>
        </>} />
        {notice && <p role="status" className="mb-4 rounded-md border border-success-border bg-success-subtle p-3 text-sm text-success">{notice}</p>}
        {error && <div role="alert" className="mb-4 rounded-md border border-error-border bg-error-subtle p-4 text-sm text-error">
          <p className="break-words">{error}</p>{needsLogin && <Link className="mt-2 inline-block underline" href="/login">{translate('observation.trace-workspace.connect-a-session-and-try-again')}</Link>}
        </div>}
        <div className="grid items-start gap-5 xl:grid-cols-[minmax(330px,0.9fr)_minmax(0,1.3fr)]">
          <section aria-label={translate('observation.trace-workspace.trace-list')} className="overflow-hidden rounded-lg border border-border bg-card">
            <div className="flex items-center justify-between border-b border-border px-4 py-3 text-sm"><h2 className="font-medium">{translate('observation.trace-workspace.execution-records')}</h2><span className="text-foreground-muted">{translate('observation.trace-workspace.loaded')}{" "}{traces.length}{" "}{translate('observation.trace-workspace.records')}</span></div>
            {loading && traces.length === 0 ? <p role="status" className="p-8 text-sm text-foreground-muted">{translate('observation.trace-workspace.loading-trace')}</p> : traces.length === 0 ?
              <EmptyState icon={FileJson} title={error ? translate('observation.trace-workspace.execution-records-are-unavailable') : translate('observation.trace-workspace.no-traces-yet')} description={error ? translate('observation.trace-workspace.resolve-the-error-above-then-refresh-the-list') : translate('observation.trace-workspace.import-a-trace-file-to-view-its-execution')} /> :
              <div className="divide-y divide-border">{traces.map(trace => <div key={trace.traceId} className="flex items-center">
                <input type="checkbox" className="ml-3" aria-label={translate('observation.trace-workspace.selected-trace') + trace.traceId} checked={backflowSelection.includes(trace.traceId)} onChange={event => {
                  const checked = event.target.checked;
                  setBackflowSelection(previous => checked ? [...previous, trace.traceId] : previous.filter(id => id !== trace.traceId));
                }} />
                <Link href={`/trace/${encodeURIComponent(trace.traceId)}`} aria-current={initialTraceId === trace.traceId ? 'true' : undefined} className={`block min-w-0 flex-1 p-4 transition-colors hover:bg-background-secondary ${initialTraceId === trace.traceId ? 'bg-primary-subtle' : ''}`}>
                <div className="mb-2 flex items-start justify-between gap-3"><span className="break-words text-sm font-medium">{trace.name || translate('observation.trace-workspace.untitled-trace')}</span><span className="shrink-0 text-xs text-foreground-muted">{trace.spanCount} Spans</span></div>
                <code className="block break-all text-xs text-foreground-secondary">{trace.traceId}</code><time className="mt-2 block text-xs text-foreground-muted">{formatTime(localeTag, trace.startedAt)}</time>
              </Link></div>)}</div>}
            {!!backflowSelection.length && <div className="border-t border-border p-3">
              <TraceDatasetBackflow key={backflowSelection.join(',')} projectId={projectId} sources={backflowSelection.map(traceId => ({ traceId }))} />
            </div>}
            {nextCursor && <div className="border-t border-border p-3"><Button variant="outline" className="w-full" disabled={loading} onClick={() => void load(nextCursor)}>{loading ? translate('observation.trace-workspace.loading') : translate('observation.trace-workspace.load-more')}</Button></div>}
          </section>
          <section aria-label={translate('observation.trace-workspace.trace-details')} className="min-w-0 overflow-hidden rounded-lg border border-border bg-card">
            <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3">
              <h2 className="text-sm font-medium">{translate('observation.trace-workspace.trace-details')}</h2>
              <div className="ml-auto flex flex-wrap items-center gap-3">
                {detail && detail.traceId === initialTraceId && <Button variant="outline" size="sm" disabled={exporting} onClick={() => void exportDetail(detail.traceId)}>
                  <Download />{exporting ? translate('observation.trace-workspace.exporting') : translate('observation.trace-workspace.export-trace')}
                </Button>}
                {detail && <Button variant="outline" size="sm" asChild>
                  <Link href={`/diagnosis-runs/new?${new URLSearchParams({ traceId: detail.traceId })}`}>{translate('observation.trace-workspace.start-diagnosis')}</Link>
                </Button>}
                {detail && <Button variant="outline" size="sm" asChild>
                  <Link href={`/observe/collaborations?${new URLSearchParams({ traceId: detail.traceId })}`}>{translate('observation.trace-workspace.native-call-graph')}</Link>
                </Button>}
                {initialTraceId && <Link className="inline-flex items-center gap-1 text-xs text-foreground-muted hover:text-primary" href="/trace"><ArrowLeft size={13} />{translate('observation.trace-workspace.clear-selection')}</Link>}
              </div>
            </div>
            {initialTraceId && <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-xs">
              <Button size="sm" variant="outline" disabled={detailLoading} onClick={() => void refreshDetail()}>
                {translate('observation.trace-workspace.refresh-detail')}
              </Button>
              {canAutoRefresh && <>
                <Button size="sm" variant="outline" aria-pressed={autoRefresh} onClick={() => setAutoRefresh(value => !value)}>
                  {translate('observation.trace-workspace.auto-refresh')}
                </Button>
                <select className="h-8 rounded-md border border-input bg-background px-2" aria-label={translate('observation.trace-workspace.refresh-interval')}
                  value={refreshInterval} onChange={event => setRefreshInterval(Number(event.target.value))}>
                  {[3, 5, 10, 30].map(seconds => <option key={seconds} value={seconds}>{translate('observation.trace-workspace.refresh-seconds', { seconds })}</option>)}
                </select>
                {!autoRefresh && <span className="text-foreground-muted">{translate('observation.trace-workspace.auto-refresh-paused')}</span>}
              </>}
              {lastRefreshed && <span className="text-foreground-muted">{translate('observation.trace-workspace.last-refreshed', { time: formatTime(localeTag, lastRefreshed) })}</span>}
            </div>}
            {exportError && <p role="alert" className="break-words px-4 pb-2 pt-3 text-sm text-error">{exportError}</p>}
            {detailError !== undefined && <p role="alert" className="break-words p-5 text-sm text-error">{errorMessage(detailError)}</p>}
            {detail ? <>
              <div className="border-b border-border p-4"><code className="break-all text-xs">{detail.traceId}</code><p className="mt-2 text-xs text-foreground-muted">{detail.spans.length}{" "}{translate('observation.trace-workspace.spans-original-nanosecond-precision')}</p></div>
              <div className="border-b border-border p-3">
                <TraceDatasetBackflow key={detail.traceId + ':' + detail.revision} projectId={projectId}
                  sources={[{ traceId: detail.traceId, revision: detail.revision }]} />
              </div>
              <div className="border-b border-border p-3"><TraceRejudgePanel key={detail.traceId + ':' + detail.revision}
                projectId={projectId} trace={{ traceId: detail.traceId, revision: detail.revision }} /></div>
              <TraceTagEditor key={detail.traceId} projectId={projectId} traceId={detail.traceId} />
              <div className="p-3"><ExecutionEvidence key={detail.traceId} projectId={projectId} traceId={detail.traceId} /></div>
              <TraceTimeline spans={detail.spans} initialSpanId={initialSpanId} />
            </> : detailLoading ? <p role="status" className="p-8 text-sm text-foreground-muted">{translate('observation.trace-workspace.loading-details')}</p>
              : detailError === undefined && <EmptyState icon={Activity} title={translate('observation.trace-workspace.select-a-trace')} description={translate('observation.trace-workspace.open-an-execution-from-the-list-to-inspect')} />}
          </section>
        </div>
      </PageContainer>
    </main>
    {importOpen && <TraceImportDialog projectId={projectId} onClose={() => setImportOpen(false)} onImported={refreshAfterImport} />}
  </div>;
}
