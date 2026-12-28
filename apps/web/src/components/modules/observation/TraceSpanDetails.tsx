'use client';

import Link from 'next/link';
import { copyTraceText } from '@/lib/shared/client/trace-copy';
import { formatDurationMs } from '@/lib/shared/trace-duration';
import { evaluationPublicText } from '@/lib/shared/evaluation-public-text';
import type { TraceModelEvent } from '@/lib/modules/observation/trace-model-event';

import { useState } from 'react';
import { useI18n } from '@/i18n/provider';
import type { ObservationSpan } from '@/lib/api/modules/observation/observation';
import type { ReliabilityMarker } from '@/lib/api/modules/observation/execution-evidence';
import {
  historyOnly, spanText, traceSpanFailed, traceSpanIsUserMessage, traceSpanKind, traceSpanName, traceSpanUsage, traceTaskIteration,
} from '@/lib/modules/observation/trace-detail';
import { traceEventDetail, traceEventTitle, type TraceSpawnedChild } from '@/lib/modules/observation/trace-event-detail';
import { cn } from '@/lib/shared/utils';
import { SPAN_KIND_CLASSES } from './TraceLegacyRows';
import { TracePayload } from './TracePayload';
import { TraceLlmEventBody } from './TraceLlmEventBody';
import { TraceRasDetails } from './TraceRasDetails';

export { TraceCopy, TracePayload, TraceSectionTitle, tracePayloadDialogClass } from './TracePayload';

export function traceSpanVisualKind(span: ObservationSpan) {
  const kind = traceSpanKind(span);
  if (kind === 'model') return 'llm';
  if (kind === 'message') return 'user';
  if (kind === 'span') return 'chain';
  return kind;
}

export function traceSpanIsChain(span: ObservationSpan) {
  return traceTaskIteration(span) !== undefined || span.attributes.kind === 'chain' || span.attributes.trace_kind === 'chain';
}

function messageBadgeLabel(span: ObservationSpan, t: ReturnType<typeof useI18n>['t']) {
  if (traceSpanIsUserMessage(span)) return 'USER';
  if (span.attributes.role === 'assistant') return t('observation.trace-timeline.kind-assistant');
  if (span.attributes.role === 'system') return t('observation.trace-timeline.kind-system');
  return t('observation.trace-timeline.kind-message');
}

export function TraceSpanBadge({ span, size = 'xs', className }: { span: ObservationSpan; size?: 'xs' | 'sm'; className?: string }) {
  const { t } = useI18n();
  const kind = traceSpanKind(span);
  const label = traceTaskIteration(span) !== undefined ? t('observation.trace-timeline.kind-iteration')
    : kind === 'message' ? messageBadgeLabel(span, t) : ({
    agent: t('common.agent'), task: 'TASK', model: 'LLM', tool: 'TOOL', skill: 'SKILL', ras: 'RAS',
    span: traceSpanIsChain(span) ? 'CHAIN' : 'SPAN',
  })[kind];
  return <span className={cn('inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-sm border font-bold tracking-wider',
    kind !== 'agent' && 'uppercase',
    size === 'sm' ? 'h-5 px-1.5 text-xs' : 'h-4 px-1 text-[10px]', SPAN_KIND_CLASSES[traceSpanVisualKind(span)].chip, className)}>{label}</span>;
}

function formatClockMs(nanoseconds?: string) {
  if (nanoseconds === undefined) return null;
  const date = new Date(Number(BigInt(nanoseconds) / 1000000n));
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleTimeString('zh-CN', { hour12: false }) + '.' + String(date.getMilliseconds()).padStart(3, '0');
}

export function TraceSpanDetails({ span, duration, source, modelEvent, spawnedChild, spanHref, select, reliabilityMarkers }: {
  span: ObservationSpan;
  duration: string;
  source?: ObservationSpan;
  modelEvent?: TraceModelEvent;
  spawnedChild?: TraceSpawnedChild;
  spanHref?(id: string): string;
  select?(id: string): void;
  reliabilityMarkers?: readonly ReliabilityMarker[];
}) {
  const { t, localeTag } = useI18n();
  const event = traceEventDetail(span);
  const projectedRecovery = reliabilityMarkers?.length && span.spanId.startsWith('ras:');
  const usage = traceSpanUsage(span);
  const iteration = traceTaskIteration(span);
  const title = iteration === undefined ? traceEventTitle(span, event) ?? t('observation.trace-workspace.untitled-span')
    : t('observation.trace-timeline.task-iteration', { number: iteration });
  const startClock = formatClockMs(span.startTimeUnixNano);
  const endClock = formatClockMs(span.endTimeUnixNano);
  const displaySource = spanText(span.attributes['agent_insight.display_source']);
  const originalTrace = spanText(span.attributes['agent_insight.native.trace_id']);
  const originalSpan = spanText(span.attributes['agent_insight.native.span_id']);
  const displayedDuration = spawnedChild?.duration === undefined || span.attributes['agentteam.task.id']
    ? duration : formatDurationMs(spawnedChild.duration, localeTag);
  return <section aria-label={t('observation.trace-timeline.step-details')} className="min-h-0 min-w-0"
    style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
    <header style={{ padding: '0.75rem 1rem 0.625rem', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
      <div className="mb-1.5 flex items-center gap-2">
        <TraceSpanBadge span={span} size="sm" />
        <h3 className="flex-1 truncate text-base font-semibold text-foreground">{title}</h3>
      </div>
      <div style={{ display: 'flex', gap: 12, fontSize: '0.6875rem', color: 'var(--foreground-muted)', flexWrap: 'wrap', alignItems: 'center' }}>
        <span className="tabular-nums">{displayedDuration}</span>
        {usage.total !== undefined && <span className="tabular-nums">{usage.total.toLocaleString(localeTag)} tok</span>}
        {startClock && <span className="tabular-nums">{t('traceDetail.spanStarted')} {startClock}</span>}
        {endClock && <span className="tabular-nums">{t('traceDetail.spanEnded')} {endClock}</span>}
        {source && <span className="opacity-60">{t('traceDetail.spanSource')}{traceSpanName(source)}</span>}
        {event.status && !event.failure && <span className="inline-flex items-center gap-1 text-success font-semibold">
          <span className="size-1.5 rounded-full bg-success" />{event.status}
        </span>}
        {!projectedRecovery && <TraceSpanIdentifier
          label={displaySource ? t('traceAgent.sourceSpan') : event.callId ? 'Tool Call ID' : 'Span ID'}
          value={displaySource ?? event.callId ?? span.spanId} />}
        {originalTrace && originalSpan && /^[a-f0-9]{32}$/.test(originalTrace) && /^[a-f0-9]{16}$/.test(originalSpan) &&
          <Link prefetch={false} className="text-primary hover:underline" href={'/trace/' + originalTrace + '?spanId=' + originalSpan}>
            {t('traceAgent.originalSpan')} ↗
          </Link>}
      </div>
    </header>
    <div className="min-h-0 overscroll-contain" style={{ flex: 1, overflowY: 'scroll', padding: '0.875rem 1rem', display: 'flex', flexDirection: 'column', gap: '0.875rem' }}>
      <TraceRasDetails markers={reliabilityMarkers} />
      {modelEvent && traceSpanFailed(span) && <div className="overflow-hidden rounded-md border border-error-border bg-error-subtle">
        <div className="flex items-center gap-2 border-b border-error-border px-2.5 py-1.5">
          <span className="size-1.5 shrink-0 rounded-full bg-error" />
          <span className="text-xs font-bold text-error">{t('tracePage.statusFailed')}</span>
        </div>
        {spanText(span.attributes['exception.message'], span.attributes.error, span.attributes.errorMessage) &&
          <pre className="whitespace-pre-wrap break-words p-2.5 text-xs text-error">{evaluationPublicText(spanText(span.attributes['exception.message'], span.attributes.error, span.attributes.errorMessage) ?? '')}</pre>}
      </div>}
      {!projectedRecovery && (modelEvent ? <TraceLlmEventBody event={modelEvent} /> :
        <TraceEventBody span={span} title={title} event={event} spawnedChild={spawnedChild} spanHref={spanHref} select={select} />)}
    </div>
  </section>;
}

export function TraceEventBody({ span, title, event = traceEventDetail(span), spawnedChild, spanHref, select }: {
  span: ObservationSpan;
  title?: string;
  event?: ReturnType<typeof traceEventDetail>;
  spawnedChild?: TraceSpawnedChild;
  spanHref?(id: string): string;
  select?(id: string): void;
}) {
  const { t } = useI18n();
  if (event.kind === 'message') {
    return event.message ? <TracePayload title={t('traceEvent.message')} value={event.message} /> : null;
  }
  const dispatched = event.kind === 'task' && (spawnedChild || event.childSessionId);
  const inputLabel = t(dispatched ? 'traceEvent.dispatch' : 'traceEvent.input');
  const outputLabel = t('traceEvent.output');
  const eventTitle = title ?? traceEventTitle(span, event) ?? t('observation.trace-workspace.untitled-span');

  const hasOutput = typeof event.output === 'string' ? Boolean(event.output.trim()) : event.output != null;
  const claimCalls = span.attributes['agentteam.task.claim_calls'];
  return <>
    {span.attributes['agent_insight.skill.owner_unresolved'] === true &&
      <p className="text-xs text-foreground-muted">{t('traceAgent.pendingSkill')}</p>}
    {event.failure && <SpanErrorBlock failure={event.failure} reason={event.reason} exitCode={event.exitCode} hasOutput={hasOutput} />}
    {event.input != null && <TracePayload title={inputLabel} value={event.input} modalTitle={`${eventTitle} — ${inputLabel}`} />}
    {event.kind === 'task' && Array.isArray(claimCalls) && <TracePayload title={t('traceAgent.claimCalls')} value={claimCalls} />}
    {event.output != null && <TracePayload title={outputLabel} value={event.output} modalTitle={`${eventTitle} — ${outputLabel}`} />}
    {spawnedChild ? <SpawnedChildSummary child={spawnedChild} spanHref={spanHref} select={select} /> : dispatched ? (
      <div style={{ fontSize: '0.8125rem', color: 'var(--foreground-muted)', padding: '0.75rem', background: 'var(--background-secondary)', border: '1px solid var(--border)', borderRadius: 6 }}>
        {t('traceTree.taskSpawnNote')}
      </div>
    ) : !event.failure && event.input == null && event.output == null && (
      <div style={{ fontSize: '0.8125rem', color: 'var(--foreground-muted)', textAlign: 'center', paddingTop: '2rem' }}>
        {t(historyOnly(span) ? 'traceAgent.historyEmpty' : 'traceEvent.empty')}
      </div>
    )}
  </>;
}

function SpanErrorBlock({ failure, reason, exitCode, hasOutput }: {
  failure: NonNullable<ReturnType<typeof traceEventDetail>['failure']>;
  reason?: string;
  exitCode?: number;
  hasOutput: boolean;
}) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const body = reason?.trim();
  const label = t(failure === 'error' ? 'traceEvent.executionFailed' : failure === 'denied' ? 'traceEvent.denied' : 'traceEvent.interrupted');
  return <div className="rounded-md border border-error-border bg-error-subtle overflow-hidden">
    <div className="flex items-center gap-2 px-2.5 py-1.5 border-b border-error-border">
      <span className="size-1.5 rounded-full bg-error shrink-0" />
      <span className="text-xs font-bold text-error">{label}</span>
      {exitCode !== undefined && <span className="font-mono text-[0.625rem] text-error/75">{t('traceEvent.exitCode')}: {exitCode}</span>}
      <span className="flex-1" />
      {body && <button type="button" title={t('traceEvent.copyError')} onClick={async () => {
        try {
          await copyTraceText(body);
          setCopied(true);
          setCopyFailed(false);
          window.setTimeout(() => setCopied(false), 1500);
        } catch { setCopyFailed(true); }
      }} className="text-[0.625rem] text-error/70 hover:text-error bg-transparent border-none cursor-pointer p-0">
        {copied ? '✓ ' + t('traceTree.copied') : '⧉ ' + t('traceTree.copy')}
      </button>}
    </div>
    {body ? <pre className="m-0 px-2.5 py-2 font-mono text-[0.6875rem] leading-relaxed whitespace-pre-wrap break-words text-error max-h-72 overflow-auto">{body}</pre>
      : <div className="px-2.5 py-2 text-xs text-error/80">{t(hasOutput ? 'traceEvent.seeOutput' : 'traceEvent.noErrorDetail')}</div>}
    {copyFailed && <p role="alert" className="px-2.5 py-2 text-xs text-error">{t('common.copyFailed')} · WEB_TRACE_COPY_FAILED</p>}
  </div>;
}

function SpawnedChildSummary({ child, select, spanHref }: {
  child: TraceSpawnedChild;
  select?(id: string): void;
  spanHref?(id: string): string;
}) {
  const { t, localeTag } = useI18n();
  const id = child.span.spanId;
  return <div className="rounded-md border border-border p-2.5 flex flex-col gap-2">
    <div className="flex items-center gap-2">
      <TraceSpanBadge span={child.span} size="sm" />
      <span className="flex-1 text-sm font-semibold truncate">{traceSpanName(child.span)}</span>
      {spanHref && <Link href={spanHref(id)} className="px-2 py-0.5 text-xs font-semibold rounded-sm border border-primary text-primary bg-primary/10 hover:bg-primary/20 cursor-pointer shrink-0">
        {t('traceEvent.openChild')} ↗
      </Link>}
      {select && <button type="button" title={t('traceEvent.locateChild')} onClick={() => select(id)}
        className="px-2 py-0.5 text-xs font-semibold rounded-sm border border-border text-foreground-secondary hover:bg-background-secondary cursor-pointer shrink-0">
        {t('traceEvent.locate')}
      </button>}
    </div>
    <div className="flex flex-wrap gap-x-3.5 gap-y-1 text-xs text-foreground-muted">
      {child.status !== 'ok' && <span className="inline-flex items-center gap-1.5">
        {t('traceEvent.status')} <span className={cn('size-1.5 rounded-full', child.status === 'error' ? 'bg-error' : 'bg-warning')} />
        <b className="font-semibold text-foreground">{t(child.status === 'error' ? 'traceEvent.failedCalls' : 'traceEvent.slow')}</b>
      </span>}
      <span>{t('traceTree.spanDuration')} <b className="font-semibold text-foreground tabular-nums">{formatDurationMs(child.duration, localeTag)}</b></span>
      <span>Token <b className="font-semibold text-foreground tabular-nums">{child.tokens?.toLocaleString(localeTag) ?? t('traceTree.tokensNotProvided')}</b></span>
      <span>{t('traceEvent.modelCalls')} <b className="font-semibold text-foreground tabular-nums">{child.models}</b></span>
      <span>{t('web.labels.traceColumn.toolCallCount')} <b className="font-semibold text-foreground tabular-nums">{child.tools}</b></span>
      {child.skills > 0 && <span>Skill <b className="font-semibold text-foreground tabular-nums">{child.skills}</b></span>}
      {child.children > 0 && <span>{t('traceDetail.childAgents')} <b className="font-semibold text-foreground tabular-nums">{child.children}</b></span>}
    </div>
  </div>;
}

function TraceSpanIdentifier({ label, value }: { label: string; value: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  return <span className="inline-flex min-w-0 gap-1">
    <button type="button" title={t('traceTree.copy') + ' ' + label} onClick={async () => {
      try { await copyTraceText(value); setCopied(true); setFailed(false); }
      catch { setFailed(true); }
    }} className="shrink-0 cursor-pointer rounded-sm border border-border bg-background-secondary px-1.5 py-px font-mono text-[0.625rem] text-foreground-secondary hover:border-primary hover:text-primary">
      {label}: {value} {copied ? '✓' : '⧉'}
    </button>
    {failed && <span role="alert" className="text-xs text-error">{t('common.copyFailed')} · WEB_TRACE_COPY_FAILED</span>}
  </span>;
}
