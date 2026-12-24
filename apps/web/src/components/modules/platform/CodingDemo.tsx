'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '@/i18n/provider';
import { PageContainer } from '@/components/shared/layout/PageContainer';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { Button } from '@/components/shared/ui/button';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { createCodingDemoApi, codingDemoDownload, type DemoView, type DemoAction, type DemoStep } from '@/lib/api/coding-demo';

const api = createCodingDemoApi();
const steps: readonly DemoStep[] = ['access', 'model', 'baseline', 'round1', 'diagnose', 'optimize', 'round2', 'compare'];
const panel = 'space-y-3 rounded-lg border border-border bg-card p-4';

export function CodingDemo() {
  const { t } = useI18n();
  const text = (key: string, values?: Record<string, string | number>) => t('platform.codingDemo.' + key, values);
  const [view, setView] = useState<DemoView>();
  const [device, setDevice] = useState('');
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<DemoStep>();
  const [deleteTraces, setDeleteTraces] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState(false);
  const operation = useRef(0);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (confirming) dialog.current?.showModal();
    else dialog.current?.close();
  }, [confirming]);
  const session = view?.session;
  const refresh = useCallback(async (id?: string, signal?: AbortSignal) => {
    const boundary = operation.current;
    try {
      const value = id ? await api.refresh(id, signal) : await api.read(signal);
      if (!signal?.aborted && operation.current === boundary) { setView(value); setError(undefined); }
    } catch (failure) {
      if (!signal?.aborted && operation.current === boundary) setError(failure);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void refresh(undefined, controller.signal);
    return () => controller.abort();
  }, [refresh]);

  const current = session?.currentStep;
  const status = current && session.state.steps[current]?.status;
  const watching = status === 'running' || session?.runs.some(run => run.traceId && !run.executionId);
  useEffect(() => {
    if (!session?.id || !watching || busy || confirming || session.status === 'resetting') return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await refresh(session.id, controller.signal);
      if (!controller.signal.aborted) timer = setTimeout(poll, 1600);
    };
    timer = setTimeout(poll, 1600);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [session?.id, session?.status, watching, busy, confirming, refresh]);

  async function submit(action?: DemoAction) {
    if (busy) return;
    operation.current++;
    setBusy(true);
    setNotice(false);
    setError(undefined);
    try {
      const result = action && session ? await api.apply(session.id, action) : await api.create(device || view?.readiness.selectedClientId || '');
      setView(result);
      setSelected(undefined);
      if (action?.type === 'reset') {
        setNotice(true);
        setDeleteTraces(false);
      }
    } catch (failure) { setError(failure); }
    finally { setBusy(false); }
  }

  const step = selected || current || 'access';
  const viewedStatus = session?.state.steps[step]?.status ?? 'idle';
  const runs = session?.runs.filter(run => run.step === step) ?? [];
  const run = runs[runs.length - 1];
  const demoClients = view?.readiness.clients.filter(client => client.supportsDemo && client.status === 'online') ?? [];
  const selectedDevice = device || view?.readiness.selectedClientId || '';
  const canRun = step !== 'optimize' && step !== 'compare' && status !== 'running' &&
    steps.indexOf(step) <= steps.indexOf(current ?? 'access') && (step === current || viewedStatus !== 'idle');

  return <>
    <WorkspaceTopBar title={text('title')} />
    <PageContainer variant="wide" className="gap-4 bg-background">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold">{text('title')}</h1>
        <p className="max-w-3xl text-foreground-secondary">{text('description')}</p>
      </header>
      {error != null && <section role="alert" className={panel}>
        <p className="text-error">{errorMessage(error)}</p>
        {error instanceof ApiRequestError && error.status === 401
          ? <Link href="/login?returnTo=%2Fdemo%2Fcoding" className="underline">{text('signIn')}</Link>
          : <Button variant="outline" onClick={() => void refresh(session?.id)}>{text('retry')}</Button>}
      </section>}
      {!view && !error && <p role="status">{text('loading')}</p>}
      {notice && <p role="status">{text('resetDone')}</p>}
      {view && <section className={panel}>
        <h2 className="font-semibold">{text('environment')}</h2>
        <p>{view.readiness.access.ready ? text('traceCount', { count: view.readiness.access.traceCount }) : text('noTrace')}</p>
        <p>{text(view.readiness.model.ready ? 'modelReady' : 'noModel')}</p>
        {!session && <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1">
            {text('device')}
            <select className="rounded-md border border-border bg-background p-2" value={selectedDevice}
              onChange={event => setDevice(event.target.value)}>
              <option value="">{text('chooseDevice')}</option>
              {demoClients.map(client =>
                <option key={client.clientId} value={client.clientId}>{client.hostname || client.clientId}</option>)}
            </select>
          </label>
          <Button disabled={busy || !selectedDevice} onClick={() => void submit()}>{text('create')}</Button>
          {demoClients.length === 0 && <p role="status">{text('noDevice')}</p>}
        </div>}
      </section>}
      <section className={panel}>
        <h2 className="font-semibold">{text('project')}</h2>
        <p>{text('symptoms')}</p>
        <div className="flex flex-wrap gap-3">
          {(['example', 'skill', 'optimized-skill', 'fixed-example'] as const).map(file =>
            <a className="text-primary underline" key={file} href={codingDemoDownload(file)}>{text('download.' + file)}</a>)}
        </div>
      </section>
      {session && <section className={panel}>
        <nav aria-label={text('steps')} className="flex flex-wrap gap-2">
          {steps.map(item => <Button key={item} type="button" variant={item === step ? 'default' : 'outline'}
            disabled={steps.indexOf(item) > steps.indexOf(current ?? 'access')} onClick={() => setSelected(item)}>{text('step.' + item)}</Button>)}
        </nav>
        <h2 className="text-lg font-semibold">{text('step.' + step)}</h2>
        <p role="status">{text('status.' + viewedStatus)}</p>
        {run?.acceptance && <div className="space-y-2">
          <p>{text('acceptance', { passed: run.acceptance.passedCount, failed: run.acceptance.failedCount })}</p>
          {run.acceptance.symptomIds.length > 0 && <ul className="list-disc pl-5">
            {run.acceptance.symptomIds.map(symptom => <li key={symptom}>{text('symptom.' + symptom)}</li>)}
          </ul>}
        </div>}
        {run?.executionId && <Link className="text-primary underline" href={'/trace/' + encodeURIComponent(run.traceId || run.executionId)}>{text('trace')}</Link>}
        {step === 'diagnose' && session.state.diagnosisRunId && <Link className="text-primary underline"
          href={'/diagnosis-runs/' + encodeURIComponent(session.state.diagnosisRunId)}>{text('diagnosis')}</Link>}
        {step === 'optimize' && <p>{text('optimizeHint')}</p>}
        {step === 'compare' && view.comparison && <div className="overflow-auto">
          <table className="w-full text-left text-sm">
            <thead><tr><th>{text('round')}</th><th>{text('failedCount')}</th><th>{text('tokens')}</th><th>{text('latency')}</th></tr></thead>
            <tbody>{view.comparison.columns.map(column => <tr key={column.key} className="border-t border-border">
              <th className="py-2 font-medium">{text('column.' + column.key)}</th>
              <td>{column.acceptance.failedCount ?? '—'}</td><td>{column.usage.tokens ?? '—'}</td><td>{column.usage.latencyMs ?? '—'}</td>
            </tr>)}</tbody>
          </table>
        </div>}
        {step === 'compare' && view.skills && <details>
          <summary>{text('skillComparison')}</summary>
          <div className="grid gap-3 lg:grid-cols-2">
            {view.skills.versions.map(version => <div key={version.version}>
              <h3 className="font-semibold">{text('skillVersion', { version: version.version })}</h3>
              <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded-md border border-border p-3">{version.content}</pre>
            </div>)}
          </div>
        </details>}
        {session.status === 'active' && <div className="flex flex-wrap gap-2">
          {canRun && <Button disabled={busy} onClick={() => void submit({ type: 'run', step })}>
            {text(viewedStatus === 'idle' ? 'run' : 'retry')}</Button>}
          {(viewedStatus === 'awaiting_confirmation' && step === current) && <Button disabled={busy}
            onClick={() => void submit({ type: 'confirm', step })}>{text(step === 'optimize' ? 'publish' : 'continue')}</Button>}
          {step === 'optimize' && viewedStatus === 'awaiting_confirmation' && <Button disabled={busy} variant="outline"
            onClick={() => void submit({ type: 'skip', step })}>{text('skip')}</Button>}
        </div>}
      </section>}
      {session && <section className={panel}>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={deleteTraces || session.status === 'resetting'}
            disabled={session.status === 'resetting' || busy} onChange={event => setDeleteTraces(event.target.checked)} />
          {text('deleteTraces')}
        </label>
        <Button disabled={busy} variant="outline" onClick={() => deleteTraces || session.status === 'resetting' ? setConfirming(true)
          : void submit({ type: 'reset', deleteTraces: false, confirm: false })}>{text('reset')}</Button>
      </section>}
    </PageContainer>
    <dialog ref={dialog} aria-labelledby="coding-demo-delete-title" onClose={() => setConfirming(false)}
      className="m-auto w-[min(90vw,28rem)] rounded-lg border border-border bg-card p-5 text-foreground shadow-lg backdrop:bg-black/40">
      <div className="space-y-3">
        <h2 id="coding-demo-delete-title" className="text-lg font-semibold">{text('deleteTitle')}</h2>
        <p className="text-foreground-secondary">{text('deleteHint')}</p>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => setConfirming(false)}>{text('cancel')}</Button>
          <Button onClick={() => { setConfirming(false); void submit({ type: 'reset', deleteTraces: true, confirm: true }); }}>{text('delete')}</Button>
        </div>
      </div>
    </dialog>
  </>;
}
