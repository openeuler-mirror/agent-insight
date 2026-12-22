'use client';

import Link from 'next/link';
import { DiagnosisPanel } from '@/components/modules/diagnosis/DiagnosisPanel';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { createExecutionEvidence } from '@/lib/api/modules/observation/execution-evidence';
import { createTraceOperations } from '@/lib/api/modules/observation/trace-operations';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import { TraceRasDetails } from './TraceRasDetails';

const api = createExecutionEvidence();
const traceApi = createTraceOperations();
const tabs = (translate: Translate) => ({ session: translate('observation.execution-evidence.execution-session'), reliability: translate('observation.execution-evidence.reliability-events'), debug: translate('observation.execution-evidence.execution-diagnosis') });
type EvidenceTab = keyof ReturnType<typeof tabs>;

function useEvidence<T>(read: (signal: AbortSignal) => Promise<T>) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<unknown>();
  useEffect(() => {
    const controller = new AbortController();
    setError(undefined); setData(undefined);
    read(controller.signal).then(
      data => { if (!controller.signal.aborted) setData(data); },
      failure => { if (!controller.signal.aborted) setError(failure); },
    );
    return () => controller.abort();
  }, [read]);
  return { data, error };
}

function Feedback({ error, loading }: { error: unknown; loading: boolean }) {
  const { t: translate } = useI18n();
  if (error !== undefined) return <p role="alert" className="break-words text-sm text-error">{errorMessage(error)}</p>;
  return loading ? <p role="status" className="text-sm text-foreground-muted">{translate('observation.execution-evidence.loading-execution-evidence')}</p> : null;
}

function Payloads({ title, rows }: { title: string; rows: Record<string, unknown>[] }) {
  const { t: translate } = useI18n();
  if (!rows.length) return <p className="text-sm text-foreground-muted">{title}{translate('observation.execution-evidence.no-records-yet')}</p>;
  return <div className="space-y-2"><h3 className="font-medium">{title}（{rows.length}）</h3>
    {rows.map((item, index) => <details className="rounded-md border border-border p-2" key={index}>
      <summary className="cursor-pointer text-sm">{String(item.name ?? item.role ?? item.kind ?? index + 1)}</summary>
      <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify(item, null, 2)}</pre>
    </details>)}
  </div>;
}

function Session({ projectId, executionId }: { projectId: string; executionId: string }) {
  const { t: translate } = useI18n();
  const read = useCallback((signal: AbortSignal) => api.session(projectId, executionId, signal), [projectId, executionId]);
  const { data, error } = useEvidence(read);
  return <div className="space-y-3">
    <Feedback error={error} loading={!data} />
    {data && <>
      <Payloads title={translate('observation.execution-evidence.interactions')} rows={data.interactions} />
      <Payloads title={translate('observation.execution-evidence.execution-nodes')} rows={data.traceNodes} />
      {data.thread && <>
        <div className="flex flex-wrap gap-3 text-sm">
          {data.thread.previousExecutionId && <Link className="text-primary hover:underline"
            href={`/diagnosis?${new URLSearchParams({ executionId: data.thread.previousExecutionId })}`}>{translate('observation.execution-evidence.previous-execution')}</Link>}
          {data.thread.nextExecutionId && <Link className="text-primary hover:underline"
            href={`/diagnosis?${new URLSearchParams({ executionId: data.thread.nextExecutionId })}`}>{translate('observation.execution-evidence.next-execution')}</Link>}
        </div>
        <Payloads title={translate('observation.execution-evidence.thread-event')} rows={data.thread.events} />
      </>}
    </>}
  </div>;
}

function Reliability({ projectId, executionId }: { projectId: string; executionId: string }) {
  const { t: translate, localeTag } = useI18n();
  const read = useCallback((signal: AbortSignal) => api.reliability(projectId, executionId, signal), [projectId, executionId]);
  const { data, error } = useEvidence(read);
  return <div className="space-y-3 text-sm">
    <Feedback error={error} loading={!data} />
    {data && <>
      <p>{translate('observation.execution-evidence.anomaly-events')}{" "}{data.anomalyCount}{" "}{translate('observation.execution-evidence.records')}{" "}{data.anomalyStatus} · {data.summary.finalOutcome}
        {data.summary.mitigationTriggered && translate('observation.execution-evidence.mitigation-triggered')}
        {data.summary.recovered && translate('observation.execution-evidence.recovered')}</p>
      {data.markers?.length ? <TraceRasDetails markers={data.markers} heading={translate('observation.execution-evidence.reliability-events')} />
        : <ul className="space-y-2">{data.faults.map((fault, index) => <li className="rounded-md border border-border p-2" key={index}>
        <p className="font-medium">{fault.faultType} · {fault.severity}</p>
        <p>{fault.summary ?? translate('observation.execution-evidence.no-anomaly-summary')}</p>
        <ol className="text-foreground-muted">{fault.timeline.map(event => <li key={event.eventId + event.phase}>
          {new Date(event.occurredAt).toLocaleString(localeTag)} · {event.phase}
          {event.actions?.length ? ` · ${event.actions.join('、')}` : ''}
        </li>)}</ol>
      </li>)}</ul>}
    </>}
  </div>;
}

export function ExecutionEvidence({ projectId, executionId, traceId, hideTraceDiagnosis }: {
  projectId: string; executionId?: string; traceId?: string; hideTraceDiagnosis?: boolean;
}) {
  const { t: translate } = useI18n();
  const [tab, setTab] = useState<EvidenceTab>();
  const [lookup, setLookup] = useState<string>();
  const [error, setError] = useState<unknown>();
  useEffect(() => {
    if (!tab || executionId || !traceId || lookup) return;
    const active = new AbortController();
    setError(undefined);
    traceApi.findExecution(projectId, traceId, active.signal).then(
      id => { if (!active.signal.aborted) setLookup(id); },
      failure => { if (!active.signal.aborted) setError(failure); },
    );
    return () => active.abort();
  }, [tab, projectId, traceId, executionId, lookup]);
  const id = executionId ?? lookup;
  return <section className="space-y-3 rounded-md border border-border p-3">
    <div className="flex flex-wrap gap-2">
      {Object.entries(tabs(translate)).filter(([key]) => !hideTraceDiagnosis || key !== 'debug').map(([key, text]) => <Button key={key} size="sm" aria-pressed={key === tab}
        variant={key === tab ? 'default' : 'outline'} onClick={() => setTab(key === tab ? undefined : key as EvidenceTab)}>{text}</Button>)}
    </div>
    {tab && !id && <Feedback error={error} loading />}
    {id && tab === 'session' && <Session projectId={projectId} executionId={id} />}
    {id && tab === 'reliability' && <Reliability projectId={projectId} executionId={id} />}
    {id && tab === 'debug' && !hideTraceDiagnosis && <DiagnosisPanel key={id} projectId={projectId} executionId={id} traceId={traceId} />}
  </section>;
}
