'use client';

import { safeUUID } from '@/lib/safe-uuid';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { createDiagnosisClient } from '@/lib/api/diagnosis';
import { createObservationClient, type TraceSummary } from '@/lib/api/observation';
import { ApiRequestError, errorMessage } from '@/lib/errors/api-request';
import { useI18n } from '@/i18n/provider';
import { diagnosisFormHref, diagnosisReportHref } from '@/lib/diagnosis-navigation';

const traces = createObservationClient();
const diagnosis = createDiagnosisClient();

export function DiagnosisForm({ projectId, initialTraceId, backHref }: {
  projectId: string; initialTraceId?: string; backHref: string;
}) {
  const { t: translate } = useI18n();
  const router = useRouter();
  const [traceId, setTraceId] = useState(initialTraceId ?? '');
  const [items, setItems] = useState<TraceSummary[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>();
  const listRequest = useRef<AbortController | undefined>(undefined);
  const submission = useRef<AbortController | undefined>(undefined);
  const replay = useRef<{ traceId: string; revision: string; key: string } | undefined>(undefined);

  useEffect(() => {
    const active = new AbortController();
    async function selectInitialTrace() {
      try {
        const page = await traces.list(projectId, active.signal);
        if (active.signal.aborted) return;
        setItems(page.items);
        setCursor(page.nextCursor);
        if (initialTraceId && !page.items.some(item => item.traceId === initialTraceId)) {
          const resolved = await traces.detail(projectId, initialTraceId, active.signal);
          if (!active.signal.aborted) setItems(previous => [{
            traceId: resolved.traceId, revision: resolved.revision, name: resolved.spans[0]?.name || resolved.traceId,
            spanCount: resolved.spans.length, startedAt: '',
          }, ...previous]);
        }
      } catch (failure) {
        if (!active.signal.aborted) setError(failure);
      } finally {
        if (!active.signal.aborted) setLoading(false);
      }
    }
    void selectInitialTrace();
    return () => {
      active.abort();
      listRequest.current?.abort();
      submission.current?.abort();
    };
  }, [projectId, initialTraceId]);

  async function loadMore() {
    if (!cursor || listRequest.current) return;
    const active = new AbortController();
    listRequest.current = active;
    setLoading(true);
    setError(undefined);
    try {
      const page = await traces.list(projectId, active.signal, cursor);
      if (active.signal.aborted) return;
      setItems(previous => [...previous, ...page.items]);
      setCursor(page.nextCursor);
    } catch (failure) {
      if (!active.signal.aborted) setError(failure);
    } finally {
      listRequest.current = undefined;
      if (!active.signal.aborted) setLoading(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const selected = items.find(item => item.traceId === traceId);
    if (!selected || submission.current) return;
    const { revision } = selected;
    if (replay.current?.traceId !== traceId || replay.current.revision !== revision) {
      replay.current = { traceId, revision, key: safeUUID() };
    }
    const active = new AbortController();
    submission.current = active;
    setError(undefined);
    setSaving(true);
    try {
      const run = await diagnosis.startForTrace(projectId, traceId, revision, replay.current.key, active.signal);
      if (!active.signal.aborted) router.push(diagnosisReportHref(run.id, backHref));
    } catch (failure) {
      if (!active.signal.aborted) setError(failure);
    } finally {
      submission.current = undefined;
      if (!active.signal.aborted) setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} className="max-w-2xl space-y-4 rounded-lg border border-border bg-background-secondary p-5">
      <fieldset disabled={saving} className="space-y-3">
        <label className="block space-y-2 text-sm font-medium">
          <span>{translate('diagnosis.diagnosis-form.select-a-trace-to-diagnose')}</span>
          <select required value={traceId} onChange={event => { setTraceId(event.target.value); setError(undefined); }}
            className="block min-h-9 w-full rounded-md border border-input bg-background px-3 text-sm">
            <option value="">{loading && !items.length ? translate('diagnosis.diagnosis-form.reading-trace') : translate('diagnosis.diagnosis-form.please-choose-trace')}</option>
            {items.map(item => <option key={item.traceId} value={item.traceId}>{item.name} · {item.traceId}</option>)}
          </select>
        </label>
        {cursor && <Button type="button" size="sm" variant="outline" disabled={loading} onClick={() => void loadMore()}>{translate('diagnosis.diagnosis-form.load-more')}</Button>}
      </fieldset>
      {!loading && !items.length && !error && <p className="text-sm text-foreground-muted">{translate('diagnosis.diagnosis-form.no-traces-available')}<Link href="/trace" className="text-primary hover:underline">{translate('diagnosis.diagnosis-form.open-trace-page')}</Link></p>}
      {error !== undefined && <div role="alert" className="space-y-1 break-words text-sm text-error">
        {error instanceof ApiRequestError && error.details.code === 'ROUTE_NOT_FOUND' && <p>{translate('diagnosis.diagnosis-form.the-diagnosis-api-is-unavailable')}</p>}
        <p>{errorMessage(error)}</p>
        {error instanceof ApiRequestError && error.status === 401 && <Link href={'/login?' + new URLSearchParams({ returnTo: diagnosisFormHref(traceId || undefined, backHref) })} className="text-primary hover:underline">{translate('diagnosis.diagnosis-form.connect-to-project')}</Link>}
      </div>}
      <Button type="submit" disabled={saving || loading || !items.some(item => item.traceId === traceId)}>{saving ? translate('diagnosis.diagnosis-form.submitting-diagnosis') : translate('diagnosis.diagnosis-form.start-diagnosis')}</Button>
    </form>
  );
}
