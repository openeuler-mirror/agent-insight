'use client';

import Link from 'next/link';
import { AlertTriangle, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Search, SlidersHorizontal, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import { defaultTraceBranches, historyOnly, indexTraceSpans, jiuwenSkillLabel, type jiuwenTraceViews, projectLangfuseDisplayTree, spanPayloadText,
  teamAgentRows, teamDispatchCount, teamTraceView, traceAgentStatistics, traceChildAgent, traceDescendants, traceDisplayDurationMs, traceDurationMs as durationMs, traceOwningAgent,
  traceSpanFailed, traceSpanIsUserMessage, traceSpanName, traceSpanPayload, traceTaskIteration, traceTimelinePercent, traceTimelineRange, traceUsage } from '@/lib/modules/observation/trace-detail';
import { traceSpawnedChild } from '@/lib/modules/observation/trace-event-detail';
import { traceAgentContextKind } from '@/lib/modules/observation/trace-agent-detail';
import { formatDurationMs } from '@/lib/shared/trace-duration';
import { traceModelEvent, traceModelSummary } from '@/lib/modules/observation/trace-model-event';
import { projectTraceRecovery, type TraceRecoveryScope } from '@/lib/modules/observation/trace-reliability';
import { cn } from '@/lib/shared/utils';
import { TraceSpanBadge, TraceSpanDetails, traceSpanIsChain, traceSpanVisualKind } from './TraceSpanDetails';
import type { TeamLinks } from './TeamTracePanel';
import { TraceAgentDetails, type TraceAgentTab } from './TraceAgentDetails';
import { FilterPill, GanttBar, Sep, SPAN_KIND_CLASSES, StatChip, TreeConnector } from './TraceLegacyRows';
import { TraceSpanViewport, type TraceSpanViewportHandle } from './TraceSpanViewport';
import { TraceRasBadge, traceRasName } from './TraceRasDetails';

const pageSize = 200;
const slowMs = 60000;
const spanTokenCell = 'ml-1 w-16 shrink-0 text-right font-mono text-xs tabular-nums text-foreground-muted';
const spanClockCell = 'hidden @min-[600px]/span-tree:inline-block w-28 shrink-0 whitespace-nowrap text-right font-mono text-xs tabular-nums text-foreground-muted';
const spanDurationCell = 'w-24 shrink-0 whitespace-nowrap text-right font-mono text-xs tabular-nums';
const spanStatusCell = 'ml-1 w-2 shrink-0';
const typeOptions = {
  user: { label: 'User' },
  model: { label: 'LLM', accentClass: SPAN_KIND_CLASSES.llm.text },
  tool: { label: 'Tool', accentClass: SPAN_KIND_CLASSES.tool.text },
  task: { label: 'Task', accentClass: SPAN_KIND_CLASSES.task.text },
  chain: { label: 'Chain', accentClass: SPAN_KIND_CLASSES.chain.text },
  skill: { label: 'Skill', accentClass: SPAN_KIND_CLASSES.skill.text },
  ras: { label: 'RAS', accentClass: SPAN_KIND_CLASSES.ras.text },
  span: { label: 'Span' },
} as const;
const statKinds = ['task', 'chain', 'tool', 'skill', 'model', 'ras'] as const;
const noRecoveryScopes: readonly TraceRecoveryScope[] = [];
type SpanIndex = ReturnType<typeof indexTraceSpans>;
type SpanRow = SpanIndex['items'][number];

function spanClock(nanoseconds: bigint | undefined) {
  if (nanoseconds === undefined) return;
  const date = new Date(Number(nanoseconds / 1000000n));
  if (!Number.isFinite(date.getTime())) return;
  const pad = (value: number) => String(value).padStart(2, '0');
  const day = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  const compact = `${day} ${time}`;
  return { dateTime: date.toISOString(), compact, precise: `${date.getFullYear()}-${compact}.${String(date.getMilliseconds()).padStart(3, '0')}` };
}

function SpanClockCell({ row, duration }: { row: SpanRow; duration: string }) {
  const { t } = useI18n();
  if (row.kind !== 'model' && row.kind !== 'tool') return <span className={spanClockCell} aria-hidden />;
  const start = spanClock(row.start);
  const end = spanClock(row.end);
  const title = [
    `${t('traceDetail.spanStarted')} ${start?.precise ?? '-'}`,
    `${t('traceDetail.spanEnded')} ${end?.precise ?? '-'}`,
    `${t('traceTree.spanDuration')} ${duration}`,
  ].join(' · ');
  return start ? <time dateTime={start.dateTime} className={spanClockCell} title={title}>{start.compact}</time>
    : <span className={spanClockCell} title={title}>-</span>;
}

function filterKind(row: SpanRow) {
  if (row.kind === 'message' && traceSpanIsUserMessage(row.span)) return 'user';
  return row.kind === 'span' && traceSpanIsChain(row.span) ? 'chain' : row.kind;
}

function countKinds(rows: readonly SpanRow[]) {
  const counts = { agent: 0, task: 0, model: 0, tool: 0, skill: 0, message: 0, user: 0, ras: 0, span: 0, chain: 0 };
  for (const row of rows) counts[filterKind(row)]++;
  return counts;
}

function matchesSearch(row: SpanRow, term: string) {
  const payload = traceSpanPayload(row.span);
  return [row.span.spanId, row.span.name, traceSpanName(row.span), payload.input, payload.output, payload.content,
    payload.calls, payload.reasoning, payload.prompt].some(item => spanPayloadText(item).toLowerCase().includes(term));
}

function teamRowTokens(index: SpanIndex, total: number | undefined) {
  const tokens = new Map<string, number | undefined>();
  for (const row of index.items) {
    if (row.kind !== 'agent') continue;
    const id = row.span.spanId;
    tokens.set(id, id === index.rootId ? total :
      traceUsage(teamAgentRows(index, id).slice(1).map(item => item.span), row.span).total);
  }
  return tokens;
}

export interface TraceViewState {
  selectedId?: string;
  branchState: Record<string, boolean>;
  allExpanded?: boolean;
  query: string;
  showFilters: boolean;
  kinds: string[];
  minDuration: number;
  minTokens: number;
  slowOnly: boolean;
  errorsOnly: boolean;
  matchIndex: number;
  limit: number;
  scrollTop: number;
}

export function TraceTimeline({ views: agentViews, viewKey, teamLinks, index: archivedIndex, fullIndex: archivedFull, jiuwenViews, projectId, initialSpanId, spanHref, skillVerification, traceLatencyMs, summaryTokens,
  revision, loadSpanPage, spanPageLoading, spanPageError, recoveryScopes = noRecoveryScopes, recoveryArchiveComplete = false, onAgentFocus }: {
  views?: Map<string, TraceViewState>;
  teamLinks?: TeamLinks;
  viewKey?: string;
  index: SpanIndex;
  fullIndex: SpanIndex;
  jiuwenViews?: ReturnType<typeof jiuwenTraceViews>;
  projectId: string;
  initialSpanId?: string;
  skillVerification?: ReactNode;
  traceLatencyMs?: number | null;
  summaryTokens?: number;
  spanHref(id: string): string;
  revision?: string;
  loadSpanPage?: () => void;
  spanPageLoading?: boolean;
  spanPageError?: string;
  recoveryScopes?: readonly TraceRecoveryScope[];
  recoveryArchiveComplete?: boolean;
  onAgentFocus?: (spanId: string | undefined) => void;
}) {
  const { t, localeTag } = useI18n();
  const { index: fullIndex, markers: nodeMarkers } = useMemo(() =>
    projectTraceRecovery(archivedFull, recoveryScopes, marker => traceRasName(t, marker),
      { focusedSpanId: initialSpanId, archiveComplete: recoveryArchiveComplete }),
  [archivedFull, recoveryScopes, recoveryArchiveComplete, t, initialSpanId]);
  const [showFrameworkNodes, setShowFrameworkNodes] = useState(false);
  const sourceIndex = useMemo(() => {
    if (archivedFull === fullIndex) return archivedIndex;
    if (archivedIndex === archivedFull) return fullIndex;
    const root = fullIndex.byId.get(archivedIndex.rootId ?? '');
    if (!root) return archivedIndex;
    if (viewKey) return teamTraceView(fullIndex, root.span.spanId, initialSpanId, recoveryArchiveComplete);
    const spans = [root, ...traceDescendants(fullIndex, root.span.spanId)].map(row => row.span);
    return { ...indexTraceSpans(spans, root.span.spanId), first: archivedIndex.first, duration: archivedIndex.duration };
  }, [archivedIndex, archivedFull, fullIndex, viewKey, initialSpanId, recoveryArchiveComplete]);
  const [saved] = useState(() => viewKey && (!initialSpanId || initialSpanId === sourceIndex.rootId) ? agentViews?.get(viewKey) : undefined);
  const [selectedId, setSelectedId] = useState(saved?.selectedId ?? initialSpanId ?? sourceIndex.rootId);
  const [showFull, setShowFull] = useState<boolean>();
  const views = sourceIndex === archivedIndex ? jiuwenViews : undefined;
  const compact = !!views && !(showFull ?? ((initialSpanId && !views.business.byId.has(initialSpanId)) ||
    (selectedId && !views.business.byId.has(selectedId))));
  const collapsedIndex = useMemo(() => views ? sourceIndex : projectLangfuseDisplayTree(sourceIndex, initialSpanId),
    [views, sourceIndex, initialSpanId]);
  const index = views ? (compact ? views.business : views.full) : (showFrameworkNodes ? sourceIndex : collapsedIndex);
  const displayFullIndex = useMemo(() => views || showFrameworkNodes ? fullIndex : projectLangfuseDisplayTree(fullIndex, initialSpanId),
    [views, fullIndex, initialSpanId, showFrameworkNodes]);
  const [agentTab, setAgentTab] = useState<TraceAgentTab>('overview');
  const [branchState, setBranchState] = useState<Record<string, boolean>>(saved?.branchState ?? {});
  const [allExpanded, setAllExpanded] = useState<boolean | undefined>(saved?.allExpanded);
  const [query, setQuery] = useState(saved?.query ?? '');
  const [showFilters, setShowFilters] = useState(saved?.showFilters ?? false);
  const [kinds, setKinds] = useState<string[]>(saved?.kinds ?? []);
  const [minDuration, setMinDuration] = useState(saved?.minDuration ?? 0);
  const [minTokens, setMinTokens] = useState(saved?.minTokens ?? 0);
  const [slowOnly, setSlowOnly] = useState(saved?.slowOnly ?? false);
  const [errorsOnly, setErrorsOnly] = useState(saved?.errorsOnly ?? false);
  const [limit, setLimit] = useState(saved?.limit ?? pageSize);
  const [matchIndex, setMatchIndex] = useState(saved?.matchIndex ?? 0);
  const search = useRef<HTMLInputElement>(null);
  const viewport = useRef<TraceSpanViewportHandle>(null);
  const scope = useRef({ spanId: initialSpanId, rootId: index.rootId });
  const reveal = useRef(saved ? undefined : initialSpanId);
  const rememberedScroll = useRef(saved?.scrollTop ?? 0);
  const rememberScroll = useCallback((value: number) => { rememberedScroll.current = value; }, []);
  // Scope the navigation state to this workspace and revision. Never persist search text.
  useLayoutEffect(() => () => {
    if (viewKey && agentViews) {
      if (agentViews.size >= 32 && !agentViews.has(viewKey)) agentViews.delete(agentViews.keys().next().value!);
      agentViews.set(viewKey, { selectedId, branchState, allExpanded, query, showFilters, kinds, minDuration, minTokens,
        slowOnly, errorsOnly, matchIndex, limit, scrollTop: rememberedScroll.current });
    }
  }, [agentViews, viewKey, selectedId, branchState, allExpanded, query, showFilters, kinds, minDuration, minTokens, slowOnly, errorsOnly, matchIndex, limit]);
  const selectionIndex = views ? sourceIndex : index;
  const selected = selectionIndex.byId.get(selectedId ?? '') ?? selectionIndex.byId.get(selectionIndex.rootId ?? '');
  const focusedAgent = traceOwningAgent(index, selected?.span.spanId);
  useEffect(() => { onAgentFocus?.(focusedAgent); }, [focusedAgent, onAgentFocus]);
  const modelEvent = useMemo(() => selected?.kind === 'model'
    ? traceModelEvent(selected.span, archivedIndex.items.map(item => item.span)) : undefined, [selected, archivedIndex]);
  const spawnedChild = useMemo(() => selected?.kind === 'task'
    ? traceSpawnedChild(viewKey ? index : fullIndex, selected.span) : undefined, [viewKey, index, fullIndex, selected]);

  useEffect(() => {
    if (scope.current.spanId === initialSpanId && scope.current.rootId === index.rootId) return;
    scope.current = { spanId: initialSpanId, rootId: index.rootId };
    setShowFull(undefined);
    setSelectedId(initialSpanId ?? index.rootId);
    setAgentTab('overview');
    setLimit(pageSize);
    reveal.current = initialSpanId;
  }, [initialSpanId, index.rootId]);

  useEffect(() => {
    function focus(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f' && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        search.current?.focus();
        search.current?.select();
      }
    }
    window.addEventListener('keydown', focus);
    return () => window.removeEventListener('keydown', focus);
  }, []);

  const spanRows = useMemo(() => index.ordered.filter(row => row.id === index.rootId || row.id === initialSpanId ||
    index.children.get(row.id)?.length || !traceAgentContextKind(index.byId.get(row.id)!)), [index, initialSpanId]);
  const parentIds = useMemo(() => new Set(spanRows.map(row => row.parentId)), [spanRows]);
  const deepTree = useMemo(() => spanRows.some(row => row.depth > 4), [spanRows]);
  const spanNameCell = deepTree ? 'min-w-[min(216px,55%)] flex-1' : 'min-w-[min(160px,50%)] flex-1';
  const statistics = useMemo(() => initialSpanId ? traceAgentStatistics(fullIndex, initialSpanId) : undefined, [fullIndex, initialSpanId]);
  const countedRows = useMemo(() => statistics?.ownOnly
    ? spanRows.filter(row => traceOwningAgent(index, row.id) === index.rootId).map(row => index.byId.get(row.id)!)
    : spanRows.map(row => index.byId.get(row.id)!), [index, spanRows, statistics?.ownOnly]);
  const counts = useMemo(() => countKinds(countedRows), [countedRows]);
  const unknownModels = !counts.model && historyOnly(index.byId.get(index.rootId ?? '')?.span);
  const dispatched = useMemo(() => viewKey ? teamDispatchCount(index.items.map(row => row.span)) : undefined, [viewKey, index]);
  const taskHint = dispatched === null ? t('traceAgent.unknownTasks') : t('traceAgent.directTasks');
  const defaultBranches = useMemo(() => defaultTraceBranches(index), [index]);
  const expandable = useMemo(() => spanRows.filter(row => parentIds.has(row.id)), [spanRows, parentIds]);
  const summaries = useMemo(() => new Map(index.items.flatMap(row => {
    const skill = views && (row.kind === 'skill' || row.kind === 'tool') && jiuwenSkillLabel(row.span);
    if (skill) return [[row.span.spanId, skill] as const];
    if (row.kind !== 'model') return [];
    const children = (selectionIndex.children.get(row.span.spanId) ?? []).map(id => selectionIndex.byId.get(id)!.span);
    const summary = traceModelSummary(row.span, children, names =>
      t('traceTree.modelCallingTools', { tools: new Intl.ListFormat(localeTag).format(names) }));
    return summary ? [[row.span.spanId, summary] as const] : [];
  })), [index, views, selectionIndex, t, localeTag]);
  const totals = useMemo(() => traceUsage((statistics?.ownOnly ? statistics.rows : index.items).map(row => row.span),
    index.byId.get(index.rootId ?? '')?.span), [index, statistics]);
  const totalTokens = summaryTokens ?? totals.total;
  const agentTokens = useMemo(() => viewKey ? teamRowTokens(index, totalTokens) : undefined, [viewKey, index, totalTokens]);
  const activeTerm = query.trim().toLowerCase();
  const criteria = Boolean(kinds.length || minDuration || minTokens || slowOnly || errorsOnly);
  const filtered = useMemo(() => {
    if (!criteria && !activeTerm) return undefined;
    const allowed = new Set<string>();
    const matched: string[] = [];
    for (const row of spanRows) {
      const item = index.byId.get(row.id)!;
      const duration = traceDisplayDurationMs(index, item, traceLatencyMs) ?? 0;
      if ((kinds.length && !kinds.includes(filterKind(item))) || (slowOnly && duration < slowMs) ||
        (minDuration && duration < minDuration) || (minTokens && (agentTokens?.get(row.id) ?? item.tokens ?? 0) < minTokens) ||
        (errorsOnly && item.kind !== 'ras' && !traceSpanFailed(item.span)) ||
        (activeTerm && !summaries.get(row.id)?.toLowerCase().includes(activeTerm) && !matchesSearch(item, activeTerm))) continue;
      matched.push(row.id);
      for (let id: string | undefined = row.id; id && !allowed.has(id); id = index.rowById.get(id)?.parentId) allowed.add(id);
    }
    return { allowed, matched };
  }, [index, spanRows, agentTokens, summaries, activeTerm, criteria, kinds, minDuration, minTokens, slowOnly, errorsOnly, traceLatencyMs]);

  const expanded = (id: string) => branchState[id] ??
    (allExpanded === undefined ? defaultBranches.has(id) : allExpanded || id === index.rootId);
  const rows = spanRows.filter(row => {
    if (filtered) return filtered.allowed.has(row.id);
    let parent = row.parentId;
    while (parent) {
      if (!expanded(parent)) return false;
      parent = index.rowById.get(parent)?.parentId;
    }
    return true;
  });
  const matchCount = activeTerm ? filtered?.matched.length ?? 0 : 0;
  const matchPosition = matchCount ? ((matchIndex % matchCount) + matchCount) % matchCount : 0;
  const activeMatchId = matchCount ? filtered?.matched[matchPosition] : undefined;
  const activeMatchIndex = rows.findIndex(row => row.id === activeMatchId);
  const selectedIndex = rows.findIndex(row => row.id === selected?.span.spanId);
  const renderLimit = Math.max(limit, selectedIndex + 1, activeMatchIndex + 1);
  const hasHiddenRows = renderLimit < rows.length;
  const loadMoreRows = () => {
    if (hasHiddenRows) setLimit(renderLimit + pageSize);
    else if (loadSpanPage && !spanPageLoading && spanPageError === undefined) {
      // Reserve room for the incoming page so it appears without a second scroll.
      setLimit(previous => Math.max(previous, rows.length + pageSize));
      loadSpanPage();
    }
  };
  const loadedKeys = useMemo(() => spanRows.map(row => row.id), [spanRows]);
  const navigationKey = useMemo(() => ({
    query, matchPosition, allExpanded, branchState, kinds, minDuration, minTokens, slowOnly, errorsOnly,
  }), [query, matchPosition, allExpanded, branchState, kinds, minDuration, minTokens, slowOnly, errorsOnly]);
  const revealLoadedRows = useCallback(() => setLimit(previous => Math.max(previous, rows.length)), [rows.length]);

  const percent = (value: bigint) => traceTimelinePercent(value, index.duration);

  useLayoutEffect(() => {
    if (!selected || selected.span.spanId !== reveal.current || selectedIndex < 0) return;
    reveal.current = undefined;
    viewport.current?.scrollToSpan(selected.span.spanId);
  }, [selected, selectedIndex, renderLimit]);

  useLayoutEffect(() => {
    if (activeTerm && activeMatchId) viewport.current?.scrollToSpan(activeMatchId, true);
  }, [activeTerm, activeMatchId]);

  function expandParents(id: string) {
    setBranchState(previous => {
      const parents: Record<string, boolean> = {};
      for (let parent = index.rowById.get(id)?.parentId; parent; parent = index.rowById.get(parent)?.parentId) {
        const open = previous[parent] ?? (allExpanded === undefined ? defaultBranches.has(parent) : allExpanded || parent === index.rootId);
        if (!open) parents[parent] = true;
      }
      return Object.keys(parents).length ? { ...previous, ...parents } : previous;
    });
  }

  function preservePosition(id = selected?.span.spanId) {
    viewport.current?.captureAnchor(id);
  }

  function select(id: string) {
    viewport.current?.pauseFollowing();
    reveal.current = id;
    setSelectedId(id);
    if (viewKey && filtered && !filtered.allowed.has(id)) {
      setQuery('');
      resetFilters();
    }
    expandParents(id);
  }

  useEffect(() => {
    if (!initialSpanId || !index.byId.has(initialSpanId)) return;
    setBranchState(previous => {
      const parents: Record<string, boolean> = {};
      for (let parent = index.rowById.get(initialSpanId)?.parentId; parent; parent = index.rowById.get(parent)?.parentId) {
        if (!previous[parent]) parents[parent] = true;
      }
      return Object.keys(parents).length ? { ...previous, ...parents } : previous;
    });
  }, [initialSpanId, index]);

  function updateSearch(value: string) {
    if (activeMatchId && !value.trim()) {
      preservePosition(activeMatchId);
      expandParents(activeMatchId);
      setLimit(previous => Math.max(previous, index.ordered.findIndex(item => item.id === activeMatchId) + 1));
    } else {
      setLimit(pageSize);
    }
    setMatchIndex(0);
    setQuery(value);
  }

  function searchMatch(backward: boolean) {
    if (matchCount > 1) setMatchIndex(matchPosition + (backward ? -1 : 1));
  }

  function resetFilters() {
    preservePosition();
    setKinds([]); setMinDuration(0); setMinTokens(0); setSlowOnly(false); setErrorsOnly(false); setLimit(pageSize);
  }

  function toggleKind(kind: keyof typeof typeOptions) {
    preservePosition();
    setKinds(previous => previous.includes(kind) ? previous.filter(value => value !== kind) : [...previous, kind]);
    setLimit(pageSize);
  }

  const matched = new Set(filtered?.matched);
  const finalChild = new Map(rows.map(row => [row.parentId, row.id]));
  const treePrefixes = new Map<string, boolean[]>();
  const allOption = { value: '0', label: t('traceTree.filterAll') };
  const allExpandable = expandable.length > 0 && expandable.every(row => expanded(row.id));

  function compactTokens(value: number | undefined) {
    if (value === undefined) return '';
    return value < 1000 ? value.toLocaleString(localeTag) : (value / 1000).toLocaleString(localeTag, { maximumFractionDigits: value < 10000 ? 1 : 0 }) + 'k';
  }

  return <div className="flex min-h-0 shrink-0 flex-col gap-2.5 lg:flex-1">
    <div className="flex shrink-0 flex-wrap items-center gap-3 rounded-md border border-border bg-background-secondary px-3.5 py-2 text-xs">
      {statistics?.ownOnly && <span className="text-foreground-muted">{t('traceDetail.ownAgentStatistics')}</span>}
      <StatChip label={t('traceDetail.count.agent')} value={counts.agent} />
      <Sep />
      {statKinds.filter(value => (value !== 'chain' && value !== 'ras') || counts[value] > 0).map(value => <StatChip key={value}
        label={t('traceDetail.count.' + value)} value={value === 'task' && viewKey ? dispatched ?? '—'
          : value === 'model' && unknownModels ? '—' : counts[value]} isActive={kinds.includes(value)}
        accentClass={typeOptions[value].accentClass}
        hint={viewKey && value === 'task' ? taskHint : t('traceTree.filterType') + ' ' + typeOptions[value].label}
        onClick={viewKey && value === 'task' && !counts.task ? undefined : () => toggleKind(value)} />)}
      <Sep />
      <StatChip label="TOKENS" value={compactTokens(totalTokens) || '—'} hint={totalTokens?.toLocaleString(localeTag)} />
      {viewKey && counts.agent > 1 && <span className="text-foreground-muted">{t('traceAgent.teamTotals')}</span>}
      {criteria && <Button variant="ghost" size="sm" className="ml-auto h-6 text-xs" onClick={resetFilters}>
        <X className="size-3" aria-hidden />{t('traceTree.resetFilter')}
      </Button>}
    </div>
    {initialSpanId && !sourceIndex.byId.has(initialSpanId) && <p role="alert" className="rounded-md border border-error-border bg-error-subtle p-2 text-xs text-error">
      {t('observation.trace-timeline.step-not-found')}
    </p>}
    <div className="grid min-h-[520px] gap-3 lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(400px,62%)_minmax(0,1fr)] lg:grid-rows-1">
      <section aria-label={t('observation.trace-timeline.call-tree')} className="@container/span-tree flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-card-border bg-card">
        <div className={cn('flex shrink-0 flex-wrap items-center gap-2 px-2.5 py-1.5', !(showFilters || criteria) && 'border-b border-border')}>
          {views && <Button size="sm" variant="outline" className="h-7 shrink-0 px-2 text-xs" onClick={() => {
            setShowFull(compact);
            if (selectedId && !views.business.byId.has(selectedId)) setSelectedId(index.rootId);
            setBranchState({}); setAllExpanded(undefined); setQuery(''); setMatchIndex(0); resetFilters();
          }}>
            {compact ? t('traceTree.fullTrace') : t('traceTree.businessSteps')}
          </Button>}
          {!compact && <Button size="sm" variant="ghost" className="h-7 shrink-0 gap-1 rounded-md border border-border px-2 text-xs" aria-pressed={allExpandable}
            title={t(allExpandable ? 'traceTree.collapseAllHint' : 'traceTree.expandAllHint')}
            onClick={() => { preservePosition(); setAllExpanded(!allExpandable); setBranchState({}); setLimit(pageSize); }}>
            {allExpandable ? <ChevronsDownUp className="size-3.5" aria-hidden /> : <ChevronsUpDown className="size-3.5" aria-hidden />}
            {t(allExpandable ? 'traceTree.collapseAll' : 'traceTree.expandAll')}
          </Button>}
          <div className="flex min-w-[120px] flex-1 items-center gap-1 rounded-md border border-border bg-background-secondary px-2 py-0.5 transition-colors focus-within:border-primary">
            <Search className="size-3.5 shrink-0 text-foreground-muted" aria-hidden />
            <input ref={search} type="text" value={query} aria-label={t('traceTree.searchPlaceholder')} placeholder={t('traceTree.searchPlaceholder')}
              className="min-w-0 flex-1 border-0 bg-transparent text-xs text-foreground outline-none"
              onChange={event => updateSearch(event.target.value)}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'Enter') searchMatch(event.shiftKey);
                if (event.key === 'Escape') updateSearch('');
              }} />
            {activeTerm && <span className={cn('shrink-0 whitespace-nowrap text-xs tabular-nums', matchCount ? 'text-foreground-muted' : 'text-error')}>
              {matchCount ? (matchPosition + 1) + '/' + matchCount : '0'}
            </span>}
            {matchCount > 1 && <>
              <button type="button" aria-label={t('traceDetail.previousMatch')} className="cursor-pointer border-0 bg-transparent px-1 text-xs leading-none text-foreground-muted hover:text-foreground"
                onClick={() => searchMatch(true)}>▲</button>
              <button type="button" aria-label={t('traceDetail.nextMatch')} className="cursor-pointer border-0 bg-transparent px-1 text-xs leading-none text-foreground-muted hover:text-foreground"
                onClick={() => searchMatch(false)}>▼</button>
            </>}
            {activeTerm && <button type="button" aria-label={t('traceTree.resetFilter')} className="shrink-0 cursor-pointer border-0 bg-transparent px-0.5 text-xs leading-none text-foreground-muted hover:text-foreground" onClick={() => updateSearch('')}>
              <X className="size-3" />
            </button>}
          </div>
          {collapsedIndex !== sourceIndex && <Button size="sm" variant={showFrameworkNodes ? 'default' : 'outline'}
            className="h-7 shrink-0 px-2 text-xs" aria-pressed={showFrameworkNodes}
            onClick={() => { preservePosition(); setShowFrameworkNodes(value => !value); }}>
            {t('traceTree.showFrameworkNodes')}
          </Button>}
          <Button size="sm" variant={slowOnly ? 'default' : 'outline'}
            className={cn('h-7 gap-1 px-2 text-xs', slowOnly && 'border-warning bg-warning text-warning-foreground hover:bg-warning/90')}
            aria-pressed={slowOnly} onClick={() => { preservePosition(); setSlowOnly(value => !value); }}>
            <AlertTriangle className="size-3" aria-hidden />{t('traceTree.slowOnly')}
          </Button>
          <Button size="sm" variant={showFilters || criteria ? 'default' : 'outline'} className="h-7 gap-1 px-2 text-xs" aria-expanded={showFilters || criteria}
            onClick={() => setShowFilters(value => !value)}><SlidersHorizontal className="size-3" aria-hidden />{t('traceTree.filters')}{criteria && ' ●'}</Button>
        </div>
        {(showFilters || criteria) && <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-background-secondary px-2.5 py-1.5">
          <FilterPill multiple label={t('traceTree.filterType')} value={kinds} options={[
            { value: 'all', label: t('traceTree.filterAll') },
            ...(['user', 'model', 'tool', 'task', 'chain', 'skill', 'span', 'ras'] as const)
              .filter(value => (value !== 'chain' && value !== 'span' && value !== 'ras') || counts[value] > 0)
              .map(value => ({ value, ...typeOptions[value] })),
            ...(counts.message ? [{ value: 'message', label: t('observation.trace-timeline.kind-message') }] : []),
          ]} onChange={value => { preservePosition(); setKinds(value); setLimit(pageSize); }} />
          <span className="h-3.5 w-px shrink-0 bg-border" />
          <FilterPill label={t('traceTree.filterDuration')} value={String(slowOnly ? slowMs : minDuration)} disabled={slowOnly} options={[
            allOption, ...[1, 5, 10, 30, 60].map(value => ({ value: String(value * 1000), label: '>' + value + 's' })),
          ]} onChange={value => { preservePosition(); setMinDuration(Number(value)); }} />
          <span className="h-3.5 w-px shrink-0 bg-border" />
          <FilterPill label={t('traceTree.filterToken')} value={String(minTokens)} options={[
            allOption, ...[10, 50, 100].map(value => ({ value: String(value * 1000), label: '>' + value + 'k' })),
          ]} onChange={value => { preservePosition(); setMinTokens(Number(value)); }} />
          {criteria && <Button variant="ghost" size="sm" className="ml-auto h-6 text-xs text-foreground-muted" onClick={resetFilters}>
            <X className="size-3" aria-hidden />{t('traceTree.resetFilter')}
          </Button>}
          {(counts.ras > 0 || index.items.some(item => traceSpanFailed(item.span))) && <label className="flex items-center gap-1 text-xs">
            <input type="checkbox" checked={errorsOnly} onChange={event => { preservePosition(); setErrorsOnly(event.target.checked); }} />{t('traceTree.anomalyFilter')}
          </label>}
        </div>}
        <div className="flex shrink-0 items-center border-b border-border py-1 pr-2 text-xs uppercase tracking-wider text-foreground-muted">
          <span className={spanNameCell}><span className="pl-2.5">{t('traceTree.spanColumn')}</span></span>
          <span className="mx-2 min-w-[60px] flex-1 text-left">{t('traceTree.spanShare')}</span>
          <span className={spanTokenCell}>{t('traceTree.spanTokens')}</span>
          <span className={spanClockCell}>{t('traceTree.spanStart')}</span>
          <span className={spanDurationCell}>{t('traceTree.spanDuration')}</span>
          <span className={spanStatusCell} />
        </div>
        <TraceSpanViewport ref={viewport} initialScroll={saved?.scrollTop} rememberScroll={viewKey ? rememberScroll : undefined} navigationKey={navigationKey} contentKeys={loadedKeys}
          revision={revision} onLoadMore={hasHiddenRows || loadSpanPage ? loadMoreRows : undefined}
          onFollowingLatest={revealLoadedRows}>
          {rows.slice(0, renderLimit).map(row => {
            const item = index.byId.get(row.id)!;
            const nested = parentIds.has(row.id);
            const iteration = traceTaskIteration(item.span);
            const name = iteration === undefined
              ? summaries.get(row.id) ?? traceSpanName(item.span) ?? t('observation.trace-workspace.untitled-span')
              : t('observation.trace-timeline.task-iteration', { number: iteration });
            const range = traceTimelineRange(index, item);
            const spanDuration = traceDisplayDurationMs(index, item, traceLatencyMs);
            const durationText = formatDurationMs(spanDuration, localeTag);
            const agent = item.kind === 'agent';
            const isSelected = selected?.span.spanId === row.id;
            const failed = traceSpanFailed(item.span);
            const slow = (spanDuration ?? 0) > slowMs;
            const isLast = finalChild.get(row.parentId) === row.id;
            const prefixBits = treePrefixes.get(row.parentId ?? '') ?? [];
            treePrefixes.set(row.id, row.depth === 0 ? [] : [...prefixBits, !isLast]);
            const highlight = activeTerm && matched.has(row.id);
            const activeMatch = row.id === activeMatchId;
            const visual = SPAN_KIND_CLASSES[traceSpanVisualKind(item.span)];
            const tokens = agent && row.id === index.rootId ? totalTokens : agentTokens?.get(row.id) ?? item.tokens;
            return <li key={row.id} role="treeitem" data-span-key={row.id} id={'trace-span-' + row.id} tabIndex={0} title={name}
              aria-selected={isSelected} aria-level={row.depth + 1} aria-expanded={nested ? !!filtered || expanded(row.id) : undefined}
              onClick={() => select(row.id)} onKeyDown={event => {
                if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); select(row.id); }
              }}
              className={cn('flex items-center pr-2 cursor-pointer select-none transition-colors',
                agent ? 'h-[34px]' : 'h-[30px]',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                activeMatch ? 'bg-amber-200/40 dark:bg-amber-500/30'
                  : highlight ? 'bg-amber-100/40 dark:bg-amber-500/15'
                  : isSelected ? 'bg-primary-subtle' : 'hover:bg-background-secondary',
                isSelected && 'shadow-[inset_2px_0_0] shadow-primary',
                !isSelected && activeMatch && 'shadow-[inset_2px_0_0] shadow-amber-500')}>
              <div className={cn(spanNameCell, 'flex items-center overflow-hidden')}>
                <TreeConnector depth={row.depth} isLast={isLast} prefixBits={prefixBits.slice(-7)} compact={deepTree} />
                {nested ? <button type="button" aria-label={t(expanded(row.id) ? 'traceTree.collapseAll' : 'traceTree.expandAll') + ' ' + name}
                  className="flex size-4 shrink-0 items-center justify-center rounded-sm p-0 text-foreground-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  disabled={!!filtered} onClick={event => {
                    event.stopPropagation(); preservePosition(); setBranchState(previous => ({ ...previous, [row.id]: !expanded(row.id) }));
                  }}>
                  {filtered || expanded(row.id) ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
                </button> : <span className="size-4 shrink-0" />}
                <TraceSpanBadge span={item.span} className="ml-0.5" />
                {nodeMarkers.has(row.id) && <span className="ml-1"><TraceRasBadge markers={nodeMarkers.get(row.id)!} compact /></span>}
                {failed && <span className="ml-1 inline-flex shrink-0 items-center gap-1 text-xs text-error"><AlertTriangle className="size-3" aria-hidden />{t('tracePage.statusFailed')}</span>}
                <span className={cn('ml-1.5 min-w-0 flex-1 truncate text-foreground',
                  agent ? row.depth === 0 ? 'text-sm font-semibold' : 'text-sm font-medium' : 'text-xs font-normal')}>{name}</span>
                {agent && row.depth > 0 && traceChildAgent(index, row.id) && <Link href={spanHref(row.id)}
                  className="shrink-0 rounded-sm border border-primary bg-primary-subtle px-1.5 text-[10px] font-semibold text-primary"
                  aria-label={viewKey ? t('traceAgent.openAlone') + ' ' + name : undefined}
                  onClick={event => event.stopPropagation()}>Trace</Link>}
              </div>
              <GanttBar left={percent(range.start - index.first)} width={percent((range.end ?? range.start) - range.start)} faint={item.kind === 'task'}
                barClass={failed ? 'bg-error' : isSelected ? 'bg-primary' : slow ? 'bg-warning' : visual.bar} />
              <span className={spanTokenCell} title={tokens?.toLocaleString(localeTag)}>{compactTokens(tokens)}</span>
              <SpanClockCell row={item} duration={durationText} />
              <span className={cn(spanDurationCell,
                slow ? 'text-warning' : 'text-foreground-muted')}>{durationText}</span>
              <span className={cn(spanStatusCell, 'flex items-center justify-center')}>
                {(failed || slow) && <span className={cn('size-1.5 shrink-0 rounded-full', failed ? 'bg-error' : 'bg-warning')} />}
              </span>
            </li>;
          })}
          {rows.length === 0 && <li className="p-4 text-sm text-foreground-muted">{t('observation.trace-timeline.no-matching-steps')}</li>}
          {(spanPageLoading || spanPageError !== undefined || (activeTerm && loadSpanPage)) && <li className="space-y-2 p-2">
            {activeTerm && loadSpanPage && <p className="text-xs text-foreground-muted">{t('traceTree.searchLoadedSpans')}</p>}
            {spanPageLoading && <p role="status" aria-live="polite" className="text-xs text-foreground-muted">{t('traceTree.loadingSpans')}</p>}
            {spanPageError !== undefined && <>
              <p role="alert" className="text-xs text-error">{spanPageError}</p>
              {loadSpanPage && <Button size="sm" variant="outline" onClick={loadSpanPage}>{t('traceTree.retrySpans')}</Button>}
            </>}
          </li>}
        </TraceSpanViewport>
      </section>
      <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-card-border bg-card">
        {selected && (selected.kind === 'agent' || selected.span.spanId === index.rootId
          ? <TraceAgentDetails revision={revision} teamLinks={selected.span.spanId === fullIndex.rootId ? teamLinks : undefined} key={selected.span.spanId} row={selected} index={index} fullIndex={compact ? index : displayFullIndex} projectId={projectId}
              latencyMs={selected.span.spanId === index.rootId ? traceLatencyMs : undefined}
              onSelect={select} spanHref={spanHref} skillVerification={skillVerification} preferredTab={agentTab} onTabChange={setAgentTab} nodeMarkers={nodeMarkers} />
          : <TraceSpanDetails key={selected.span.spanId} span={selected.span} duration={formatDurationMs(durationMs(selected), localeTag)}
              source={selectedAgent(index, selected.span.spanId)?.span} modelEvent={modelEvent} spawnedChild={spawnedChild} spanHref={spanHref}
              select={spawnedChild && index.byId.has(spawnedChild.span.spanId) ? select : undefined}
              reliabilityMarkers={nodeMarkers.get(selected.span.spanId)} />)}
      </div>
    </div>
  </div>;
}

function selectedAgent(index: SpanIndex, id: string) {
  for (let parent = index.rowById.get(id)?.parentId; parent; parent = index.rowById.get(parent)?.parentId) {
    const found = index.byId.get(parent);
    if (found?.kind === 'agent') return found;
  }
  return index.byId.get(index.rootId ?? '');
}
