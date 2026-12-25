'use client';

import { safeUUID } from '@/lib/shared/client/safe-uuid';
import { ArrowRight, CheckCircle2, Sparkles, Workflow } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { createCaseDiagnosisApi, resolveCaseDiagnosisScores, type CaseDiagnosisPreview, type CaseDiagnosisResult, type CaseDiagnosisRun, type CaseDiagnosisSelection } from '@/lib/api/modules/diagnosis/case-diagnosis';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { diagnosisReportHref } from '@/lib/modules/diagnosis/diagnosis-navigation';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import { evaluatorLabels } from './EvaluatorCatalog';

const api = createCaseDiagnosisApi();
const label = 'evaluation.experimentCaseDiagnosis.';
const runColors: Record<CaseDiagnosisRun['state'], string> = {
  queued: 'bg-warning-subtle text-warning',
  running: 'bg-warning-subtle text-warning',
  completed: 'bg-success-subtle text-success',
  failed: 'bg-error-subtle text-error',
  cancelled: 'bg-background-secondary text-foreground-muted',
};

function runLabel(state: CaseDiagnosisRun['state'], t: Translate) {
  return t(label + (state === 'cancelled' ? 'canceled' : state));
}

type TaggedPreview = CaseDiagnosisPreview & { selectionKey: string; requestKey: string };
type TaggedError = { selectionKey: string; message: string };

export function ExperimentCaseDiagnosis({ projectId, id, caseId, selected: selection, completedCount, evidenceAvailable, evidenceKey, onBusyChange, returnTo: sourceReturnTo }: {
  projectId: string;
  id: string;
  caseId: string;
  selected: readonly CaseDiagnosisSelection[] | 'scored';
  completedCount: number;
  evidenceAvailable: boolean;
  evidenceKey: string;
  onBusyChange(busy: boolean): void;
  returnTo?: string;
}) {
  const { t, localeTag } = useI18n();
  const router = useRouter();
  const returnTo = sourceReturnTo ?? '/experiments/' + encodeURIComponent(id) + '/cases/' + encodeURIComponent(caseId);
  const [history, setHistory] = useState<{ key: string; runs: CaseDiagnosisRun[]; candidates?: CaseDiagnosisResult[] }>();
  const historyKey = JSON.stringify([projectId, id, caseId, selection === 'scored' ? evidenceKey : null]);
  const current = history?.key === historyKey ? history : undefined;
  const runs = current?.runs;
  const selected = resolveCaseDiagnosisScores(selection, current?.candidates);
  const [historyError, setHistoryError] = useState('');
  const [historyRetry, setHistoryRetry] = useState(0);
  const [previewRetry, setPreviewRetry] = useState(0);
  const [preview, setPreview] = useState<TaggedPreview>();
  const [error, setError] = useState<TaggedError>();
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const selectionKey = selected.length && evidenceAvailable
    ? JSON.stringify({ resultIds: selected.map(result => result.id), selected, evidenceKey, previewRetry })
    : undefined;
  const activePreview = selectionKey && preview?.selectionKey === selectionKey ? preview : undefined;
  const actionError = selectionKey && error?.selectionKey === selectionKey ? error.message : '';
  const preparing = Boolean(selectionKey && !activePreview && !actionError);
  const readableEvidence = activePreview?.capability.available === true;

  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    api.list(projectId, id, caseId, controller.signal).then(data => {
      if (controller.signal.aborted) return;
      setHistory({ key: historyKey, runs: data.runs, candidates: data.candidates });
      setHistoryError('');
    }, failure => {
      if (!controller.signal.aborted) setHistoryError(errorMessage(failure));
    });
    return () => controller.abort();
  }, [projectId, id, caseId, historyRetry, historyKey]);

  useEffect(() => {
    if (!selectionKey) return;
    const controller = new AbortController();
    const { resultIds } = JSON.parse(selectionKey) as { resultIds: string[] };
    const timer = setTimeout(() => {
      void api.preview(projectId, id, caseId, resultIds, controller.signal).then(data => {
        if (controller.signal.aborted) return;
        setPreview({ ...data, selectionKey, requestKey: safeUUID() });
        setError(undefined);
      }, failure => {
        if (!controller.signal.aborted) setError({ selectionKey, message: errorMessage(failure) });
      });
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [projectId, id, caseId, selectionKey]);

  async function start() {
    if (pending.current || !activePreview || !readableEvidence) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    onBusyChange(true);
    setError(undefined);
    try {
      const { id: runId } = await api.start(projectId, id, caseId, selected.map(result => result.id),
        activePreview.inputHash, activePreview.requestKey, controller.signal);
      if (!controller.signal.aborted) router.push(diagnosisReportHref(runId, returnTo));
    } catch (failure) {
      if (controller.signal.aborted) return;
      if (failure instanceof ApiRequestError && failure.status === 409) setPreview(undefined);
      setError({ selectionKey: activePreview.selectionKey, message: errorMessage(failure) });
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) {
        setBusy(false);
        onBusyChange(false);
      }
    }
  }

  const feedback = !evidenceAvailable || (activePreview && !readableEvidence) ? 'noLinkedEvidence'
    : !selected.length ? 'chooseForAutoPreview'
    : actionError ? 'snapshotNotReady' : preparing ? 'preparingSnapshot' : 'snapshotReady';
  const latest = runs?.[0];
  const presetLabels = evaluatorLabels(t);

  return <section id="experiment-case-diagnosis" aria-labelledby="experiment-case-diagnosis-title"
    className="mt-4 overflow-hidden rounded-lg border border-border bg-card">
    <div className="flex flex-col gap-4 p-4 lg:flex-row lg:items-center lg:justify-between">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <Sparkles className="size-4 text-primary" aria-hidden />
          <h2 id="experiment-case-diagnosis-title" className="text-sm font-medium">{t(label + 'intelligentDiagnosis')}</h2>
          <span className="text-xs text-foreground-muted" aria-live="polite">{t(label + 'selectedResultsCount', { count: selected.length })}</span>
        </div>
        {selected.length > 0 ? <div className="mt-2 flex flex-wrap gap-2">
          {selected.map(result => <span key={result.id}
            className="inline-flex max-w-full items-center gap-2 break-words rounded-md bg-primary-subtle px-2 py-1 text-xs text-primary">
            {presetLabels[result.evaluator.key]?.name ?? result.evaluator.key}
            <span className="tabular-nums text-foreground-secondary">{result.displayScore?.toLocaleString(localeTag, { maximumFractionDigits: 1 }) ?? '—'}</span>
          </span>)}
        </div> : <p className="mt-2 text-xs text-foreground-muted">{t(label + (completedCount ? 'selectAtLeastOneAbove' : 'availableAfterScoring'))}</p>}
        <p className={`mt-2 flex items-center gap-2 text-xs ${feedback === 'noLinkedEvidence' ? 'text-error' : 'text-foreground-secondary'}`} role="status">
          {feedback === 'snapshotReady' ? <CheckCircle2 className="size-3.5 shrink-0 text-success" aria-hidden />
            : <Workflow className="size-3.5 shrink-0" aria-hidden />}
          {t(label + feedback)}
        </p>
      </div>
      <Button size="sm" type="button" className="w-full shrink-0 lg:w-auto"
        disabled={busy || !activePreview || !readableEvidence} onClick={() => void start()}>
        {t(label + (busy ? 'startingDiagnosis' : preparing ? 'preparing' : 'startDiagnosis'))}
        {!busy && !preparing && <ArrowRight className="size-4" aria-hidden />}
      </Button>
    </div>
    {actionError && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-error-border bg-error-subtle px-4 py-3 text-xs text-error">
      <span className="break-words" role="alert">{actionError}</span>
      {!activePreview && <Button type="button" variant="outline" size="sm" onClick={() => setPreviewRetry(value => value + 1)}>
        {t('evaluation.experimentCaseDetail.refresh')}
      </Button>}
    </div>}
    {activePreview && <SnapshotDetails projectId={projectId} snapshot={activePreview.snapshot} />}
    {historyError && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-error-border px-4 py-3 text-xs text-error">
      <span className="break-words" role="alert">{historyError}</span>
      <Button type="button" variant="outline" size="sm" onClick={() => setHistoryRetry(value => value + 1)}>{t(label + 'refresh')}</Button>
    </div>}
    {latest && <details className="border-t border-border px-4 py-3 text-xs">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-foreground-secondary">
        <span>{t(label + 'historyCount', { count: runs?.length ?? 0 })}</span>
        <span className={`rounded-md px-2 py-1 ${runColors[latest.state]}`}>{t(label + 'latestRun', { state: runLabel(latest.state, t) })}</span>
      </summary>
      <div className="mt-3 divide-y divide-border rounded-md border border-border">
        {runs?.map(run => <Link key={run.id} href={diagnosisReportHref(run.id, returnTo)}
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-foreground hover:bg-background-secondary">
          <span>{t(label + 'caseDiagnosis')} · {new Date(run.createdAt).toLocaleString(localeTag, { hour12: false })}</span>
          <span className={`rounded-md px-2 py-1 ${runColors[run.state]}`}>{runLabel(run.state, t)}</span>
        </Link>)}
      </div>
    </details>}
  </section>;
}

function SnapshotDetails({ projectId, snapshot }: { projectId: string; snapshot: CaseDiagnosisPreview['snapshot'] }) {
  const { t } = useI18n();
  return <details className="border-t border-border px-4 py-3 text-xs">
    <summary className="cursor-pointer text-foreground-secondary">{t(label + 'diagnosisSnapshot')}</summary>
    <dl className="mt-3 space-y-2">
      <div><dt className="font-medium">{t(label + 'executionInput')}</dt><dd className="whitespace-pre-wrap break-words">{snapshot.input}</dd></div>
      {snapshot.trigger && <div><dt className="font-medium">{t(label + 'triggerDescription')}</dt>
        <dd className="whitespace-pre-wrap break-words">{snapshot.trigger.description}</dd></div>}
      <div><dt className="font-medium">{t(label + 'actualOutput')}</dt><dd className="whitespace-pre-wrap break-words">{snapshot.actualOutput || '—'}</dd></div>
      <div><dt className="font-medium">{t(label + 'referenceAnswer')}</dt><dd className="whitespace-pre-wrap break-words">{snapshot.referenceOutput ?? '—'}</dd></div>
      <div><dt className="font-medium">{t(label + 'trajectory')}</dt><dd>{snapshot.traceId ? <>
        {t(label + 'interactions', { interactionCount: snapshot.interactionCount })}
        <Link className="ml-2 text-primary hover:underline" href={'/trace/' + encodeURIComponent(snapshot.traceId) + (snapshot.executionSpanId ? '?spanId=' + snapshot.executionSpanId : '')}>{t(label + 'openTrace')}</Link>
      </> : t(label + 'noLinkedTrace')}</dd></div>
      {!!snapshot.artifacts?.length && <div>
        <dt className="font-medium">{t(label + 'artifacts')}</dt>
        {snapshot.artifacts.map(artifact => {
          const benchmarkPath = '/v1/projects/' + encodeURIComponent(projectId) + '/evaluation/benchmark';
          const ownerPath = artifact.evaluationId ? '/evaluations/' + encodeURIComponent(artifact.evaluationId) : '';
          return <dd key={artifact.id}><a className="text-primary hover:underline" download
            href={benchmarkPath + ownerPath + '/artifacts/' + encodeURIComponent(artifact.id) + '/content'}>{artifact.name}</a></dd>;
        })}
      </div>}
    </dl>
    <ul className="mt-3 space-y-1">{snapshot.results.map(result => <li key={result.id}>
      {result.evaluator} · {result.humanScore ?? result.score ?? t(label + 'unscored')} {result.summary}
    </li>)}</ul>
  </details>;
}
