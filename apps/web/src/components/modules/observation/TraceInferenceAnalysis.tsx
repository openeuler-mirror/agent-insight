'use client';

import { createContext, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import type { ObservationSpan } from '@/lib/api/modules/observation/observation';
import { inferenceAnalysisUrl, traceInferenceCalls, type TraceInferenceCall } from '@/lib/modules/observation/trace-inference';
import { TraceCopy, tracePayloadDialogClass } from './TracePayload';

export const TraceInferenceOrigin = createContext<string | undefined>(undefined);

type TraceInferenceSource = {
  scope: 'trace';
  spans: readonly ObservationSpan[];
  loadMore?: () => void;
  loading?: boolean;
  loadError?: string;
} | { scope: 'model'; calls: readonly TraceInferenceCall[] };

const callStateLabels: Readonly<Record<string, string>> = {
  started: 'traceInference.started', completed: 'traceInference.completed', timeout: 'traceInference.timeout',
  stream_error: 'traceInference.streamError', transport_error: 'traceInference.transportError', cancelled: 'traceInference.cancelled',
};

export function TraceInferenceButton({ source, className }: { source: TraceInferenceSource; className?: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  if (source.scope === 'model' && !source.calls.length) return null;
  return <>
    <Button type="button" variant="outline" size="sm" className={className} onClick={() => setOpen(true)}>
      {t('traceInference.open')}
    </Button>
    {open && <TraceInferenceDialog source={source} onClose={() => setOpen(false)} />}
  </>;
}

function TraceInferenceDialog({ source, onClose }: { source: TraceInferenceSource; onClose: () => void }) {
  const { t, localeTag } = useI18n();
  const origin = useContext(TraceInferenceOrigin);
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const traceSpans = source.scope === 'trace' ? source.spans : undefined;
  const traceCalls = useMemo(() => traceSpans ? traceInferenceCalls(traceSpans) : [], [traceSpans]);
  const calls = source.scope === 'model' ? source.calls : traceCalls;
  useEffect(() => { dialog.current?.showModal(); }, []);

  return <dialog ref={dialog} aria-labelledby={titleId} onClose={onClose} className={tracePayloadDialogClass}>
    <header className="mb-3 flex items-center justify-between gap-3">
      <h3 id={titleId} className="font-semibold">{t('traceInference.open')}</h3>
      <Button type="button" variant="outline" size="sm" onClick={() => dialog.current?.close()}>{t('common.close')}</Button>
    </header>
    {!origin && calls.length > 0 && <p className="mb-3 text-xs text-foreground-muted">{t('traceInference.originUnavailable')}</p>}
    {calls.length > 0 ? <ul className="space-y-2">
      {calls.map(call => {
        const stateLabel = call.state && Object.hasOwn(callStateLabels, call.state) ? callStateLabels[call.state] : undefined;
        return <li key={call.id} className="space-y-2 rounded-md border border-border p-3">
          {(call.unassigned || call.model || call.startedAt || stateLabel || call.statusCode) &&
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-foreground-muted">
              {call.unassigned && <span className="font-semibold">{t('traceInference.unassigned')}</span>}
              {call.model && <span className="break-all">{call.model}</span>}
              {call.startedAt && <time dateTime={call.startedAt}>{new Date(call.startedAt).toLocaleString(localeTag)}</time>}
              {stateLabel && <span>{t(stateLabel)}</span>}
              {call.statusCode !== undefined && <span className={call.statusCode >= 400 ? 'text-error' : undefined}>HTTP {call.statusCode}</span>}
            </div>}
          {call.callId && <InferenceId label={t('traceInference.gatewayId')} id={call.callId} origin={origin} />}
          <InferenceId label={t('traceInference.serviceId')} id={call.upstreamRequestId} origin={origin} />
        </li>;
      })}
    </ul> : <p className="rounded-md border border-border p-3 text-sm text-foreground-muted">
      {t(source.scope === 'trace' && source.loadMore ? 'traceInference.emptyPage' : 'traceInference.empty')}
    </p>}
    {source.scope === 'trace' && (source.loadMore || source.loading || source.loadError) && <footer className="mt-3 space-y-2">
      {source.loadError && <p role="alert" className="break-words text-xs text-error">{source.loadError}</p>}
      {source.loadMore && <Button type="button" size="sm" variant="outline" disabled={source.loading} onClick={source.loadMore}>
        {t(source.loading ? 'traceTree.loadingSpans' : source.loadError ? 'traceTree.retrySpans' : 'traceInference.loadMore')}
      </Button>}
    </footer>}
  </dialog>;
}

function InferenceId({ label, id, origin }: { label: string; id?: string; origin?: string }) {
  const { t } = useI18n();
  const href = id ? inferenceAnalysisUrl(origin, id) : undefined;
  return <div className="flex flex-wrap items-center gap-2 text-xs">
    <span className="font-medium text-foreground-secondary">{label}</span>
    {id ? <>
      <code className="min-w-0 break-all text-foreground">{id}</code>
      <TraceCopy value={id} label={t('traceInference.copyId', { label })} />
      {href && <Button asChild variant="ghost" size="sm" className="h-6 gap-1 px-1.5 text-xs text-primary">
        <a href={href} target="_blank" rel="noopener noreferrer" aria-label={t('traceInference.openId', { label })}>
          <ExternalLink className="size-3" aria-hidden />{t('traceInference.openLink')}
        </a>
      </Button>}
    </> : <span className="text-foreground-muted">{t('traceInference.notReported')}</span>}
  </div>;
}
