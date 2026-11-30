'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { createDiagnosisClient, type DiagnosisEvidence, type DiagnosisRun } from '@/lib/api/diagnosis';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const diagnosis = createDiagnosisClient();
const stateLabels = (translate: Translate): Record<DiagnosisRun['state'], string> => ({
  queued: translate('diagnosis.diagnosis-run-view.waiting-for-execution'), running: translate('diagnosis.diagnosis-run-view.diagnosing'), completed: translate('diagnosis.diagnosis-run-view.completed'), failed: translate('diagnosis.diagnosis-run-view.failed'),
});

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

export function DiagnosisRunView({ projectId, runId }: { projectId: string; runId: string }) {
  const { t: translate } = useI18n();
  const [run, setRun] = useState<DiagnosisRun>();
  const [error, setError] = useState<unknown>();
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const active = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const response = await diagnosis.getRun(projectId, runId, active.signal);
        if (active.signal.aborted) return;
        setError(undefined);
        setRun(response);
        if (response.state === 'queued' || response.state === 'running') timer = setTimeout(load, 3000);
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
          ? <Link className="text-primary hover:underline" href="/login">{translate('diagnosis.diagnosis-run-view.connect-to-project')}</Link>
          : <Button variant="outline" size="sm" onClick={() => setRefresh(value => value + 1)}>{translate('diagnosis.diagnosis-run-view.re-query')}</Button>}
      </div>}
      {!run && error === undefined && <p role="status" className="text-sm text-foreground-muted">{translate('diagnosis.diagnosis-run-view.loading-diagnosis-task')}</p>}
      {run && <>
        <section className="space-y-2 rounded-lg border border-border bg-background-secondary p-4 text-sm">
          <h2 className="font-medium">{translate('diagnosis.diagnosis-run-view.task-status')}</h2>
          <p role="status">{stateLabels(translate)[run.state]}</p>
          {run.analyzer && <p className="break-all text-foreground-muted">{translate('diagnosis.diagnosis-run-view.analyzer')}{" "}{run.analyzer.key} · {run.analyzer.version}</p>}
          {run.state === 'failed' && <p role="alert" className="break-words text-error">
            {run.failure ? errorMessage(new ApiRequestError(500, run.failure)) : translate('diagnosis.diagnosis-run-view.diagnosis-failed-web-diagnosis-failed')}
          </p>}
        </section>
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
      </>}
    </div>
  );
}
