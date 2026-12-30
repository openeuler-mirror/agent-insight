'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Database, RefreshCw, Upload } from 'lucide-react';
import { TraceRejudgePanel } from '@/components/modules/evaluation/TraceRejudgePanel';
import { TraceBackflowNotice, TraceDatasetBackflow } from '@/components/modules/evaluation/TraceDatasetBackflow';
import { ExecutionEvidence } from './ExecutionEvidence';
import { TraceListTagCell } from './TraceListTagCell';
import { TraceFrameworkTag } from './TraceSystemTag';
import { TraceInferenceButton, TraceInferenceOrigin } from './TraceInferenceAnalysis';
import { TraceTimeline, type TraceViewState } from './TraceTimeline';
import { useRelatedTeamAgents } from './TeamTracePanel';
import { SmartViewerConfigProvider } from './SmartViewer';
import { TraceCopy, tracePayloadDialogClass } from './TraceSpanDetails';
import { Button } from '@/components/shared/ui/button';
import { StatusBadge } from '@/components/shared/feedback/StatusBadge';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { PageContainer } from '@/components/shared/layout/PageContainer';
import { createObservationClient, type TeamTraceView, type TraceDetail } from '@/lib/api/modules/observation/observation';
import type { BackflowResult } from '@/lib/api/modules/evaluation/dataset-backflow';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { useI18n } from '@/i18n/provider';
import { createExecutionEvidence, type ExecutionReliability } from '@/lib/api/modules/observation/execution-evidence';
import { createTraceOperations, type ExecutionTag } from '@/lib/api/modules/observation/trace-operations';
import { createVersionManagementApi, type TraceTag } from '@/lib/api/modules/observation/version-management';
import { indexTraceSpans, jiuwenTraceViews, spanNumber, spanText, isTeamAgent, teamAgentRows, teamTraceView, traceOwningAgent, traceChildAgent, traceDescendants, traceUsage } from '@/lib/modules/observation/trace-detail';
import { isTraceInferenceAvailable } from '@/lib/modules/observation/trace-inference';
import { formatDurationMs } from '@/lib/shared/trace-duration';
import type { TraceRecoveryScope } from '@/lib/modules/observation/trace-reliability';

const api = createObservationClient();
const evidenceApi = createExecutionEvidence();
const traceApi = createTraceOperations();
const versions = createVersionManagementApi();
type DetailAction = 'dataset' | 'evaluation';

function isHistoryTeam(detail?: TraceDetail) {
  const root = detail?.spans.find(span => span.spanId === detail.rootSpanId);
  return root?.attributes['evaluation.team.evidence'] === 'team.history.get' &&
    root.attributes['openjiuwen.execution.subject.kind'] === 'team_leader';
}

function useTraceReliability(projectId: string, executionId?: string, revision?: string, refreshedAt?: number) {
  const [results, setResults] = useState<Record<string, ExecutionReliability>>({});
  const [failed, setFailed] = useState<{ executionId: string; error: unknown }>();
  useEffect(() => {
    if (!executionId || !revision) return;
    const active = new AbortController();
    void evidenceApi.reliability(projectId, executionId, active.signal).then(
      value => {
        if (active.signal.aborted || value.executionId !== executionId) return;
        setResults(previous => ({ ...previous, [executionId]: value }));
        setFailed(previous => previous?.executionId === executionId ? undefined : previous);
      },
      error => {
        if (active.signal.aborted) return;
        setFailed({ executionId, error });
        setResults(previous => {
          if (!previous[executionId]) return previous;
          const updated = { ...previous };
          delete updated[executionId];
          return updated;
        });
      },
    );
    return () => active.abort();
  }, [projectId, executionId, revision, refreshedAt]);
  return { results, error: failed?.executionId === executionId ? failed?.error : undefined };
}

export function TraceWorkspace({ projectId, initialTraceId, initialSpanId, returnHref, workflowTaskId, inferenceOrigin }: {
  projectId: string;
  initialTraceId: string;
  initialSpanId?: string;
  returnHref: string;
  workflowTaskId?: string;
  inferenceOrigin?: string;
}) {
  const { t: translate, localeTag } = useI18n();
  const [detail, setDetail] = useState<TraceDetail>();
  const [supplement, setSupplement] = useState<{ projectId: string; view: TeamTraceView }>();
  const [detailLoading, setDetailLoading] = useState(false);
  const [spanPageLoading, setSpanPageLoading] = useState(false);
  const [spanPageError, setSpanPageError] = useState<unknown>();
  const spanPageRequest = useRef<AbortController | undefined>(undefined);
  const [detailError, setDetailError] = useState<unknown>();
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [refreshInterval, setRefreshInterval] = useState(5);
  const [lastRefreshed, setLastRefreshed] = useState<number>();
  const [focusedAgentId, setFocusedAgentId] = useState<string>();
  const [action, setAction] = useState<DetailAction>();
  const [backflowReceipt, setBackflowReceipt] = useState<BackflowResult>();
  const [tagBindings, setTagBindings] = useState<{ executionId: string; tags: ExecutionTag[] }>();
  const bindingRead = useRef<AbortController | undefined>(undefined);
  const [availableTags, setAvailableTags] = useState<TraceTag[]>([]);
  const actionDialog = useRef<HTMLDialogElement>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string>();
  const detailRequest = useRef<AbortController | undefined>(undefined);
  const exportRequest = useRef<AbortController | undefined>(undefined);

  const [agentViews] = useState(() => new Map<string, TraceViewState>());
  const refreshDetail = useCallback(async () => {
    if (detailRequest.current) return;
    const controller = detailRequest.current = new AbortController();
    setDetailLoading(true);
    try {
      let value = await api.spanPage(projectId, initialTraceId, { focus: initialSpanId }, controller.signal);
      if (controller.signal.aborted) return;
      // A page cuts across Agent boundaries. Complete bounded team snapshots
      // before showing branch totals. Larger traces retain cursor navigation.
      if (value.nextSpanCursor && (value.spanCount ?? Infinity) <= 1000 &&
          isTeamAgent(value.spans.find(span => span.spanId === value.rootSpanId))) {
        value = await api.detail(projectId, initialTraceId, controller.signal);
        if (controller.signal.aborted) return;
      }
      setDetail(previous => previous?.traceId === value.traceId && previous.revision === value.revision &&
        previous.indexing === value.indexing ? previous : value);
      setDetailError(undefined);
      setLastRefreshed(Date.now());
      if (!isHistoryTeam(value)) { setSupplement(undefined); return; }
      // Present the archive immediately, even when the native source is slow or offline.
      const base = { traceId: value.traceId, traceRevision: value.revision };
      let view: TeamTraceView;
      if ((value.spanCount ?? value.spans.length) > 1000) view = { ...base, state: 'history', reason: 'limit' };
      else if (value.indexing || value.nextSpanCursor) view = { ...base, state: 'pending' };
      else {
        try {
          const result = await api.teamView(projectId, initialTraceId, controller.signal);
          view = result.traceId === value.traceId && result.traceRevision === value.revision
            ? result : { ...base, state: 'pending' };
        } catch {
          view = { ...base, state: 'unavailable' };
        }
      }
      if (!controller.signal.aborted) setSupplement(previous => previous?.projectId === projectId &&
        previous.view.state === 'native' && view.state === 'native' && previous.view.revision === view.revision
        ? previous : { projectId, view });
    } catch (failure) {
      if (!controller.signal.aborted) {
        setSupplement(undefined);
        setDetailError(failure);
        if (failure instanceof ApiRequestError && [401, 403, 404].includes(failure.status)) setDetail(undefined);
      }
    } finally {
      if (detailRequest.current === controller) detailRequest.current = undefined;
      if (!controller.signal.aborted) setDetailLoading(false);
    }
  }, [projectId, initialTraceId, initialSpanId]);

  async function loadMoreSpans() {
    if (!detail?.nextSpanCursor || spanPageRequest.current) return;
    const controller = spanPageRequest.current = new AbortController();
    const cursor = detail.nextSpanCursor;
    setSpanPageLoading(true);
    setSpanPageError(undefined);
    try {
      const value = await api.spanPage(projectId, initialTraceId, { cursor }, controller.signal);
      if (!controller.signal.aborted) setDetail(previous => {
        if (!previous || value.revision !== previous.revision || previous.nextSpanCursor !== cursor) return previous;
        const merged = new Map(previous.spans.map(span => [span.spanId, span]));
        for (const span of value.spans) {
          const prior = merged.get(span.spanId);
          merged.set(span.spanId, prior ? {
            ...span, attributes: { ...prior.attributes, ...span.attributes },
          } : span);
        }
        return { ...previous, spans: [...merged.values()], nextSpanCursor: value.nextSpanCursor };
      });
    } catch (failure) {
      if (!controller.signal.aborted) {
        if (failure instanceof ApiRequestError && failure.details.code === 'TRACE_SPAN_PAGE_STALE') await refreshDetail();
        else setSpanPageError(failure);
      }
    } finally {
      if (spanPageRequest.current === controller) spanPageRequest.current = undefined;
      if (!controller.signal.aborted) setSpanPageLoading(false);
    }
  }

  useEffect(() => {
    // A complete team snapshot already contains the focused member. Keep the
    // workspace mounted while updating the URL, including browser history.
    setDetail(previous => previous?.traceId === initialTraceId && !previous.nextSpanCursor &&
      isTeamAgent(previous.spans.find(span => span.spanId === previous.rootSpanId)) ? previous : undefined);
    setDetailError(undefined);
    setLastRefreshed(undefined);
    setSpanPageError(undefined);
    setSpanPageLoading(false);
    setExporting(false); setExportError(undefined);
    void refreshDetail();
    return () => {
      detailRequest.current?.abort(); detailRequest.current = undefined;
      spanPageRequest.current?.abort(); spanPageRequest.current = undefined;
      exportRequest.current?.abort();
    };
  }, [refreshDetail, initialTraceId]);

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

  const revision = detail?.revision;
  useEffect(() => {
    if (!revision || window.location.hash !== '#trace-rejudge') return;
    setAction('evaluation');
  }, [revision]);

  useEffect(() => {
    if (action === 'evaluation' && !actionDialog.current?.open) actionDialog.current?.showModal();
  }, [action]);

  async function exportDetail(traceId: string) {
    const controller = exportRequest.current = new AbortController();
    setExporting(true); setExportError(undefined);
    try {
      let content = await api.exportTrace(projectId, traceId, controller.signal);
      if (team && childAgent && agentId) {
        const { format, version, spans } = JSON.parse(await content.text()) as {
          format: string; version: number; spans: TraceDetail['spans'];
        };
        const rows = teamAgentRows(indexTraceSpans(spans, agentId), agentId);
        if (!rows.length) throw new Error(translate('traceAgent.exportChanged'));
        // Preserve raw nesting, including internal events. Only detach the exported root.
        const branch = rows.map(({ span }) => span.spanId === agentId ? { ...span, parentSpanId: undefined } : span);
        content = new Blob([JSON.stringify({ format, version, traceId, spans: branch })], { type: 'application/json' });
      }
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(content);
      const download = document.createElement('a');
      download.href = url;
      download.download = team && childAgent ? `trace-${traceId}-${agentId}.json` : `trace-${traceId}.json`;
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

  const historyTeam = isHistoryTeam(detail);
  const view = historyTeam && supplement?.projectId === projectId && supplement.view.traceId === initialTraceId &&
    supplement.view.traceRevision === revision ? supplement.view : undefined;
  const native = view?.state === 'native' ? view : undefined;
  const timelineSpans = useMemo(() => native?.spans ?? (detail?.displayUserSpan
    ? [...detail.spans, detail.displayUserSpan] : detail?.spans ?? []), [detail, native]);
  const anchor = detail?.spans.find(span => span.spanId === detail.rootSpanId);
  const links = useRelatedTeamAgents(projectId, historyTeam ? undefined : anchor, revision, true);
  const index = useMemo(() => indexTraceSpans(links.spans.length ? [...timelineSpans, ...links.spans] : timelineSpans,
    detail?.rootSpanId), [timelineSpans, detail?.rootSpanId, links.spans]);
  const traceRoot = index.byId.get(index.rootId ?? '')?.span;
  const team = isTeamAgent(traceRoot);
  const focusOwner = team && initialSpanId ? traceOwningAgent(index, initialSpanId) : initialSpanId;
  const childAgent = focusOwner ? traceChildAgent(index, focusOwner) : undefined;
  const agentId = childAgent?.spanId ?? index.rootId;
  const fields = (childAgent ?? traceRoot)?.attributes ?? {};
  const framework = spanText(fields['agent_insight.framework'], fields['agent.framework'], fields.framework, traceRoot?.attributes['agent_insight.framework']);
  const scopedSpans = useMemo(() => childAgent ? [childAgent, ...traceDescendants(index, childAgent.spanId).map(row => row.span)]
    : timelineSpans, [childAgent, index, timelineSpans]);
  const archiveComplete = !detail?.nextSpanCursor && !detail?.indexing;
  const paneIndex = useMemo<ReturnType<typeof teamTraceView>>(() => team && agentId ? teamTraceView(index, agentId, initialSpanId, archiveComplete)
    : childAgent ? indexTraceSpans(scopedSpans, childAgent.spanId) : index, [team, agentId, initialSpanId, childAgent, scopedSpans, index, archiveComplete]);
  const branchSpans = useMemo(() => paneIndex.items.map(item => item.span), [paneIndex]);
  const usage = useMemo(() => traceUsage(branchSpans, childAgent ?? traceRoot), [branchSpans, childAgent, traceRoot]);
  const totalTokens = team || childAgent ? usage.total : detail?.summaryTokens ?? usage.total;
  const viewKey = team ? JSON.stringify([projectId, initialTraceId, revision, agentId]) : undefined;
  const unresolved = team ? paneIndex.items.filter(item => item.kind === 'skill' && item.span.attributes['agent_insight.skill.owner_unresolved']).length : 0;
  const parentAgent = childAgent && ancestorAgent(index, childAgent.spanId);
  const childSpanId = childAgent?.spanId;
  const executionId = childSpanId ? initialTraceId + ':' + childSpanId : initialTraceId;
  const focused = focusedAgentId && focusedAgentId !== paneIndex.rootId ? paneIndex.byId.get(focusedAgentId) : undefined;
  const focusedTraceId = focused?.span.traceId ?? initialTraceId;
  const focusedExecutionId = focused?.kind !== 'agent' ? undefined : focusedTraceId === initialTraceId
    ? initialTraceId + ':' + focusedAgentId : focused.span.parentSpanId === index.rootId ? focusedTraceId : focusedAgentId;
  const primaryEvidence = useTraceReliability(projectId, executionId, revision, lastRefreshed);
  const childEvidence = useTraceReliability(projectId, focusedExecutionId, revision, lastRefreshed);
  const reliability = primaryEvidence.results[executionId];
  const reliabilityError = focusedExecutionId ? childEvidence.error : primaryEvidence.error;
  const evidenceExecutionId = focusedExecutionId ?? executionId;
  const recoveryScopes = useMemo(() => {
    const scopes: TraceRecoveryScope[] = [];
    if (paneIndex.rootId && reliability?.markers?.length) scopes.push({ spanId: paneIndex.rootId, markers: reliability.markers });
    for (const [id, result] of Object.entries(childEvidence.results)) {
      const spanId = id.slice(initialTraceId.length + 1);
      if (id !== executionId && paneIndex.byId.has(spanId) && result.markers?.length) scopes.push({ spanId, markers: result.markers });
    }
    return scopes;
  }, [childEvidence.results, initialTraceId, executionId, paneIndex, reliability]);
  useEffect(() => {
    if (!revision) return;
    const active = bindingRead.current = new AbortController();
    void traceApi.tags(projectId, executionId, active.signal).then(value => {
      if (!active.signal.aborted) setTagBindings({ executionId, tags: value });
    }).catch(() => {});
    return () => active.abort();
  }, [projectId, executionId, revision, childSpanId]);
  useEffect(() => {
    const active = new AbortController();
    void versions.tags(projectId, active.signal).then(value => {
      if (!active.signal.aborted) setAvailableTags(value);
    }).catch(() => {});
    return () => active.abort();
  }, [projectId]);
  const cost = spanNumber(fields['gen_ai.usage.cost'], fields.cost);
  const jiuwenViews = useMemo(() => !team && !childAgent && !recoveryScopes.length ? jiuwenTraceViews(index, detail) : undefined,
    [index, detail, team, childAgent, recoveryScopes.length]);
  const traceLatency = team || childAgent ? undefined : jiuwenViews?.durationMs ?? detail?.latencyMs;
  const duration = formatDurationMs(traceLatency === undefined ? Number(paneIndex.duration) / 1_000_000 : traceLatency ?? undefined, localeTag);
  const status = detail?.status;
  const anomaly = reliability?.anomalyStatus === 'detected' ? 'abnormal' : reliability?.anomalyStatus;
  const statusLabels = {
    running: 'tracePage.statusRunning', success: 'tracePage.statusNormal', failed: 'tracePage.statusFailed',
    interrupted: 'observation.trace-search.interrupted', timed_out: 'tracePage.statusTimedOut',
  };
  const traceId = detail?.traceId;
  const returnQuery = returnHref.split('?')[1];
  const workflowQuery = new URLSearchParams(returnQuery);
  if (workflowTaskId) workflowQuery.set('taskId', workflowTaskId);
  const spanHref = (id?: string) => {
    const query = new URLSearchParams();
    const source = id && index.byId.get(id)?.span.traceId;
    if (id && source && source !== initialTraceId) {
      query.set('spanId', id.slice(source.length + 1));
      return '/trace/' + encodeURIComponent(source) + '?' + query;
    }
    if (returnQuery) query.set('returnFilters', returnQuery);
    if (workflowTaskId) query.set('workflowTaskId', workflowTaskId);
    if (id && id !== index.rootId) query.set('spanId', id);
    return '/trace/' + encodeURIComponent(initialTraceId) + (query.size ? '?' + query : '');
  };
  const datasetSources = useMemo(() => traceId && revision
    ? [{ traceId, revision, ...(childSpanId ? { spanId: childSpanId } : {}) }]
    : [], [traceId, revision, childSpanId]);
  const actionButton = 'h-7 gap-1.5 px-2.5 text-xs';

  function closeAction() {
    setAction(undefined);
    if (window.location.hash === '#trace-rejudge') history.replaceState(history.state, '', window.location.pathname + window.location.search);
  }

  return <TraceInferenceOrigin.Provider value={inferenceOrigin}><main className="flex min-h-0 min-w-0 flex-1 flex-col">
    <WorkspaceTopBar title={translate('nav.trace')} />
    <PageContainer className="space-y-2.5">
      {backflowReceipt && <TraceBackflowNotice result={backflowReceipt} onDismiss={() => setBackflowReceipt(undefined)} />}
      <section aria-label={translate('observation.trace-workspace.trace-details')} className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="mb-3 flex shrink-0 flex-wrap items-center gap-2 rounded-md border border-border bg-card p-3">
          <Button variant="ghost" size="sm" className="h-7 px-2 text-foreground-muted" asChild>
            <Link href={returnHref}><ArrowLeft className="size-3.5" aria-hidden />{translate('tracePage.backToList')}</Link>
          </Button>
          {workflowTaskId && framework === 'dify' && <Button variant="ghost" size="sm" className="h-7 px-2 text-foreground-muted" asChild>
            <Link href={'/trace?' + workflowQuery}><ArrowLeft className="size-3.5" aria-hidden />{translate('tracePage.backToWorkflow')}</Link>
          </Button>}
          {childAgent && <Button variant="ghost" size="sm" className="h-7 px-2 text-foreground-muted" asChild>
            <Link href={spanHref(team ? undefined : parentAgent)}><ArrowLeft className="size-3.5" aria-hidden />{translate(team ? 'traceAgent.backToMain' : 'traceDetail.parent')}</Link>
          </Button>}
          <span className="h-5 w-px bg-border" aria-hidden />
          {childAgent && <span className="rounded border border-primary-border bg-primary-subtle px-1.5 text-[10px] font-medium text-primary">{translate('common.childAgent')}</span>}
          <span className="inline-flex items-center gap-1 font-mono text-xs text-foreground tabular-nums" title={initialTraceId}>
            <code aria-label="Trace ID">{initialTraceId.length > 15 ? initialTraceId.slice(0, 8) + '…' + initialTraceId.slice(-6) : initialTraceId}</code>
            <TraceCopy key={initialTraceId} value={initialTraceId} label={translate('traceDetail.copyId')} />
          </span>
          {status && <StatusBadge title={status === 'timed_out' ? translate('tracePage.statusTimedOutHint') : undefined}
            status={status === 'running' ? 'running' : status === 'failed' ? 'error' : status === 'interrupted' ? 'cancelled' : status === 'timed_out' ? 'warning' : 'success'}
            label={translate(statusLabels[status])} />}
          {(anomaly === 'abnormal' || anomaly === 'detecting') &&
            <StatusBadge status={anomaly === 'detecting' ? 'running' : 'error'} label={translate('tracePage.anomalyBadge.' + anomaly)} />}
          <TraceFrameworkTag framework={framework} />
          {native && <Link href={'/trace/' + encodeURIComponent(native.sourceTraceId)} prefetch={false}
            title={translate('traceAgent.nativeHint')} className="rounded border border-primary-border bg-primary-subtle px-1.5 py-0.5 text-xs text-primary hover:underline">
            {translate('traceAgent.nativeLink')} ↗
          </Link>}
          {traceId && <TraceListTagCell key={executionId} projectId={projectId} executionId={executionId} mode="button"
            tags={tagBindings?.executionId === executionId ? tagBindings.tags : undefined} availableTags={availableTags}
            onTagsChanged={(id, updated) => { bindingRead.current?.abort(); setTagBindings({ executionId: id, tags: updated }); }}
            onTagCreated={tag => setAvailableTags(previous => [...previous, tag])} />}
          {traceId && <span className="h-5 w-px bg-border" aria-hidden />}
          {totalTokens !== undefined && <MetricPill label={translate('tracePage.metricTokens')} value={totalTokens.toLocaleString(localeTag)} />}
          {traceId && <MetricPill label={translate('tracePage.metricDuration')} value={duration} />}
          {cost !== undefined && <MetricPill label={translate('tracePage.metricCost')} value={'$' + cost.toFixed(4)} />}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {traceId && <Button size="sm" variant={canAutoRefresh && autoRefresh ? 'default' : 'outline'} className={actionButton}
              disabled={!canAutoRefresh} aria-pressed={!!canAutoRefresh && autoRefresh}
              title={!canAutoRefresh ? translate('tracePage.autoRefreshUnavailable') : undefined} onClick={() => setAutoRefresh(value => !value)}>
              <RefreshCw className="size-3.5" aria-hidden />{translate(canAutoRefresh && autoRefresh ? 'tracePage.autoRefresh' : 'tracePage.paused')}
            </Button>}
            {!!canAutoRefresh && autoRefresh && <select className="h-7 rounded-md border border-input bg-background px-2 text-xs"
              aria-label={translate('tracePage.refreshInterval')} value={refreshInterval} onChange={event => setRefreshInterval(Number(event.target.value))}>
              {[5, 10, 30, 60].map(seconds => <option key={seconds} value={seconds}>{seconds}s</option>)}
            </select>}
            {lastRefreshed !== undefined && <TraceRefreshTime key={lastRefreshed} timestamp={lastRefreshed} />}
            <Button size="sm" variant="outline" className="size-7 px-0" disabled={detailLoading}
              aria-label={translate('tracePage.refreshNow')} title={translate('tracePage.refreshNow')} onClick={() => void refreshDetail()}>
              <RefreshCw className="size-3.5" aria-hidden />
            </Button>
            {traceId && <>
              <span className="h-5 w-px bg-border" aria-hidden />
              <Button size="sm" variant="outline" className={actionButton} onClick={() => setAction('dataset')}>
                <Database className="size-3.5" aria-hidden />{translate('traceDetail.addDataset')}
              </Button>
              <Button size="sm" variant="outline" className={actionButton} asChild>
                <Link href={'/observe/collaborations?' + new URLSearchParams({ traceId })}>{translate('traceDetail.callGraph')}</Link>
              </Button>
              {detail && isTraceInferenceAvailable(framework, team ? branchSpans : detail.spans) && <TraceInferenceButton className={actionButton}
                source={{ scope: 'trace', spans: team ? branchSpans : detail.spans, loadMore: detail.nextSpanCursor ? loadMoreSpans : undefined,
                  loading: spanPageLoading, loadError: spanPageError === undefined ? undefined : errorMessage(spanPageError) }} />}
              <Button size="sm" className={actionButton} asChild>
                <Link href={'/diagnosis?' + new URLSearchParams({ executionId: executionId })}>
                  {translate(team ? childSpanId ? 'diagnosis.team.member' : 'diagnosis.team.all' : 'tracePage.diagnosis')}
                </Link>
              </Button>
              {team && childSpanId && <Button size="sm" variant="outline" className={actionButton} asChild>
                <Link href={'/diagnosis?' + new URLSearchParams({ executionId: initialTraceId })}>{translate('diagnosis.team.all')}</Link>
              </Button>}
              <Button size="sm" variant="outline" className={actionButton} disabled={exporting} onClick={() => void exportDetail(traceId)}>
                <Upload className="size-3.5" aria-hidden />{translate(exporting ? 'observation.trace-workspace.exporting' : team && childAgent ? 'traceAgent.branchExport' : 'observation.trace-workspace.export-trace')}
              </Button>
            </>}
          </div>
        </header>
        {team && !childAgent && (links.incomplete || index.items.some(item => isTeamAgent(item.span) && !paneIndex.byId.has(item.span.spanId))) &&
          <p role="status" className="text-xs text-warning">{translate('traceAgent.unlinkedMembers')}</p>}
        {historyTeam && view?.state !== 'native' && !detailError && <div role="status" className="mb-1 flex items-center gap-2 text-xs text-foreground-muted">
          <span>{translate(!view ? 'traceAgent.linking' : view.state === 'conflict'
            ? view.reason === 'multiple' ? 'traceAgent.multipleSources' : 'traceAgent.mismatch'
            : view.state === 'unavailable' ? 'traceAgent.unavailable' : view.state === 'pending'
              ? 'traceAgent.pendingSource' : view.reason === 'limit' ? 'traceAgent.viewLimit' : 'traceAgent.historyOnly')}</span>
          {view && view.reason !== 'limit' &&
            <button className="text-primary hover:underline disabled:opacity-50" disabled={detailLoading}
              onClick={() => void refreshDetail()}>{translate('tracePage.refreshNow')}</button>}
        </div>}
        {!!paneIndex.taskConflicts?.length &&
          <details className="mb-1 text-xs text-warning">
            <summary className="cursor-pointer">{translate('traceAgent.ambiguousTasks')}</summary>
            {paneIndex.taskConflicts.map(({ id, members }) => <p className="break-words py-1" key={id}>
              {[id, ...members].join(' · ')}
            </p>)}
          </details>}
        {(!historyTeam || native) && paneIndex.missingReceipt &&
          <p role="status" className="mb-1 text-xs text-foreground-muted">{translate('traceAgent.unknownTasks')}</p>}
        {team && detail?.nextSpanCursor && <p role="status" className="text-xs text-foreground-muted">{translate('traceAgent.partialBranch')}</p>}
        {exportError && <p role="alert" className="break-words text-sm text-error">{exportError}</p>}
        {detailError !== undefined && <div role="alert" className="break-words rounded-md border border-error-border bg-error-subtle p-3 text-sm text-error">
          <p>{errorMessage(detailError)}</p>
          {detailError instanceof ApiRequestError && detailError.status === 401 &&
            <Link className="mt-2 inline-block underline" href={'/login?' + new URLSearchParams({ returnTo: spanHref(initialSpanId) })}>
              {translate('observation.trace-workspace.connect-a-session-and-try-again')}</Link>}
        </div>}
        {reliability?.faults.length && status === 'failed' ? <details className="rounded-md border border-error-border bg-error-subtle p-3 text-sm text-error">
          <summary className="cursor-pointer font-semibold">{translate('tracePage.failureDetails')}</summary>
          <ul className="space-y-1 pt-2">{reliability.faults.map((fault, index) => <li key={index}>
            <strong>{fault.faultType}</strong>{fault.summary && ' · ' + fault.summary}
          </li>)}</ul>
        </details> : null}
        <h2 className="mb-2 shrink-0 text-sm font-semibold text-foreground">
          {translate(jiuwenViews ? 'traceTree.jiuwenTrace' : 'tracePage.executionTrace')}
        </h2>
        {detail && detail.spans.length > 0 ? <SmartViewerConfigProvider jsonCollapsed={framework?.trim().toLowerCase() === 'langfuse-langgraph' ? false : 2}>
          <TraceTimeline key={viewKey} viewKey={viewKey} teamLinks={links} views={agentViews} index={paneIndex} fullIndex={index} projectId={projectId} initialSpanId={initialSpanId} traceLatencyMs={traceLatency}
          jiuwenViews={jiuwenViews} summaryTokens={team || childAgent ? undefined : detail.summaryTokens}
          recoveryScopes={recoveryScopes} recoveryArchiveComplete={archiveComplete} onAgentFocus={setFocusedAgentId}
          spanHref={spanHref} revision={detail.revision} loadSpanPage={detail.nextSpanCursor ? loadMoreSpans : undefined}
          spanPageLoading={spanPageLoading} spanPageError={spanPageError === undefined ? undefined : errorMessage(spanPageError)}
          evidence={<div className="space-y-3">
            {reliabilityError !== undefined && <p role="alert" className="break-words text-xs text-error">{errorMessage(reliabilityError)}</p>}
            {unresolved > 0 && <p className="text-xs text-foreground-muted">{translate('traceAgent.pendingSkills', { count: unresolved })}</p>}
            <ExecutionEvidence key={evidenceExecutionId} projectId={projectId} traceId={focusedTraceId} executionId={evidenceExecutionId} />
            <div className="flex flex-wrap gap-1.5">
              <Button variant="outline" size="sm" id="trace-rejudge" onClick={() => setAction('evaluation')}>
                {translate('evaluation.traceRejudgePanel.reEvaluateResult')}
              </Button>
              <Button variant="outline" size="sm" asChild>
                <Link href={'/diagnosis?' + new URLSearchParams({ executionId })}>{translate('observation.trace-workspace.start-diagnosis')}</Link>
              </Button>
            </div>
          </div>} />
        </SmartViewerConfigProvider> : <p role={detailLoading ? 'status' : undefined} className="rounded-md border border-border bg-card p-5 text-sm text-foreground-muted">
          {translate(detailLoading || !detailError && !detail ? 'observation.trace-workspace.loading-details' : 'tracePage.noTrace')}
        </p>}
        <dialog ref={actionDialog} onClose={closeAction} aria-labelledby="trace-action-title" className={tracePayloadDialogClass}>
          <header className="mb-3 flex items-center justify-between gap-2">
            <h3 id="trace-action-title" className="font-semibold">{translate('evaluation.traceRejudgePanel.reEvaluateResult')}</h3>
            <Button size="sm" variant="outline" onClick={() => actionDialog.current?.close()}>{translate('common.close')}</Button>
          </header>
          {traceId && revision && action === 'evaluation' && <TraceRejudgePanel projectId={projectId} trace={{ traceId, revision }} />}
        </dialog>
        {traceId && revision && action === 'dataset' && <TraceDatasetBackflow projectId={projectId} sources={datasetSources}
          onClose={closeAction} onSaved={setBackflowReceipt} />}
      </section>
    </PageContainer>
  </main></TraceInferenceOrigin.Provider>;
}

function ancestorAgent(index: ReturnType<typeof indexTraceSpans>, spanId: string) {
  for (let parent = index.rowById.get(spanId)?.parentId; parent; parent = index.rowById.get(parent)?.parentId) {
    const row = index.byId.get(parent);
    if (row?.kind === 'agent') return row.span.spanId;
  }
  return index.rootId;
}

function TraceRefreshTime({ timestamp }: { timestamp: number }) {
  const { t } = useI18n();
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - timestamp) / 1000)), 1_000);
    return () => window.clearInterval(timer);
  }, [timestamp]);
  return <span className="whitespace-nowrap text-xs tabular-nums text-foreground-muted">
    {elapsed === 0 ? t('tracePage.justNow') : t('tracePage.secondsAgo', { s: elapsed })}
  </span>;
}

function MetricPill({ label, value }: { label: string; value: string }) {
  return <span className="inline-flex items-baseline gap-1 text-xs">
    <span className="text-foreground-muted">{label}</span>
    <span className="font-semibold text-foreground tabular-nums">{value}</span>
  </span>;
}
