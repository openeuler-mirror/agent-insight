'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { createDiagnosisClient, type DiagnosisEvidence, type DiagnosisRun } from '@/lib/api/diagnosis';
import { createCaseDiagnosisApi } from '@/lib/api/case-diagnosis';
import { diagnosisReportHref } from '@/lib/diagnosis-navigation';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import { DiagnosisOptimizationDraft } from './DiagnosisOptimizationDraft';

const diagnosis = createDiagnosisClient();
const caseDiagnosis = createCaseDiagnosisApi();
const stateLabels = (translate: Translate): Record<DiagnosisRun['state'], string> => ({
  queued: translate('diagnosis.diagnosis-run-view.waiting-for-execution'), running: translate('diagnosis.diagnosis-run-view.diagnosing'), completed: translate('diagnosis.diagnosis-run-view.completed'), failed: translate('diagnosis.diagnosis-run-view.failed'),
});

function CaseSnapshot({ snapshot }: { snapshot: NonNullable<DiagnosisRun['caseSnapshot']> }) {
  const { t } = useI18n();
  return <section className="space-y-3 rounded-lg border border-border p-4 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-medium">{t('diagnosis.runParity.savedInputs')}</h2>
      <Link className="text-primary hover:underline"
        href={'/experiments/' + encodeURIComponent(snapshot.experimentId) + '/cases/' + encodeURIComponent(snapshot.caseId)}>
        {snapshot.experimentName ?? t('diagnosis.runParity.sourceExperiment')} · {snapshot.caseId}
      </Link>
    </div>
    <dl className="grid gap-3 break-words sm:grid-cols-2">
      {([
        ['evaluation.experimentCaseDiagnosis.executionInput', snapshot.input],
        ['evaluation.experimentCaseDiagnosis.actualOutput', snapshot.actualOutput],
        ['evaluation.experimentCaseDiagnosis.referenceAnswer', snapshot.referenceOutput],
      ] as const).map(([label, value]) => <div key={label}>
        <dt className="font-medium">{t(label)}</dt><dd className="whitespace-pre-wrap">{value || '—'}</dd>
      </div>)}
      {snapshot.traceId && <div>
        <dt className="font-medium">Trace</dt>
        <dd>{snapshot.traceId} {snapshot.traceRevision && <span className="text-foreground-muted">· {t('diagnosis.diagnosis-run-view.evidence-version')} {snapshot.traceRevision}</span>}</dd>
      </div>}
    </dl>
    <details>
      <summary className="cursor-pointer font-medium">{t('diagnosis.runParity.scoringEvidence', { count: snapshot.results.length })}</summary>
      <ul className="mt-2 space-y-2">{snapshot.results.map(result => <li key={result.id} className="rounded-md border border-border p-2">
        <p className="break-all">{result.evaluator} {result.version} · {result.humanScore ?? result.score ?? '—'}</p>
        {result.summary && <p className="whitespace-pre-wrap">{result.summary}</p>}
        {result.humanReason && <p className="whitespace-pre-wrap">{result.humanReason}</p>}
        {result.evidence && <pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify(result.evidence, null, 2)}</pre>}
      </li>)}</ul>
    </details>
    {!!snapshot.artifacts?.length && <ul aria-label={t('evaluation.experimentCaseDiagnosis.artifacts')} className="space-y-1 text-xs text-foreground-muted">
      {snapshot.artifacts.map(artifact => <li key={artifact.id} className="break-all">{artifact.name} · {artifact.digest}</li>)}
    </ul>}
  </section>;
}

function ModuleProgress({ progress }: { progress: NonNullable<DiagnosisRun['progress']> }) {
  const { t } = useI18n();
  return <section className="space-y-3 rounded-lg border border-border p-4 text-sm">
    <h2 className="font-medium">{t('diagnosis.runParity.moduleProgress')}</h2>
    <ul className="grid gap-2 sm:grid-cols-2" aria-live="polite">
      {progress.map(step => <li key={step.module} className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2">
        <span>{t('diagnosis.runParity.module.' + step.module)}</span>
        <span className={step.state === 'failed' ? 'text-error' : step.state === 'completed' ? 'text-success' : 'text-primary'}>
          {stateLabels(t)[step.state]}
        </span>
      </li>)}
    </ul>
  </section>;
}

function EvidenceList({ items }: { items: DiagnosisEvidence[] }) {
  const { t: translate } = useI18n();
  return (
    <ul className="space-y-1">
      {items.map(({ artifact, traceId }, index) => (
        <li key={`${artifact.id}@${artifact.revision}:${index}`} className="break-all text-sm">
          {traceId
            ? <Link className="text-primary hover:underline" href={`/trace/${encodeURIComponent(traceId)}`}>Trace {traceId}</Link>
            : <span>{artifact.id}</span>}
          <span className="text-foreground-muted">{" "}{translate('diagnosis.diagnosis-run-view.evidence-version')}{" "}{artifact.revision}</span>
        </li>
      ))}
    </ul>
  );
}

export function DiagnosisRunView({ projectId, runId, backHref }: { projectId: string; runId: string; backHref: string }) {
  const { t: translate } = useI18n();
  const router = useRouter();
  const [run, setRun] = useState<DiagnosisRun>();
  const [error, setError] = useState<unknown>();
  const [refresh, setRefresh] = useState(0);
  const [rerunning, setRerunning] = useState(false);
  const [rerunError, setRerunError] = useState<unknown>();
  const rerunRequest = useRef<AbortController | null>(null);
  const rerunKey = useRef<string>(undefined);
  useEffect(() => () => rerunRequest.current?.abort(), []);

  async function rerun() {
    if (!run?.caseSnapshot?.results.length || rerunRequest.current) return;
    const active = rerunRequest.current = new AbortController();
    rerunKey.current ??= crypto.randomUUID();
    setRerunning(true);
    setRerunError(undefined);
    try {
      const started = await caseDiagnosis.rerun(projectId, run.caseSnapshot, rerunKey.current, active.signal);
      if (!active.signal.aborted) router.push(diagnosisReportHref(started.id, backHref));
    } catch (failure) {
      if (!active.signal.aborted) setRerunError(failure);
    } finally {
      rerunRequest.current = null;
      if (!active.signal.aborted) setRerunning(false);
    }
  }

  useEffect(() => {
    const active = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const response = await diagnosis.getRun(projectId, runId, active.signal);
        if (active.signal.aborted) return;
        setError(undefined);
        setRun(response);
        if (response.state === 'queued' || response.state === 'running') timer = setTimeout(load, 1000);
      } catch (failure) {
        if (!active.signal.aborted) setError(failure);
      }
    }
    void load();
    return () => {
      active.abort();
      clearTimeout(timer);
    };
  }, [projectId, runId, refresh]);

  return (
    <div className="max-w-4xl space-y-4">
      {error !== undefined && <div role="alert" className="space-y-2 break-words text-sm text-error">
        {error instanceof ApiRequestError && error.details.code === 'ROUTE_NOT_FOUND' && <p>{translate('diagnosis.diagnosis-run-view.the-diagnosis-api-is-unavailable')}</p>}
        <p>{errorMessage(error)}</p>
        {error instanceof ApiRequestError && error.status === 401
          ? <Link className="text-primary hover:underline"
              href={'/login?' + new URLSearchParams({ returnTo: diagnosisReportHref(runId, backHref) })}>
              {translate('diagnosis.diagnosis-run-view.connect-to-project')}
            </Link>
          : <Button variant="outline" size="sm" onClick={() => setRefresh(value => value + 1)}>{translate('diagnosis.diagnosis-run-view.re-query')}</Button>}
      </div>}
      {!run && error === undefined && <p role="status" className="text-sm text-foreground-muted">{translate('diagnosis.diagnosis-run-view.loading-diagnosis-task')}</p>}
      {run && <>
        <section className="space-y-2 rounded-lg border border-border bg-background-secondary p-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-medium">{translate('diagnosis.diagnosis-run-view.task-status')}</h2>
            {(run.state === 'completed' || run.state === 'failed') && Boolean(run.caseSnapshot?.results.length) &&
              <Button type="button" variant="outline" size="sm" disabled={rerunning} onClick={() => void rerun()}>
                {translate(rerunning ? 'diagnosis.runParity.rerunningCase' : 'diagnosis.runParity.rerunCase')}
              </Button>}
          </div>
          <p role="status">{stateLabels(translate)[run.state]}</p>
          {rerunError !== undefined && <p role="alert" className="break-words text-error">{errorMessage(rerunError)}</p>}
          {run.analyzer && <p className="break-all text-foreground-muted">{translate('diagnosis.diagnosis-run-view.analyzer')}{" "}{run.analyzer.key} · {run.analyzer.version}</p>}
          {run.state === 'failed' && <p role="alert" className="break-words text-error">
            {run.failure ? errorMessage(new ApiRequestError(500, run.failure)) : translate('diagnosis.diagnosis-run-view.diagnosis-failed-web-diagnosis-failed')}
          </p>}
        </section>
        {!!run.progress?.length && <ModuleProgress progress={run.progress} />}
        {run.caseSnapshot && <CaseSnapshot snapshot={run.caseSnapshot} />}
        {!!run.evidence?.length && <section className="space-y-2 rounded-lg border border-border p-4">
          <h2 className="text-sm font-medium">{translate('diagnosis.diagnosis-run-view.input-source')}</h2>
          <EvidenceList items={run.evidence} />
        </section>}
        {run.state === 'completed' && <section className="space-y-3 rounded-lg border border-border p-4">
          <h2 className="text-sm font-medium">{translate('diagnosis.diagnosis-run-view.diagnosis-report')}</h2>
          {run.report && <p className="break-all text-xs text-foreground-muted">{translate('diagnosis.diagnosis-run-view.report-id')}{" "}{run.report.id}{" "}{translate('diagnosis.diagnosis-run-view.version')}{" "}{run.report.revision}</p>}
          {run.findings?.map((finding, index) => (
            <article key={`${finding.code}:${index}`} className="space-y-2 border-t border-border pt-3">
              <h3 className="break-words text-sm font-medium">{finding.code}</h3>
              <p className="whitespace-pre-wrap break-words text-sm">{finding.explanation}</p>
              {!!finding.evidence.length && <EvidenceList items={finding.evidence} />}
            </article>
          ))}
          {!run.findings?.length && <p className="text-sm text-foreground-muted">
            {run.findings ? translate('diagnosis.diagnosis-run-view.no-findings') : translate('diagnosis.diagnosis-run-view.the-server-did-not-return-a-report-summary')}
          </p>}
        </section>}
        {run.state === 'completed' && <DiagnosisOptimizationDraft key={run.id} projectId={projectId} run={run} />}
      </>}
    </div>
  );
}
