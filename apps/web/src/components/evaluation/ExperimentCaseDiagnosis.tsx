'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { createCaseDiagnosisApi, type CaseDiagnosisPreview } from '@/lib/api/case-diagnosis';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createCaseDiagnosisApi();
const statuses = (t: Translate) => ({ queued: t('evaluation.experimentCaseDiagnosis.queued'), running: t('evaluation.experimentCaseDiagnosis.running'), completed: t('evaluation.experimentCaseDiagnosis.completed'), failed: t('evaluation.experimentCaseDiagnosis.failed'), cancelled: t('evaluation.experimentCaseDiagnosis.canceled') });

export function ExperimentCaseDiagnosis({ projectId, id, caseId, open }: {
  projectId: string;
  id: string;
  caseId: string;
  open: boolean;
}) {
  const { t, localeTag } = useI18n();
  const router = useRouter();
  const [history, setHistory] = useState<Awaited<ReturnType<typeof api.list>>>();
  const [selected, setSelected] = useState<string[]>([]);
  const [preview, setPreview] = useState<(CaseDiagnosisPreview & { key: string })>();
  const [readError, setReadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const eligible = history?.candidates ?? [];
  useEffect(() => () => pending.current?.abort(), []);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setReadError('');
    api.list(projectId, id, caseId, controller.signal).then(data => {
      if (!controller.signal.aborted) {
        setHistory(data);
        setSelected(previous => previous.filter(id => data.candidates.some(candidate => candidate.id === id)));
      }
    }).catch(failure => {
      if (!controller.signal.aborted) setReadError(errorMessage(failure));
    });
    return () => controller.abort();
  }, [projectId, id, caseId, open, refresh]);

  async function perform(action: 'preview' | 'start') {
    if (pending.current || selected.length < 1 || selected.length > 30) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setActionError('');
    try {
      if (action === 'preview') {
        const data = await api.preview(projectId, id, caseId, selected, controller.signal);
        if (!controller.signal.aborted) setPreview({ ...data, key: crypto.randomUUID() });
      } else if (preview) {
        const { id: runId } = await api.start(projectId, id, caseId, selected, preview.inputHash, preview.key, controller.signal);
        if (!controller.signal.aborted) {
          setPreview(undefined);
          setRefresh(value => value + 1);
          router.push('/diagnosis-runs/' + encodeURIComponent(runId));
        }
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        if (failure instanceof ApiRequestError && failure.status === 409) setPreview(undefined);
        setActionError(errorMessage(failure));
      }
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  if (!open) return null;
  return <section id="experiment-case-diagnosis" aria-labelledby="experiment-case-diagnosis-title"
    className="mb-3.5 min-w-0 overflow-hidden rounded-[10px] border border-card-border bg-card text-xs">
    <div className="flex flex-wrap items-center gap-2.5 border-b border-border px-4 py-[11px]">
      <h2 id="experiment-case-diagnosis-title" className="flex-1 text-[12.5px] font-semibold">{t('evaluation.experimentCaseDiagnosis.caseDiagnosis')}</h2>
      <Button variant="outline" type="button" size="sm" onClick={() => setRefresh(value => value + 1)} disabled={busy}
        className="h-7 text-[11px]">{t('evaluation.experimentCaseDiagnosis.refresh')}</Button>
    </div>
    <div className="space-y-2.5 px-4 py-3">
      {(readError || actionError) && <p className="break-words text-error" role="alert">{readError || actionError}</p>}
      {!history && !readError && <p role="status">{t('evaluation.experimentCaseDiagnosis.loadingDiagnosisHistory')}</p>}
      {history && <div className="space-y-1.5">
        <h3 className="font-semibold">{t('evaluation.experimentCaseDiagnosis.recentDiagnoses')}</h3>
        {history.runs.length === 0 && <p className="text-foreground-muted">{t('evaluation.experimentCaseDiagnosis.noDiagnosesYet')}</p>}
        <ul className="space-y-1">{history.runs.map(run => <li key={run.id}>
          <Link href={'/diagnosis-runs/' + encodeURIComponent(run.id)} className="text-primary hover:underline">
            {statuses(t)[run.state]} · {new Date(run.createdAt).toLocaleString(localeTag)}
          </Link>
        </li>)}</ul>
      </div>}
      {history && (eligible.length === 0
        ? <p className="text-foreground-muted">{t('evaluation.experimentCaseDiagnosis.noScoredResults')}</p>
        : <fieldset disabled={busy} className="space-y-2 rounded-lg border border-border bg-background-secondary px-3 py-2">
        <legend className="px-1 font-semibold">{t('evaluation.experimentCaseDiagnosis.selectTheScoresToDiagnose')}</legend>
        {eligible.map(result => <label key={result.id} className="flex flex-wrap items-center gap-2">
          <input type="checkbox" checked={selected.includes(result.id)} disabled={selected.length >= 30 && !selected.includes(result.id)}
            onChange={event => {
              setSelected(current => event.target.checked ? [...current, result.id] : current.filter(item => item !== result.id));
              setPreview(undefined);
            }} />
          {[result.evaluator, result.version, result.score?.toLocaleString(localeTag)].filter(Boolean).join(' · ')}
        </label>)}
        <Button variant="outline" type="button" size="sm" disabled={!selected.length || busy}
          onClick={() => void perform('preview')}>{t('evaluation.experimentCaseDiagnosis.previewDiagnosisInput')}</Button>
      </fieldset>)}
      {preview && <div className="space-y-2 rounded-md border border-border p-3">
        <h3 className="font-medium">{t('evaluation.experimentCaseDiagnosis.diagnosisSnapshot')}</h3>
        <dl className="space-y-2">
          <div><dt className="font-medium">{t('evaluation.experimentCaseDiagnosis.executionInput')}</dt><dd className="whitespace-pre-wrap break-words">{preview.snapshot.input}</dd></div>
          <div><dt className="font-medium">{t('evaluation.experimentCaseDiagnosis.actualOutput')}</dt><dd className="whitespace-pre-wrap break-words">{preview.snapshot.actualOutput || '—'}</dd></div>
          <div><dt className="font-medium">{t('evaluation.experimentCaseDiagnosis.referenceAnswer')}</dt><dd className="whitespace-pre-wrap break-words">{preview.snapshot.referenceOutput ?? '—'}</dd></div>
          <div><dt className="font-medium">{t('evaluation.experimentCaseDiagnosis.trajectory')}</dt><dd>{preview.snapshot.traceId ? <>
            {t('evaluation.experimentCaseDiagnosis.interactions', { interactionCount: preview.snapshot.interactionCount })}
            <Link className="ml-2 text-primary hover:underline"
              href={'/trace/' + encodeURIComponent(preview.snapshot.traceId)}>{t('evaluation.experimentCaseDiagnosis.openTrace')}</Link>
          </> : t('evaluation.experimentCaseDiagnosis.noLinkedTrace')}</dd></div>
          {!!preview.snapshot.artifacts?.length && <div>
            <dt className="font-medium">{t('evaluation.experimentCaseDiagnosis.artifacts')}</dt>
            {preview.snapshot.artifacts.map(artifact => {
              const benchmarkPath = '/v1/projects/' + encodeURIComponent(projectId) + '/evaluation/benchmark';
              const ownerPath = artifact.evaluationId ? '/evaluations/' + encodeURIComponent(artifact.evaluationId) : '';
              return <dd key={artifact.id}><a className="text-primary hover:underline" download
                href={benchmarkPath + ownerPath + '/artifacts/' + encodeURIComponent(artifact.id) + '/content'}>{artifact.name}</a></dd>;
            })}
          </div>}
        </dl>
        <ul className="space-y-1">{preview.snapshot.results.map(result => <li key={result.id}>
          {result.evaluator} · {result.score ?? t('evaluation.experimentCaseDiagnosis.unscored')} {result.summary}
        </li>)}</ul>
        <Button type="button" size="sm" disabled={busy} onClick={() => void perform('start')}>{t('evaluation.experimentCaseDiagnosis.confirmAndStartDiagnosis')}</Button>
      </div>}
    </div>
  </section>;
}
