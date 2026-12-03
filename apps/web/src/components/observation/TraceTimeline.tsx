'use client';

import Link from 'next/link';
import { AlertTriangle, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Search, SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/provider';
import { defaultTraceBranches, indexTraceSpans, spanPayloadText, traceSpanFailed, traceSpanName, traceSpanPayload, traceUsage, type TraceKind } from '@/lib/observation/trace-detail';
import { traceSpawnedChild } from '@/lib/observation/trace-event-detail';
import { formatDurationMs } from '@/lib/trace-duration';
import { traceModelEvent, traceModelSummary } from '@/lib/observation/trace-model-event';
import { cn } from '@/lib/utils';
import { TraceSpanBadge, TraceSpanDetails, traceSpanVisualKind } from './TraceSpanDetails';
import { TraceAgentDetails } from './TraceAgentDetails';
import { FilterPill, GanttBar, Sep, SPAN_KIND_CLASSES, StatChip, TreeConnector } from './TraceLegacyRows';

const pageSize = 200;
const slowMs = 60000;
const typeLabel = {
  agent: 'Agent', task: 'Task', model: 'LLM', tool: 'Tool', skill: 'Skill', message: 'Message', span: 'Span',
} as const;
type SpanIndex = ReturnType<typeof indexTraceSpans>;
type SpanRow = SpanIndex['items'][number];

function durationMs(row: SpanRow) {
  return row.end === undefined ? undefined : Number(row.end - row.start) / 1000000;
}

function countKinds(rows: readonly SpanRow[]) {
  const counts = { agent: 0, task: 0, model: 0, tool: 0, skill: 0, message: 0, span: 0 };
  for (const row of rows) counts[row.kind]++;
  return counts;
}

function matchesSearch(row: SpanRow, term: string) {
  const payload = traceSpanPayload(row.span);
  return [row.span.spanId, row.span.name, traceSpanName(row.span), payload.input, payload.output, payload.content,
    payload.calls, payload.reasoning, payload.prompt].some(item => spanPayloadText(item).toLowerCase().includes(term));
}

export function TraceTimeline({ index, fullIndex, projectId, initialSpanId, spanHref, evidence, loadSpanPage, spanPageLoading, spanPageError }: {
  index: SpanIndex;
  fullIndex: SpanIndex;
  projectId: string;
  initialSpanId?: string;
  spanHref(id: string): string;
  evidence?: ReactNode;
  loadSpanPage?: () => void;
  spanPageLoading?: boolean;
  spanPageError?: string;
}) {
  const { t, localeTag } = useI18n();
  const [selectedId, setSelectedId] = useState(initialSpanId ?? index.rootId);
  const [branchState, setBranchState] = useState<Record<string, boolean>>({});
  const [allExpanded, setAllExpanded] = useState<boolean>();
  const [query, setQuery] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [kind, setKind] = useState<TraceKind | ''>('');
  const [minDuration, setMinDuration] = useState(0);
  const [minTokens, setMinTokens] = useState(0);
  const [slowOnly, setSlowOnly] = useState(false);
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [limit, setLimit] = useState(pageSize);
  const [matchIndex, setMatchIndex] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  const tree = useRef<HTMLOListElement>(null);
  const reveal = useRef(false);
  const selected = index.byId.get(selectedId ?? '') ?? index.byId.get(index.rootId ?? '');
  const modelEvent = useMemo(() => selected?.kind === 'model'
    ? traceModelEvent(selected.span, index.items.map(item => item.span)) : undefined, [selected, index]);
  const spawnedChild = useMemo(() => selected?.kind === 'task'
    ? traceSpawnedChild(fullIndex, selected.span) : undefined, [fullIndex, selected]);

  useEffect(() => {
    setSelectedId(initialSpanId ?? index.rootId);
    setLimit(pageSize);
    reveal.current = Boolean(initialSpanId);
  }, [initialSpanId, index.rootId]);

  useEffect(() => {
    function focus(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f' && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        search.current?.focus();
      }
    }
    window.addEventListener('keydown', focus);
    return () => window.removeEventListener('keydown', focus);
  }, []);

  const counts = useMemo(() => countKinds(index.items), [index.items]);
  const defaultBranches = useMemo(() => defaultTraceBranches(index), [index]);
  const expandable = useMemo(() => index.ordered.filter(row => index.children.get(row.id)?.length), [index]);
  const summaries = useMemo(() => new Map(index.items.flatMap(row => {
    if (row.kind !== 'model') return [];
    const children = (index.children.get(row.span.spanId) ?? []).map(id => index.byId.get(id)!.span);
    const summary = traceModelSummary(row.span, children, names =>
      t('traceTree.modelCallingTools', { tools: new Intl.ListFormat(localeTag).format(names) }));
    return summary ? [[row.span.spanId, summary] as const] : [];
  })), [index, t, localeTag]);
  const totals = useMemo(() => traceUsage(index.items.map(row => row.span), index.byId.get(index.rootId ?? '')?.span), [index]);
  const activeTerm = query.trim().toLowerCase();
  const criteria = Boolean(kind || minDuration || minTokens || slowOnly || errorsOnly);
  const filtered = useMemo(() => {
    if (!criteria && !activeTerm) return undefined;
    const allowed = new Set<string>();
    const matched: string[] = [];
    for (const row of index.ordered) {
      const item = index.byId.get(row.id)!;
      if ((kind && item.kind !== kind) || (slowOnly && (durationMs(item) ?? 0) < slowMs) ||
        (minDuration && (durationMs(item) ?? 0) < minDuration) || (minTokens && (item.tokens ?? 0) < minTokens) ||
        (errorsOnly && !traceSpanFailed(item.span)) ||
        (activeTerm && !summaries.get(row.id)?.toLowerCase().includes(activeTerm) && !matchesSearch(item, activeTerm))) continue;
      matched.push(row.id);
      for (let id: string | undefined = row.id; id && !allowed.has(id); id = index.rowById.get(id)?.parentId) allowed.add(id);
    }
    return { allowed, matched };
  }, [index, summaries, activeTerm, criteria, kind, minDuration, minTokens, slowOnly, errorsOnly]);

  const expanded = (id: string) => branchState[id] ??
    (allExpanded === undefined ? defaultBranches.has(id) : allExpanded || id === index.rootId);
  const rows = index.ordered.filter(row => {
    if (filtered) return filtered.allowed.has(row.id);
    let parent = row.parentId;
    while (parent) {
      if (!expanded(parent)) return false;
      parent = index.rowById.get(parent)?.parentId;
    }
    return true;
  });
  const matchCount = activeTerm ? filtered?.matched.length ?? 0 : 0;
  const selectedIndex = rows.findIndex(row => row.id === selected?.span.spanId);
  const renderLimit = Math.max(limit, selectedIndex + 1);

  const percent = (value: bigint) => index.duration > 0n ? Number(value * 10000n / index.duration) / 100 : 0;

  useEffect(() => {
    if (!reveal.current || !selected) return;
    reveal.current = false;
    const id = requestAnimationFrame(() => {
      const list = tree.current;
      const row = document.getElementById('trace-span-' + selected.span.spanId);
      if (!list || !row) return;
      const viewport = list.getBoundingClientRect();
      const target = row.getBoundingClientRect();
      if (target.top < viewport.top || target.bottom > viewport.bottom) list.scrollTop += target.top - viewport.top - viewport.height / 2;
    });
    return () => cancelAnimationFrame(id);
  }, [selected, renderLimit]);

  function select(id: string) {
    setSelectedId(id);
    setBranchState(previous => {
      const next = { ...previous };
      for (let parent = index.rowById.get(id)?.parentId; parent; parent = index.rowById.get(parent)?.parentId) next[parent] = true;
      return next;
    });
    reveal.current = true;
  }

  useEffect(() => {
    if (!initialSpanId || !index.byId.has(initialSpanId)) return;
    setBranchState(previous => {
      const next = { ...previous };
      for (let parent = index.rowById.get(initialSpanId)?.parentId; parent; parent = index.rowById.get(parent)?.parentId) next[parent] = true;
      return next;
    });
  }, [initialSpanId, index]);

  function searchMatch(backward: boolean) {
    if (!matchCount || !filtered) return;
    const current = selected && filtered.matched.indexOf(selected.span.spanId);
    const next = ((current === undefined || current < 0 ? (backward ? 0 : -1) : current) + (backward ? -1 : 1) + matchCount) % matchCount;
    setMatchIndex(next);
    select(filtered.matched[next]);
  }

  function resetFilters() {
    setKind(''); setMinDuration(0); setMinTokens(0); setSlowOnly(false); setErrorsOnly(false); setLimit(pageSize);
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

  return <div className="flex flex-col gap-2.5">
    <div className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-background-secondary px-3.5 py-2 text-xs">
      <StatChip label={t('traceDetail.count.agent')} value={counts.agent} />
      <Sep />
      {(['task', 'tool', 'skill', 'model'] as const).map(value => <StatChip key={value}
        label={t('traceDetail.count.' + value)} value={counts[value]} isActive={kind === value}
        accentClass={SPAN_KIND_CLASSES[value === 'model' ? 'llm' : value].text}
        hint={t('traceTree.filterType') + ' ' + typeLabel[value]}
        onClick={() => { setKind(previous => previous === value ? '' : value); setLimit(pageSize); }} />)}
      <Sep />
      <StatChip label="TOKENS" value={compactTokens(totals.total) || '—'} hint={totals.total?.toLocaleString(localeTag)} />
      {criteria && <Button variant="ghost" size="sm" className="ml-auto h-6 text-xs" onClick={resetFilters}>
        <X className="size-3" aria-hidden />{t('traceTree.resetFilter')}
      </Button>}
    </div>
    {initialSpanId && !index.byId.has(initialSpanId) && <p role="alert" className="rounded-md border border-error-border bg-error-subtle p-2 text-xs text-error">
      {t('observation.trace-timeline.step-not-found')}
    </p>}
    <div className="grid min-h-[520px] gap-3 lg:h-[calc(100vh-200px)] lg:grid-cols-[minmax(400px,62%)_minmax(0,1fr)]">
      <section aria-label={t('observation.trace-timeline.call-tree')} className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-card-border bg-card">
        <div className={cn('flex flex-wrap items-center gap-2 px-2.5 py-1.5', !(showFilters || criteria) && 'border-b border-border')}>
          <Button size="sm" variant="ghost" className="h-7 shrink-0 gap-1 rounded-md border border-border px-2 text-xs" aria-pressed={allExpandable}
            title={t(allExpandable ? 'traceTree.collapseAllHint' : 'traceTree.expandAllHint')}
            onClick={() => { setAllExpanded(!allExpandable); setBranchState({}); setLimit(pageSize); }}>
            {allExpandable ? <ChevronsDownUp className="size-3.5" aria-hidden /> : <ChevronsUpDown className="size-3.5" aria-hidden />}
            {t(allExpandable ? 'traceTree.collapseAll' : 'traceTree.expandAll')}
          </Button>
          <div className="flex min-w-[120px] flex-1 items-center gap-1 rounded-md border border-border bg-background-secondary px-2 py-0.5 transition-colors focus-within:border-primary">
            <Search className="size-3.5 shrink-0 text-foreground-muted" aria-hidden />
            <input ref={search} type="text" value={query} aria-label={t('traceTree.searchPlaceholder')} placeholder={t('traceTree.searchPlaceholder')}
              className="min-w-0 flex-1 border-0 bg-transparent text-xs text-foreground outline-none"
              onChange={event => { setQuery(event.target.value); setMatchIndex(0); setLimit(pageSize); }}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'Enter') searchMatch(event.shiftKey);
                if (event.key === 'Escape') setQuery('');
              }} />
            {activeTerm && <span className={cn('shrink-0 whitespace-nowrap text-xs tabular-nums', matchCount ? 'text-foreground-muted' : 'text-error')}>
              {matchCount ? (matchIndex + 1) + '/' + matchCount : '0'}
            </span>}
            {matchCount > 1 && <>
              <button type="button" aria-label={t('traceDetail.previousMatch')} className="cursor-pointer border-0 bg-transparent px-1 text-xs leading-none text-foreground-muted hover:text-foreground"
                onClick={() => searchMatch(true)}>▲</button>
              <button type="button" aria-label={t('traceDetail.nextMatch')} className="cursor-pointer border-0 bg-transparent px-1 text-xs leading-none text-foreground-muted hover:text-foreground"
                onClick={() => searchMatch(false)}>▼</button>
            </>}
            {activeTerm && <button type="button" aria-label={t('traceTree.resetFilter')} className="shrink-0 cursor-pointer border-0 bg-transparent px-0.5 text-xs leading-none text-foreground-muted hover:text-foreground" onClick={() => setQuery('')}>
              <X className="size-3" />
            </button>}
          </div>
          <Button size="sm" variant={slowOnly ? 'default' : 'outline'}
            className={cn('h-7 gap-1 px-2 text-xs', slowOnly && 'border-warning bg-warning text-warning-foreground hover:bg-warning/90')}
            aria-pressed={slowOnly} onClick={() => setSlowOnly(value => !value)}>
            <AlertTriangle className="size-3" aria-hidden />{t('traceTree.slowOnly')}
          </Button>
          <Button size="sm" variant={showFilters || criteria ? 'default' : 'outline'} className="h-7 gap-1 px-2 text-xs" aria-expanded={showFilters || criteria}
            onClick={() => setShowFilters(value => !value)}><SlidersHorizontal className="size-3" aria-hidden />{t('traceTree.filters')}{criteria && ' ●'}</Button>
        </div>
        {(showFilters || criteria) && <div className="flex flex-wrap items-center gap-2 border-b border-border bg-background-secondary px-2.5 py-1.5">
          <FilterPill label={t('traceTree.filterType')} value={kind} options={[
            { value: '', label: t('traceTree.filterAll') },
            ...(['model', 'tool', 'task', 'skill', 'message'] as const).map(value => ({
              value, label: value === 'message' ? 'User' : typeLabel[value], accentClass: SPAN_KIND_CLASSES[value === 'model' ? 'llm' : value === 'message' ? 'user' : value].text,
            })),
            ...((counts.span > 0 ? ['span'] : []) as TraceKind[]).map(value => ({ value, label: typeLabel[value] })),
          ]} onChange={value => { setKind(value as TraceKind | ''); setLimit(pageSize); }} />
          <span className="h-3.5 w-px shrink-0 bg-border" />
          <FilterPill label={t('traceTree.filterDuration')} value={String(slowOnly ? slowMs : minDuration)} disabled={slowOnly} options={[
            allOption, ...[1, 5, 10, 30, 60].map(value => ({ value: String(value * 1000), label: '>' + value + 's' })),
          ]} onChange={value => setMinDuration(Number(value))} />
          <span className="h-3.5 w-px shrink-0 bg-border" />
          <FilterPill label={t('traceTree.filterToken')} value={String(minTokens)} options={[
            allOption, ...[10, 50, 100].map(value => ({ value: String(value * 1000), label: '>' + value + 'k' })),
          ]} onChange={value => setMinTokens(Number(value))} />
          {criteria && <Button variant="ghost" size="sm" className="ml-auto h-6 text-xs text-foreground-muted" onClick={resetFilters}>
            <X className="size-3" aria-hidden />{t('traceTree.resetFilter')}
          </Button>}
          {index.items.some(item => traceSpanFailed(item.span)) && <label className="flex items-center gap-1 text-xs">
            <input type="checkbox" checked={errorsOnly} onChange={event => setErrorsOnly(event.target.checked)} />{t('traceTree.anomalyFilter')}
          </label>}
        </div>}
        <div className="flex items-center gap-2 border-b border-border px-2.5 py-1 text-xs uppercase tracking-wider text-foreground-muted">
          <span className="flex-1">{t('traceTree.spanColumn')}</span><span className="w-20 text-left">{t('traceTree.spanShare')}</span>
          <span className="w-12 text-right">{t('traceTree.spanDuration')}</span><span className="w-11 text-right">{t('traceTree.spanTokens')}</span><span className="w-2" />
        </div>
        <ol ref={tree} role="tree" aria-label={t('traceTree.spanList')} className="max-h-[48dvh] min-h-0 flex-1 overflow-x-auto overflow-y-auto overscroll-contain py-1 lg:max-h-none">
          {rows.slice(0, renderLimit).map(row => {
            const item = index.byId.get(row.id)!;
            const nested = index.children.get(row.id)?.length;
            const name = summaries.get(row.id) ?? traceSpanName(item.span) ?? t('observation.trace-workspace.untitled-span');
            const spanDuration = durationMs(item);
            const agent = item.kind === 'agent';
            const isSelected = selected?.span.spanId === row.id;
            const failed = traceSpanFailed(item.span);
            const slow = (spanDuration ?? 0) > slowMs;
            const isLast = finalChild.get(row.parentId) === row.id;
            const prefixBits = treePrefixes.get(row.parentId ?? '') ?? [];
            treePrefixes.set(row.id, row.depth === 0 ? [] : [...prefixBits, !isLast]);
            const highlight = activeTerm && matched.has(row.id);
            const visual = SPAN_KIND_CLASSES[traceSpanVisualKind(item.span)];
            const tokens = agent && row.id === index.rootId ? totals.total : item.tokens;
            return <li key={row.id} role="treeitem" data-span-key={row.id} id={'trace-span-' + row.id} tabIndex={0} title={name}
              aria-selected={isSelected} aria-level={row.depth + 1} aria-expanded={nested ? !!filtered || expanded(row.id) : undefined}
              onClick={() => select(row.id)} onKeyDown={event => {
                if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); select(row.id); }
              }}
              className={cn('flex items-center pr-2 cursor-pointer select-none transition-colors',
                agent ? 'h-[34px]' : 'h-[30px]',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                highlight ? isSelected ? 'bg-amber-200/40 dark:bg-amber-500/30' : 'bg-amber-100/40 dark:bg-amber-500/15'
                  : isSelected ? 'bg-primary-subtle' : 'hover:bg-background-secondary',
                isSelected && 'shadow-[inset_2px_0_0] shadow-primary')}>
              <TreeConnector depth={row.depth} isLast={isLast} prefixBits={prefixBits.slice(-7)} />
              {nested ? <button type="button" aria-label={t(expanded(row.id) ? 'traceTree.collapseAll' : 'traceTree.expandAll') + ' ' + name}
                className="flex size-4 shrink-0 items-center justify-center rounded-sm p-0 text-foreground-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                disabled={!!filtered} onClick={event => {
                  event.stopPropagation(); setBranchState(previous => ({ ...previous, [row.id]: !expanded(row.id) }));
                }}>
                {filtered || expanded(row.id) ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
              </button> : <span className="size-4 shrink-0" />}
              <TraceSpanBadge span={item.span} className="ml-0.5" />
              {failed && <span className="ml-1 inline-flex shrink-0 items-center gap-1 text-xs text-error"><AlertTriangle className="size-3" aria-hidden />{t('tracePage.statusFailed')}</span>}
              <span className={cn('ml-1.5 min-w-0 flex-1 truncate text-foreground',
                agent ? row.depth === 0 ? 'text-sm font-semibold' : 'text-sm font-medium' : 'text-xs font-normal')}>{name}</span>
              {agent && row.depth > 0 && <Link href={spanHref(row.id)} className="shrink-0 rounded-sm border border-primary bg-primary-subtle px-1.5 text-[10px] font-semibold text-primary"
                onClick={event => event.stopPropagation()}>Trace</Link>}
              <GanttBar left={percent(item.start - index.first)} width={percent((item.end ?? item.start) - item.start)} faint={item.kind === 'task'}
                barClass={failed ? 'bg-error' : isSelected ? 'bg-primary' : slow ? 'bg-warning' : visual.bar} />
              <span className={cn('w-12 shrink-0 whitespace-nowrap text-right font-mono text-xs tabular-nums',
                slow ? 'text-warning' : 'text-foreground-muted')}>{formatDurationMs(spanDuration, localeTag)}</span>
              <span className="ml-1 w-11 shrink-0 text-right font-mono text-xs tabular-nums text-foreground-muted" title={tokens?.toLocaleString(localeTag)}>{compactTokens(tokens)}</span>
              <span className="ml-1 flex w-2 items-center justify-center">
                {(failed || slow) && <span className={cn('size-1.5 shrink-0 rounded-full', failed ? 'bg-error' : 'bg-warning')} />}
              </span>
            </li>;
          })}
          {rows.length === 0 && <li className="p-4 text-sm text-foreground-muted">{t('observation.trace-timeline.no-matching-steps')}</li>}
          {(renderLimit < rows.length || loadSpanPage) && <li className="space-y-2 p-2">
            <Button size="sm" variant="outline" disabled={spanPageLoading}
              onClick={() => renderLimit < rows.length ? setLimit(renderLimit + pageSize) : loadSpanPage?.()}>
              {t('observation.trace-workspace.load-more')}
            </Button>
            {spanPageError && <p role="alert" className="text-xs text-error">{spanPageError}</p>}
          </li>}
        </ol>
      </section>
      <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-card-border bg-card">
        {selected && (selected.kind === 'agent' || selected.span.spanId === index.rootId
          ? <TraceAgentDetails key={selected.span.spanId} row={selected} index={index} fullIndex={fullIndex} projectId={projectId} onSelect={select} spanHref={spanHref} evidence={evidence} />
          : <TraceSpanDetails key={selected.span.spanId} span={selected.span} duration={formatDurationMs(durationMs(selected), localeTag)}
              source={selectedAgent(index, selected.span.spanId)?.span} modelEvent={modelEvent} spawnedChild={spawnedChild} spanHref={spanHref}
              select={spawnedChild && index.byId.has(spawnedChild.span.spanId) ? select : undefined} />)}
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
