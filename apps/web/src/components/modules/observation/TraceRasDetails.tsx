'use client';

import { AlertTriangle, Check, Clock, X } from 'lucide-react';
import { cn } from '@/lib/shared/utils';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import type { ReliabilityMarker } from '@/lib/api/modules/observation/execution-evidence';

const kinds = ['repeat_tool_call', 'tool_call_loop', 'llm_thinking_loop', 'llm_thinking_dead_loop', 'analysis_paralysis'];
const severities = ['low', 'medium', 'high', 'critical'];
const actions = ['abort_stream', 'emit_notice', 'push_steering'];
const label = (t: Translate, scope: string, value: string, known: readonly string[]) =>
  known.includes(value) ? t('traceRas.' + scope + '.' + value) : value;

export function traceRasName(t: Translate, marker: ReliabilityMarker) {
  return label(t, 'kind', marker.kind, kinds);
}

function severityClass(severity: string) {
  if (severity === 'critical' || severity === 'high') return 'border-error-border bg-error-subtle text-error';
  if (severity === 'medium') return 'border-warning-border bg-warning-subtle text-warning';
  return 'border-border bg-background-secondary text-foreground-secondary';
}

export function TraceRasBadge({ markers, compact = false }: { markers: readonly ReliabilityMarker[]; compact?: boolean }) {
  const { t } = useI18n();
  const first = markers[0];
  if (!first) return null;
  const title = markers.map(marker =>
    traceRasName(t, marker) + ' (' + label(t, 'severity', marker.severity, severities) + ')').join('\n');
  return <span title={title} aria-label={title}
    className={cn('inline-flex max-w-44 shrink-0 items-center gap-1 rounded-sm border px-1.5 py-0.5 text-[10px] font-semibold leading-none', severityClass(first.severity))}>
    <AlertTriangle className="size-3 shrink-0" aria-hidden />
    <span className="truncate">{compact ? t('traceRas.badge') : traceRasName(t, first)}</span>
    {markers.length > 1 && <span className="tabular-nums">+{markers.length - 1}</span>}
  </span>;
}

function RecoveryResult({ result, actionMessage }: { result: ReliabilityMarker['results'][number]; actionMessage?: string }) {
  const { t } = useI18n();
  const terminating = result.phase === 'terminating';
  const failed = result.phase === 'failed' || !result.ok;
  const resultLabel = terminating ? 'traceTree.rasTerminating'
    : result.phase === 'failed' || (failed && result.action === 'abort_stream') ? 'traceTree.rasExitFailed'
      : failed ? 'traceTree.rasActionFailed' : 'traceTree.rasActionSucceeded';
  const Icon = terminating ? Clock : failed ? X : Check;
  return <div className="flex flex-wrap items-center gap-1.5 pl-1 text-xs text-foreground-secondary">
    <Icon className={cn('size-3.5', terminating ? 'text-foreground-muted' : failed ? 'text-error' : 'text-success')} aria-hidden />
    <span title={result.action}>{label(t, 'action', result.action, actions)}</span><span>{t(resultLabel)}</span>
    {result.channel && <span className="text-foreground-muted">· {result.channel}</span>}
    {result.message && result.message !== actionMessage &&
      <span className="basis-full whitespace-pre-wrap break-words pl-5">{result.message}</span>}
    {result.error && <span className="basis-full break-words pl-5 text-error">{result.error}</span>}
  </div>;
}

function RecoveryActions({ marker }: { marker: ReliabilityMarker }) {
  const { t } = useI18n();
  const remaining = [...marker.results];
  const steps = marker.actions.map(action => {
    const index = remaining.findIndex(result => result.action === action.type);
    const result = index < 0 ? undefined : remaining.splice(index, 1)[0];
    return { action, result };
  });
  if (!steps.length && !remaining.length) return null;
  return <div className="mt-2 space-y-1.5">
    <div className="text-[10px] font-semibold uppercase tracking-wider text-foreground-muted">{t('traceTree.rasRequestedActions')}</div>
    {steps.map(({ action, result }, index) => <div className="space-y-1.5" key={index}>
      <div className="rounded-md border border-border bg-background-secondary p-2">
        <span title={action.type} className="text-[11px] font-semibold text-foreground">{label(t, 'action', action.type, actions)}</span>
        {action.message && <pre className="mt-1.5 max-h-48 overflow-auto whitespace-pre-wrap break-words font-sans text-xs leading-relaxed text-foreground-secondary">{action.message}</pre>}
      </div>
      {result && <RecoveryResult result={result} actionMessage={action.message} />}
    </div>)}
    {remaining.map((result, index) => <RecoveryResult key={index} result={result} />)}
  </div>;
}

export function TraceRasDetails({ markers, heading }: { markers?: readonly ReliabilityMarker[]; heading?: string }) {
  const { t, localeTag } = useI18n();
  if (!markers?.length) return null;
  const title = heading ?? t('traceTree.rasEvents');
  return <section className="rounded-md border border-error-border bg-error-subtle p-3" aria-label={title}>
    <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-error">
      <AlertTriangle className="size-4" aria-hidden />{title}
      <span className="rounded-full bg-background px-1.5 py-0.5 text-[10px] tabular-nums text-foreground-secondary">{markers.length}</span>
    </h3>
    <div className="space-y-2.5">
      {markers.map(marker => <article key={marker.id} className="rounded-md border border-error-border bg-card p-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <TraceRasBadge markers={[marker]} />
          <time dateTime={marker.occurredAt} className="text-[11px] text-foreground-muted">{new Date(marker.occurredAt).toLocaleString(localeTag)}</time>
        </div>
        {marker.summary && <p className="mt-2 break-words text-xs leading-relaxed text-foreground-secondary">{marker.summary}</p>}
        <RecoveryActions marker={marker} />
      </article>)}
    </div>
  </section>;
}
