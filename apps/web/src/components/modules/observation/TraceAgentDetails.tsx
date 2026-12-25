'use client';

import Link from 'next/link';
import { ExternalAgentLink, useRelatedTeamAgents, type TeamLinks } from './TeamTracePanel';
import { ChevronDown, ChevronRight, Copy, Check, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import { createUiError } from '@/i18n/client-message';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import type { OptimizationSkill } from '@/lib/api/modules/optimization/optimization';
import type { ReliabilityMarker } from '@/lib/api/modules/observation/execution-evidence';
import { createSkillLibraryClient } from '@/lib/api/modules/optimization/skill-library';
import { useTheme } from '@/lib/shared/client/theme-context';
import { traceAgentProfile, traceAgentTimelineTree, type ObservedSkill, type TraceAgentContext, type TraceAgentTimelineNode } from '@/lib/modules/observation/trace-agent-detail';
import { historyOnly, indexTraceSpans, isTeamAgent, teamAgentRows, teamAgentView, teamDispatchCount, spanNumber, spanText, traceDescendants, traceDurationMs as durationMs, traceSpanFailed, traceSpanName,
  traceSpanPayload, traceTimelineRange, traceUsage, type TraceKind } from '@/lib/modules/observation/trace-detail';
import { traceEventDetail, traceSpawnedChild } from '@/lib/modules/observation/trace-event-detail';
import { traceModelEvent } from '@/lib/modules/observation/trace-model-event';
import { copyTraceText } from '@/lib/shared/client/trace-copy';
import { formatDurationMs } from '@/lib/shared/trace-duration';
import { cn } from '@/lib/shared/utils';
import { TraceEventBody, TraceSpanBadge } from './TraceSpanDetails';
import { TraceLlmEventBody } from './TraceLlmEventBody';
import { TracePayload, TraceSectionTitle, tracePayloadDialogClass } from './TracePayload';
import { SPAN_KIND_CLASSES } from './TraceLegacyRows';
import { SmartViewer } from './SmartViewer';
import { TraceRasBadge, TraceRasDetails } from './TraceRasDetails';

const skillLibrary = createSkillLibraryClient();
const slowMs = 60000;
const typeLabel = {
  agent: 'Agent', task: 'Task', model: 'LLM', tool: 'Tool', skill: 'Skill', message: 'Message', ras: 'RAS', span: 'Span',
} as const;
type SpanIndex = ReturnType<typeof indexTraceSpans>;
type SpanRow = SpanIndex['items'][number];
type NodeMarkers = ReadonlyMap<string, readonly ReliabilityMarker[]>;
export type TraceAgentTab = 'overview' | 'timeline' | 'skills' | 'prompt' | 'hooks' | 'evidence';

function countKinds(rows: readonly SpanRow[]) {
  const counts = { agent: 0, task: 0, model: 0, tool: 0, skill: 0, message: 0, ras: 0, span: 0 };
  for (const row of rows) counts[row.kind]++;
  return counts;
}

export function TraceAgentDetails({ revision, teamLinks, row, index, fullIndex, projectId, onSelect, spanHref, evidence, preferredTab, onTabChange, nodeMarkers, latencyMs }: {
  revision?: string;
  row: SpanRow;
  index: SpanIndex;
  fullIndex: SpanIndex;
  projectId: string;
  teamLinks?: TeamLinks;
  onSelect(id: string): void;
  spanHref(id: string): string;
  evidence?: ReactNode;
  preferredTab: TraceAgentTab;
  onTabChange(tab: TraceAgentTab): void;
  nodeMarkers: NodeMarkers;
  latencyMs?: number | null;
}) {
  const { t, localeTag } = useI18n();
  const team = isTeamAgent(row.span);
  const descendants = useMemo(() => team ? teamAgentRows(index, row.span.spanId).slice(1)
    : traceDescendants(index, row.span.spanId), [index, row.span.spanId, team]);
  const separate = useRelatedTeamAgents(projectId, teamLinks ? undefined : row.span, revision);
  const linked = teamLinks ?? separate;
  const counts = countKinds(descendants);
  const taskCount = team ? teamDispatchCount(descendants.map(item => item.span)) : counts.task;
  const displayed = { ...counts, task: taskCount, model: !counts.model && historyOnly(row.span) ? null : counts.model };
  const ownUsage = traceUsage(descendants.map(item => item.span), row.span);
  const payload = traceSpanPayload(row.span);
  const profile = useMemo(() => traceAgentProfile(fullIndex, row.span.spanId), [fullIndex, row.span.spanId]);
  const { parent, depth } = profile;
  const childAgents = team && index.rootId === fullIndex.rootId
    ? profile.children.filter(item => index.byId.has(item.span.spanId)) : profile.children;
  const { events, prompts, hooks, skills, childrenByEvent } = useMemo(() => team ? traceAgentProfile(index, row.span.spanId) : profile,
    [team, profile, index, row.span.spanId]);
  const childCount = childAgents.length + linked.children.length;
  const tabs: { id: TraceAgentTab; label: string; count?: number }[] = [
    { id: 'overview', label: t('traceDetail.overview') },
    { id: 'timeline', label: t('observation.trace-timeline.chronological'), count: events.length },
    { id: 'skills', label: 'Skills', count: skills.length },
    ...(prompts.length ? [{ id: 'prompt' as const, label: t('traceAgent.systemPrompt'), count: prompts.length }] : []),
    ...(hooks.length ? [{ id: 'hooks' as const, label: t('traceDetail.hookContext'), count: hooks.length }] : []),
    ...(evidence ? [{ id: 'evidence' as const, label: t('traceDetail.evidence') }] : []),
  ];
  const tab = tabs.some(item => item.id === preferredTab) ? preferredTab : 'overview';
  const duration = latencyMs === undefined ? durationMs(traceTimelineRange(index, row)) : latencyMs ?? undefined;
  const totalDuration = latencyMs === undefined ? Number(index.duration) / 1_000_000 : duration;
  const share = totalDuration && duration !== undefined ? Math.min(100, duration * 100 / totalDuration) : undefined;
  const fields = row.span.attributes;
  const parallel = spanNumber(fields.parallelCallCount);
  const subtype = spanText(fields.subagentType, fields['agent.subagent.type']);
  const name = traceSpanName(row.span);
  const failed = traceSpanFailed(row.span) ||
    (row.span.spanId !== fullIndex.rootId && descendants.some(item => traceSpanFailed(item.span)));
  const slow = (duration ?? 0) > slowMs;
  return <section aria-label={t('observation.trace-timeline.step-details')} className="min-h-0 min-w-0"
    style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
    <div style={{ padding: '0.75rem 1rem 0', flexShrink: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.375rem' }}>
        <span className={cn('size-2 shrink-0 rounded-full', failed ? 'bg-error' : slow ? 'bg-warning' : 'bg-foreground-muted')} />
        <h3 className="min-w-0 truncate" style={{ margin: 0, fontSize: '0.9375rem', fontWeight: 600 }}>
          {name ?? t('observation.trace-workspace.untitled-span')}
        </h3>
        {team && row.span.spanId !== index.rootId && <Link href={spanHref(row.span.spanId)} className="text-xs text-primary hover:underline">
          {t('traceAgent.openAlone')} ↗
        </Link>}
        {parallel !== undefined && parallel > 1 && <span style={{ fontSize: '0.625rem', padding: '0.125rem 0.4375rem', background: 'var(--background-tertiary)', border: '1px solid var(--border)', color: 'var(--foreground-muted)', borderRadius: 999, fontWeight: 500 }}>
          {t('traceAgent.parallel', { count: parallel.toLocaleString(localeTag) })}
        </span>}
        <span className="flex-1" />
        <span style={{ fontSize: '0.6875rem', color: 'var(--foreground-muted)' }}>{t('traceDetail.spanDepth')}: {depth}</span>
        {subtype && name?.toLowerCase() !== subtype.toLowerCase() && <span style={{ fontSize: '0.5625rem', padding: '0.125rem 0.4375rem', background: 'var(--background-tertiary)', border: '1px solid var(--border)', color: 'var(--foreground-muted)', borderRadius: 4 }}>{subtype}</span>}
      </div>
      {duration !== undefined && <div className="mb-2">
        {share !== undefined && <div className="h-1 overflow-hidden rounded-sm bg-background-secondary">
          <div className={cn('h-full rounded-sm transition-[width]', slow ? 'bg-warning' : 'bg-primary')} style={{ width: share + '%' }} />
        </div>}
        <div className="mt-0.5 flex justify-between text-xs text-foreground-muted">
          <span className={cn('font-semibold', slow ? 'text-warning' : 'text-foreground')}>{formatDurationMs(duration, localeTag)}</span>
          {share !== undefined && <span>{t('traceDetail.durationShare', { percent: Math.round(share) })}</span>}
        </div>
      </div>}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 0, borderBottom: '1px solid var(--border)', marginTop: '0.25rem' }}>
        {tabs.map(({ id, label, count }) => <button type="button" key={id} aria-pressed={tab === id} onClick={() => onTabChange(id)} style={{
          padding: '0.4rem 0.75rem', fontSize: '0.75rem', border: 'none',
          borderBottom: tab === id ? '2px solid var(--primary)' : '2px solid transparent',
          background: 'transparent', color: tab === id ? 'var(--primary)' : 'var(--foreground-muted)',
          cursor: 'pointer', fontWeight: tab === id ? 600 : 400, transition: 'color 0.12s',
          display: 'flex', alignItems: 'center', gap: 5, marginBottom: -1,
        }}>{label}{count != null && <span style={{
          fontSize: '0.5625rem', padding: '0 4px', borderRadius: 8,
          background: tab === id ? 'var(--primary-subtle)' : 'var(--background-tertiary)',
          color: tab === id ? 'var(--primary)' : 'var(--foreground-muted)',
          fontVariantNumeric: 'tabular-nums', fontWeight: 600, minWidth: 16, textAlign: 'center',
        }}>{count}</span>}</button>)}
      </div>
    </div>
    <div className="min-h-0 overscroll-contain" style={{ flex: 1, overflowY: 'scroll', padding: '0.75rem 1rem' }}>
      {tab === 'overview' && <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <section aria-label={t('traceDetail.parentAgent')}>
          <h4 className="mb-2 text-xs font-semibold text-foreground-muted">{t('traceDetail.parentAgent')}</h4>
          {parent ? <AgentRelationCard row={parent} index={fullIndex} href={spanHref(parent.span.spanId)}
              locate={team && index.byId.has(parent.span.spanId) ? onSelect : undefined} label={t('traceAgent.openParent')} />
            : linked.parent ? <ExternalAgentLink item={linked.parent} />
            : <div className="rounded-md border border-border bg-background-secondary p-2">
              <span role="status" className="text-sm text-foreground-muted">{t('traceDetail.noParent')}</span>
            </div>}
        </section>
        <section aria-label={t('traceDetail.childAgents')}>
          <h4 className="mb-2 text-xs font-semibold text-foreground-muted">{t('traceDetail.childAgents')} ({childCount})</h4>
          <div className="flex flex-col gap-1.5">
            {childAgents.map(item => <AgentRelationCard key={item.span.spanId} row={item} index={fullIndex}
              locate={team && index.byId.has(item.span.spanId) ? onSelect : undefined}
              durationBasisMs={duration} href={spanHref(item.span.spanId)} label={t('traceAgent.openChild')} />)}
            {linked.children.map(item => <ExternalAgentLink key={item.traceId + item.spanId} item={item} />)}
            {!childCount && <p className="text-sm text-foreground-muted">{t('traceDetail.noChildren')}</p>}
          </div>
        </section>
        <section>
          <TraceSectionTitle>{t('traceDetail.calls')}</TraceSectionTitle>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '0.5rem' }}>
            {(['task', 'tool', 'skill', 'model'] as const).map(kind => <div key={kind}
              title={team && kind === 'task' ? t(taskCount === null ? 'traceAgent.unknownTasks' : 'traceAgent.directTasks') : undefined} style={{
              padding: '0.5rem 0.75rem', background: 'var(--background-secondary)', border: '1px solid var(--border)', borderRadius: 6, textAlign: 'center',
            }}>
              <div style={{
                fontSize: '1.125rem', fontWeight: 700, color: !displayed[kind] ? 'var(--foreground-muted)' : 'var(--foreground)', fontVariantNumeric: 'tabular-nums',
              }}>{displayed[kind]?.toLocaleString(localeTag) ?? '—'}</div>
              <div style={{ fontSize: '0.5625rem', color: 'var(--foreground-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginTop: 2 }}>
                {typeLabel[kind]}
              </div>
            </div>)}
          </div>
        </section>
        <section>
          <TraceSectionTitle>{t('traceDetail.tokens')}</TraceSectionTitle>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(112px, 1fr))', gap: '0.5rem' }}>
            {([['input', 'Input'], ['output', 'Output'], ['cacheRead', 'Cache Read'], ['cacheWrite', 'Cache Write'], ['total', 'Total']] as const)
              .filter(([key]) => (ownUsage[key] ?? 0) > 0 || key === 'total')
              .map(([key, label]) => <div key={key} style={{
                padding: '0.5rem', minWidth: 0, background: 'var(--background-secondary)', border: '1px solid var(--border)', borderRadius: 6, textAlign: 'center',
              }}>
                <div style={{ fontSize: '0.875rem', fontWeight: 700, color: 'var(--foreground)', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }}>
                  {ownUsage[key]?.toLocaleString(localeTag) ?? '—'}
                </div>
                <div style={{ fontSize: '0.5625rem', color: 'var(--foreground-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginTop: 2 }}>{label}</div>
              </div>)}
          </div>
        </section>
        <TraceTopNodes rows={descendants} onSelect={onSelect} nodeMarkers={nodeMarkers} />
      </div>}
      {tab === 'timeline' && <AgentTimeline events={events} childrenByEvent={childrenByEvent} spanHref={spanHref} index={team ? index : fullIndex}
        onSelect={onSelect} nodeMarkers={nodeMarkers} />}
      {tab === 'skills' && <SkillsTab key={JSON.stringify(skills)} projectId={projectId} skills={skills} />}
      {tab === 'prompt' && <ContextBlock entries={prompts} />}
      {tab === 'hooks' && <ContextBlock entries={hooks} hook />}
      {tab === 'evidence' && <div className="space-y-3">
        {payload.input != null && <TracePayload title="Input" value={payload.input} />}
        {payload.output != null && <TracePayload title="Output" value={payload.output} />}
        {evidence}
      </div>}
    </div>
  </section>;
}

function TraceTopNodes({ rows, onSelect, nodeMarkers }: { rows: SpanRow[]; onSelect(id: string): void; nodeMarkers: NodeMarkers }) {
  const { t, localeTag } = useI18n();
  const [tab, setTab] = useState<'duration' | 'tokens' | 'slow' | 'ras'>('duration');
  const longest = rows.filter(row => (durationMs(row) ?? 0) > 0).sort((a, b) => durationMs(b)! - durationMs(a)!);
  const tabs = [
    { id: 'duration', icon: '⏱', label: t('traceDetail.topDuration'), rows: longest.slice(0, 5) },
    { id: 'tokens', icon: '💬', label: t('traceDetail.topTokens'), rows: rows.filter(row => row.tokens !== undefined).sort((a, b) => b.tokens! - a.tokens!).slice(0, 5) },
    { id: 'slow', icon: '⚠', label: t('traceDetail.slowNodes'), rows: longest.filter(row => durationMs(row)! > slowMs) },
    { id: 'ras', icon: '🛡', label: t('traceDetail.faultNodes'), rows: rows.filter(row => nodeMarkers.has(row.span.spanId) || traceSpanFailed(row.span)) },
  ] as const;
  if (tabs.every(item => item.rows.length === 0)) return null;
  const items = tabs.find(item => item.id === tab)!.rows;
  return <div style={{ marginTop: '0.5rem' }}>
    <TraceSectionTitle>{t('traceDetail.quickLocate')}</TraceSectionTitle>
    <div style={{ border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
      <div style={{ display: 'flex', borderBottom: '1px solid var(--border)', background: 'var(--background-secondary)' }}>
        {tabs.map(item => <button type="button" key={item.id} onClick={() => setTab(item.id)} aria-pressed={tab === item.id} style={{
          flex: 1, padding: '0.3125rem 0.25rem', fontSize: '0.625rem', border: 'none',
          borderBottom: tab === item.id ? '2px solid var(--primary)' : '2px solid transparent',
          background: 'transparent', color: tab === item.id ? 'var(--primary)' : 'var(--foreground-muted)',
          cursor: 'pointer', fontWeight: tab === item.id ? 600 : 400, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 3,
        }}>
          <span aria-hidden>{item.icon}</span><span className="whitespace-nowrap">{item.label}</span>
          <span className="min-w-3.5 rounded-md bg-background-tertiary px-0.5 text-[8px] tabular-nums">{item.rows.length}</span>
        </button>)}
      </div>
      <div className="flex flex-col">
        {items.length === 0 && <p className="p-3 text-center text-sm italic text-foreground-muted">{tab === 'tokens' ? t('traceDetail.tokensUnavailable') : t('traceDetail.noRankedNodes')}</p>}
        {items.slice(0, 100).map((item, i) => <button type="button" key={item.span.spanId} onClick={() => onSelect(item.span.spanId)}
          className={cn('flex cursor-pointer items-center gap-2 px-2 py-1.5 text-left transition-colors hover:bg-background-secondary',
            i < items.length - 1 && 'border-b border-border')}>
          <span className="w-3 shrink-0 text-right text-xs tabular-nums text-foreground-muted">{i + 1}</span>
          <TraceSpanBadge span={item.span} />
          {tab === 'ras' && nodeMarkers.has(item.span.spanId) && <TraceRasBadge markers={nodeMarkers.get(item.span.spanId)!} compact />}
          <span className="min-w-0 flex-1 truncate text-xs text-foreground">{traceSpanName(item.span)}</span>
          <span className={cn('shrink-0 text-xs font-semibold tabular-nums', (durationMs(item) ?? 0) > slowMs ? 'text-warning' : 'text-foreground-muted')}>
            {tab === 'tokens' ? item.tokens?.toLocaleString(localeTag) : formatDurationMs(durationMs(item), localeTag)}
          </span>
          <span className="shrink-0 text-xs text-primary">→</span>
        </button>)}
      </div>
    </div>
  </div>;
}

function AgentRelationCard({ row, index, href, label, durationBasisMs, locate }: {
  locate?: (id: string) => void;
  row: SpanRow; index: SpanIndex; href: string; label: string; durationBasisMs?: number;
}) {
  const { localeTag } = useI18n();
  const branch = useMemo(() => isTeamAgent(row.span) ? teamAgentView(index, row.span.spanId) : index, [index, row.span]);
  const duration = durationMs(traceTimelineRange(branch, row));
  const tokens = traceUsage(traceDescendants(branch, row.span.spanId).map(item => item.span), row.span).total;
  const slow = (duration ?? 0) > slowMs;
  const share = duration !== undefined && durationBasisMs && durationBasisMs > 0 ? Math.min(100, duration / durationBasisMs * 100) : undefined;
  const name = traceSpanName(row.span);
  return <Link href={href} onNavigate={locate ? event => {
    event.preventDefault();
    locate(row.span.spanId);
  } : undefined} aria-label={[label, name].filter(Boolean).join(' · ')}
    className="block w-full rounded-md border border-border bg-background-secondary p-2 text-left transition-colors hover:bg-background-tertiary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
    <span className="flex items-center gap-2">
      {duration !== undefined && <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', slow ? 'bg-warning' : 'bg-foreground-muted')} />}
      <span className="flex-1 truncate text-sm font-medium">{name}</span>
      <span className={cn('shrink-0 font-mono text-xs tabular-nums', slow ? 'text-warning' : 'text-foreground-muted')}>
        {duration !== undefined ? formatDurationMs(duration, localeTag) : '—'}
      </span>
      <span className="shrink-0 font-mono text-xs tabular-nums text-foreground-muted">{tokens?.toLocaleString(localeTag) ?? '—'}</span>
    </span>
    {share !== undefined && <span className="mt-1.5 block h-[3px] overflow-hidden rounded-sm bg-background-tertiary" aria-hidden>
      <span className={cn('block h-full rounded-sm', slow ? 'bg-warning' : 'bg-foreground-muted')} style={{ width: share + '%' }} />
    </span>}
  </Link>;
}

const eventKinds = ['model', 'tool', 'task', 'span', 'skill', 'message', 'ras'] as const;

function AgentTimeline({ events, childrenByEvent, spanHref, index, onSelect, nodeMarkers }: {
  events: SpanRow[]; childrenByEvent: Map<string, SpanRow[]>; spanHref(id: string): string; index: SpanIndex; onSelect(id: string): void;
  nodeMarkers: NodeMarkers;
}) {
  const { t } = useI18n();
  const [filter, setFilter] = useState<TraceKind | 'all'>('all');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [selected, setSelected] = useState<SpanRow>();
  const counts = countKinds(events);
  const selectedFilter = filter === 'all' || counts[filter] > 0 ? filter : 'all';
  const visible = selectedFilter === 'all' ? events : events.filter(row => row.kind === selectedFilter);
  const tree = traceAgentTimelineTree(visible, index);
  const toggle = (id: string) => setCollapsed(state => ({ ...state, [id]: !state[id] }));
  const filters = [{ kind: 'all' as const, count: events.length, label: t('traceAgent.allEvents') },
    ...eventKinds.filter(kind => counts[kind]).map(kind => ({
      kind, count: counts[kind], label: kind === 'message' ? 'User' : kind === 'span' ? 'Chain' : typeLabel[kind],
    }))];
  return <div className="flex flex-col gap-3">
    <div className="flex flex-wrap items-center gap-1.5">
      {filters.map(({ kind, count, label }) => {
        const meta = kind === 'all' ? null : SPAN_KIND_CLASSES[kind === 'model' ? 'llm' : kind === 'message' ? 'user' : kind === 'span' ? 'chain' : kind];
        const active = selectedFilter === kind;
        return <button type="button" key={kind} aria-pressed={active} onClick={() => setFilter(kind)}
          className={cn('inline-flex items-center gap-1 px-2 py-0.5 text-xs font-medium border rounded-full transition-colors',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            active && meta ? meta.chip + ' font-bold' : active ? 'bg-background-tertiary border-border text-foreground font-bold'
              : 'bg-transparent border-border text-foreground-muted hover:bg-background-secondary')}>
          {label}
          <span className={cn('inline-flex items-center justify-center px-1 min-w-[16px] rounded-full tabular-nums text-xs font-semibold',
            active && meta ? 'bg-background/40' : 'bg-background-tertiary text-foreground-muted')}>{count}</span>
        </button>;
      })}
    </div>
    {tree.length === 0 ? <div className="py-3 text-sm text-foreground-muted">{t('traceAgent.noEvents')}</div>
      : <div style={{ display: 'flex', flexDirection: 'column' }}>
        {tree.map(node => <AgentTimelineBranch key={node.row.span.spanId} node={node} indented={false} last={false}
          collapsed={collapsed} onToggle={toggle} onShow={setSelected} spanHref={spanHref} childrenByEvent={childrenByEvent} nodeMarkers={nodeMarkers} />)}
      </div>}
    {selected && <AgentTimelineDialog key={selected.span.spanId} row={selected} index={index} spanHref={spanHref} onSelect={onSelect}
      onClose={() => setSelected(undefined)} markers={nodeMarkers.get(selected.span.spanId)} />}
  </div>;
}

function AgentTimelineBranch({ node, indented, last, collapsed, onToggle, onShow, spanHref, childrenByEvent, nodeMarkers }: {
  node: TraceAgentTimelineNode; indented: boolean; last: boolean; collapsed: Record<string, boolean>;
  onToggle(id: string): void; onShow(row: SpanRow): void; spanHref(id: string): string;
  childrenByEvent: Map<string, SpanRow[]>;
  nodeMarkers: NodeMarkers;
}) {
  const { t, localeTag } = useI18n();
  const { row, children } = node;
  const id = row.span.spanId;
  const hasChildren = children.length > 0;
  const expanded = hasChildren && !collapsed[id];
  const time = new Date(Number(row.start / 1000000n)).toLocaleTimeString(localeTag);
  const duration = durationMs(row);
  const summary = spanText(row.span.attributes.summary, traceSpanName(row.span)) ?? t('traceTree.empty');
  const spawned = childrenByEvent.get(id);
  return <div>
    <div className="relative flex items-start gap-1.5 rounded-md px-2 py-1.5">
      {indented && <>
        <span className={cn('absolute left-[-18px] top-0 w-3.5', last ? 'h-1/2 border-b border-border' : 'h-full')} />
        <span className="absolute left-[-5px] top-1/2 h-px w-1.5 -translate-y-1/2 bg-border" />
      </>}
      {hasChildren ? <button type="button" onClick={() => onToggle(id)} aria-expanded={expanded}
        aria-label={t(expanded ? 'traceTree.collapseAll' : 'traceTree.expandAll')}
        className="mt-0.5 flex size-4 shrink-0 cursor-pointer items-center justify-center p-0 text-foreground-muted hover:text-foreground">
        {expanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
      </button> : <span className="mt-0.5 size-4 shrink-0" />}
      <TraceSpanBadge span={row.span} className="mt-0.5" />
      {nodeMarkers.has(id) && <TraceRasBadge markers={nodeMarkers.get(id)!} compact />}
      {(traceSpanFailed(row.span) || traceEventDetail(row.span).failure) && <span className="shrink-0 text-xs text-error">{t('traceAgent.eventFailed')}</span>}
      <div className="min-w-0 flex-1">
        <button type="button" onClick={() => onShow(row)} className="block w-full cursor-pointer text-left">
          <span className="line-clamp-2 break-words text-sm leading-snug text-foreground">{summary}</span>
        </button>
        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-foreground-muted">
          <span>{time}</span>
          {duration !== undefined && <span className="tabular-nums">{formatDurationMs(duration, localeTag)}</span>}
          {row.tokens ? <span className="tabular-nums">{row.tokens.toLocaleString(localeTag)} tok</span> : null}
          {spawned?.map(child => <Link key={child.span.spanId} href={spanHref(child.span.spanId)}
            aria-label={t('traceAgent.goToChild') + ' · ' + traceSpanName(child.span)}
            className="cursor-pointer border-0 bg-transparent p-0 text-xs font-semibold text-primary hover:underline">
            → {t('traceAgent.goToChild')}
          </Link>)}
        </div>
      </div>
      <button type="button" onClick={() => onShow(row)} aria-label={t('traceAgent.view') + ' · ' + summary}
        style={{ fontSize: '0.5625rem', color: 'var(--foreground-muted)', flexShrink: 0, cursor: 'pointer', marginTop: 3, whiteSpace: 'nowrap' }}>
        {t('traceAgent.view')} ›
      </button>
    </div>
    {expanded && <div style={{ borderLeft: '1px solid var(--border)', marginLeft: 18 }}>
      {children.map((child, i) => <AgentTimelineBranch key={child.row.span.spanId} node={child} indented last={i === children.length - 1}
        collapsed={collapsed} onToggle={onToggle} onShow={onShow} spanHref={spanHref} childrenByEvent={childrenByEvent} nodeMarkers={nodeMarkers} />)}
    </div>}
  </div>;
}

function AgentTimelineDialog({ row, index, onClose, spanHref, onSelect, markers }: {
  row: SpanRow; index: SpanIndex; onClose(): void; spanHref(id: string): string; onSelect(id: string): void;
  markers?: readonly ReliabilityMarker[];
}) {
  const { t, localeTag } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => { dialog.current?.showModal(); }, []);
  const duration = durationMs(row);
  const title = traceSpanName(row.span) ?? t('observation.trace-workspace.untitled-span');
  return <dialog ref={dialog} onClose={onClose} aria-labelledby={titleId}
    className={cn(tracePayloadDialogClass, 'max-h-[82vh] max-w-[700px] p-0 open:flex open:flex-col')}>
    <header className="relative flex shrink-0 flex-row items-center gap-2 space-y-0 border-b border-border p-4 pr-12">
      <TraceSpanBadge span={row.span} size="sm" />
      <h4 id={titleId} className="flex-1 truncate text-sm font-semibold text-foreground">{title}</h4>
      <div className="flex shrink-0 items-center gap-3 text-xs text-foreground-muted">
        <span>{new Date(Number(row.start / 1000000n)).toLocaleTimeString(localeTag)}</span>
        {duration !== undefined && <span className="tabular-nums">{formatDurationMs(duration, localeTag)}</span>}
        {row.tokens ? <span className="tabular-nums">{row.tokens.toLocaleString(localeTag)} tok</span> : null}
      </div>
      <Button variant="ghost" size="icon" aria-label={t('traceTree.close')} className="absolute right-2 size-8" onClick={() => dialog.current?.close()}>
        <X className="size-4" />
      </Button>
    </header>
    <div className="flex flex-col gap-4 overflow-auto p-4">
      <TraceRasDetails markers={markers} />
      {!markers?.length && (row.kind === 'model' ? <TraceLlmEventBody event={traceModelEvent(row.span, index.items.map(item => item.span))} />
        : <TraceEventBody span={row.span} spawnedChild={traceSpawnedChild(index, row.span)} spanHref={spanHref}
          select={id => { dialog.current?.close(); onSelect(id); }} />)}
    </div>
  </dialog>;
}

function SkillsTab({ projectId, skills }: { projectId: string; skills: ObservedSkill[] }) {
  const { t } = useI18n();
  const [result, setResult] = useState<{ assets: Map<string, OptimizationSkill | null>; failures: string[] }>();
  useEffect(() => {
    if (skills.length === 0) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      const assets = new Map<string, OptimizationSkill | null>();
      const failures: string[] = [];
      for (const name of new Set(skills.map(skill => skill.name))) {
        if (signal.aborted) return;
        try {
          assets.set(name, await skillLibrary.getSkill(projectId, name, signal));
        } catch (error) {
          if (signal.aborted) return;
          if (error instanceof ApiRequestError && error.status === 404) assets.set(name, null);
          else failures.push(errorMessage(error));
        }
      }
      if (!signal.aborted) setResult({ assets, failures });
    })();
    return () => controller.abort();
  }, [projectId, skills]);

  const box = (message: string) => <div style={{
    padding: '1rem', background: 'var(--background-secondary)', border: '1px solid var(--border)', borderRadius: 8,
    color: 'var(--foreground-muted)', fontSize: '0.75rem', textAlign: 'center',
  }}>{message}</div>;
  if (skills.length === 0) return box(t('traceAgent.skillsEmpty'));
  if (!result) return <div role="status">{box(t('traceAgent.loadingSkills'))}</div>;
  const managed = skills.filter(skill => result.assets.get(skill.name));
  const unregistered = skills.filter(skill => result.assets.get(skill.name) === null);
  const unresolved = skills.filter(skill => !result.assets.has(skill.name));
  const rows = (rows: ObservedSkill[]) => <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
    {rows.map(skill => <SkillUsageCard key={JSON.stringify([skill.name, skill.version])} skill={skill} asset={result.assets.get(skill.name)} />)}
  </div>;
  const group = (title: string, empty: string, items: ObservedSkill[]) => <div>
    <TraceSectionTitle>{title} ({items.length})</TraceSectionTitle>
    {items.length ? rows(items) : <div style={{
      padding: '0.75rem', border: '1px dashed var(--border)', borderRadius: 8, color: 'var(--foreground-muted)',
      fontSize: '0.75rem', background: 'var(--background-secondary)',
    }}>{empty}</div>}
  </div>;

  return <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
    {group(t('traceAgent.managedAssets'), t('traceAgent.noManagedSkill'), managed)}
    {group(t('traceAgent.unregisteredAssets'), t('traceAgent.noUnregisteredSkill'), unregistered)}
    {result.failures.map((error, i) => <p role="alert" className="text-xs text-error" key={i}>{error}</p>)}
    {unresolved.length > 0 && rows(unresolved)}
  </div>;
}

function SkillUsageCard({ skill, asset }: { skill: ObservedSkill; asset?: OptimizationSkill | null }) {
  const { t } = useI18n();
  const managed = !!asset;
  const reported = skill.version;
  const version = reported ?? (managed ? String(asset.activeVersion) : undefined);
  const reportedNumber = reported && /^v?\d+$/i.test(reported) ? Number(reported.replace(/^v/i, '')) : undefined;
  const matchedVersion = reported ? asset?.versions.find(item => item.version === reportedNumber || item.semanticVersion === reported)?.version
    : asset?.activeVersion;
  const targetVersion = matchedVersion ?? (Number.isSafeInteger(reportedNumber) ? reportedNumber : undefined);
  const versionLabel = version === undefined ? t('traceAgent.versionUnknown') : /^v/i.test(version) ? version : 'v' + version;
  const versionHint = reported ? t('traceAgent.versionReported') : managed ? t('traceAgent.versionActive')
    : asset === null ? t('traceAgent.versionUnmatched') : '';
  const href = '/config/skills?' + new URLSearchParams({ openSkill: asset?.name ?? skill.name,
    ...(targetVersion !== undefined ? { openVersion: String(targetVersion) } : {}) });
  const color = managed ? 'var(--success, #16a34a)' : 'var(--warning, #d97706)';
  return <div style={{
    display: 'flex', alignItems: 'center', gap: '0.75rem', padding: '0.625rem 0.75rem',
    border: '1px solid var(--border)', borderRadius: 8, background: managed ? 'var(--card-bg)' : 'var(--background-secondary)',
  }}>
    <span style={{ width: 7, height: 7, borderRadius: '50%', background: asset === undefined ? 'var(--foreground-muted)' : color, flexShrink: 0 }} />
    <div style={{ flex: 1, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: '0.8125rem', fontWeight: 600, color: 'var(--foreground)' }}>
          {managed ? <Link href={href} prefetch={false} className="text-primary hover:underline">{skill.name}</Link>
            : <span title={asset === null ? t('traceAgent.unregisteredSkillHelp') : undefined} className="text-foreground-muted">{skill.name}</span>}
        </span>
        {asset !== undefined && <span style={{
          fontSize: '0.5625rem', fontWeight: 700, padding: '0.1rem 0.4rem', borderRadius: 999, border: '1px solid ' + color, color,
          background: managed ? 'var(--success-subtle, rgba(22, 163, 74, 0.10))' : 'var(--warning-subtle, rgba(217, 119, 6, 0.10))',
        }}>{t(managed ? 'traceAgent.managed' : 'traceAgent.unregistered')}</span>}
      </div>
      <div style={{ marginTop: 3, display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: '0.6875rem', color: 'var(--foreground-muted)' }}>
        <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--foreground-secondary)' }}>{versionLabel}</span>
        {versionHint && <span>{versionHint}</span>}
        {reported && managed && targetVersion === undefined && <span>{t('traceAgent.unmatchedReportedVersion')}</span>}
        {reported && managed && matchedVersion !== asset.activeVersion &&
          <span>{t('traceAgent.currentActive', { version: asset.activeVersion })}</span>}
      </div>
    </div>
  </div>;
}

function ContextBlock({ entries, hook = false }: { entries: TraceAgentContext[]; hook?: boolean }) {
  const { t, localeTag } = useI18n();
  const [selected, setSelected] = useState<number>();
  const title = t(hook ? 'traceDetail.hookContext' : 'traceAgent.systemPrompt');
  const active = selected === undefined ? undefined : entries[selected];
  return <>
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
      {entries.map((entry, i) => {
        const chars = entry.length ?? entry.text.length;
        const firstLine = entry.text.split('\n').find(line => line.trim()) ?? '';
        const label = firstLine.length > 72 ? firstLine.slice(0, 72) + '…' : firstLine;
        return <button type="button" key={i} onClick={() => setSelected(i)}
          className="border border-border bg-background-secondary text-left hover:bg-background-tertiary"
          style={{ display: 'flex', alignItems: 'center', gap: '0.625rem', padding: '0.5rem 0.75rem', borderRadius: 6, cursor: 'pointer', transition: 'background 0.1s' }}>
          <span aria-hidden style={{ fontSize: '0.75rem', color: 'var(--foreground-muted)', flexShrink: 0 }}>{hook ? '🪝' : '📄'}</span>
          {entry.hookEvent && <span style={{ fontSize: '0.625rem', padding: '0.125rem 0.375rem', background: 'var(--background-tertiary)', border: '1px solid var(--border)', color: 'var(--foreground-muted)', borderRadius: 4, flexShrink: 0 }}>{entry.hookEvent}</span>}
          <span style={{ flex: 1, fontSize: '0.8125rem', color: 'var(--foreground)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label || title}</span>
          <span style={{ fontSize: '0.625rem', color: 'var(--foreground-muted)', fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
            {t('traceTree.chars', { n: chars.toLocaleString(localeTag) })}
          </span>
          {entry.modelID && <span style={{ fontSize: '0.625rem', color: 'var(--foreground-muted)', flexShrink: 0 }}>{entry.modelID}</span>}
          {entry.sha256 && <span title={entry.sha256} style={{ fontSize: '0.625rem', color: 'var(--foreground-muted)', fontFamily: 'monospace', flexShrink: 0 }}>{entry.sha256.slice(0, 8)}</span>}
          <span style={{ fontSize: '0.625rem', color: 'var(--foreground-muted)', flexShrink: 0 }}>{t('traceAgent.view')} ›</span>
        </button>;
      })}
    </div>
    {active && selected !== undefined && <ContextDialog key={selected} entry={active} index={selected} total={entries.length}
      title={hook && active.hookName ? title + ' · ' + active.hookName : title} onClose={() => setSelected(undefined)} />}
  </>;
}

function ContextDialog({ entry, index, total, title, onClose }: {
  entry: TraceAgentContext; index: number; total: number; title: string; onClose(): void;
}) {
  const { t, localeTag } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const { theme } = useTheme();
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<Error>();
  useEffect(() => { dialog.current?.showModal(); }, []);
  async function copy() {
    try {
      await copyTraceText(entry.text);
      setCopied(true);
      setCopyError(undefined);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      setCopyError(createUiError('common.copyFailed', 'WEB_TRACE_COPY_FAILED'));
    }
  }
  return <dialog ref={dialog} onClose={onClose} aria-labelledby={titleId}
    className={cn(tracePayloadDialogClass, 'max-h-[88vh] max-w-[780px] p-0 open:flex open:flex-col')}>
    <header className="relative flex shrink-0 flex-row flex-wrap items-center gap-3 space-y-0 border-b border-border p-4 pr-12">
      <h4 id={titleId} className="rounded-sm border border-border bg-background-secondary px-2 py-0.5 text-xs font-bold uppercase tracking-wider text-foreground-muted">{title}</h4>
      {entry.hookEvent && <span className="text-xs text-foreground-muted">{entry.hookEvent}</span>}
      {total > 1 && <span className="text-xs text-foreground-muted">{index + 1} / {total}</span>}
      <div className="flex-1" />
      <span className="text-xs tabular-nums text-foreground-muted">{t('traceTree.chars', { n: (entry.length ?? entry.text.length).toLocaleString(localeTag) })}</span>
      {entry.modelID && <span className="text-xs text-foreground-muted">{entry.modelID}</span>}
      {entry.sha256 && <span title={entry.sha256} className="font-mono text-xs text-foreground-muted">{entry.sha256.slice(0, 8)}</span>}
      <Button variant={copied ? 'default' : 'outline'} size="sm" onClick={() => void copy()} className="h-7 text-xs">
        {copied ? <Check className="size-3" /> : <Copy className="size-3" />}{t(copied ? 'traceTree.copied' : 'traceTree.copy')}
      </Button>
      <Button variant="ghost" size="icon" aria-label={t('traceTree.close')} className="absolute right-2 size-8" onClick={() => dialog.current?.close()}>
        <X className="size-4" />
      </Button>
    </header>
    {copyError && <p role="alert" className="px-4 py-2 text-xs text-error">{errorMessage(copyError)}</p>}
    <div tabIndex={0} className="min-h-0 flex-1 overflow-auto p-6">
      <SmartViewer text={entry.text} type="markdown" toolbar={false} maxHeight="none" theme={theme} unescape={false} fullContent />
    </div>
  </dialog>;
}
