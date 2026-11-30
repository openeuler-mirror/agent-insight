'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { PageHeader } from '@/components/shell/PageContainer';
import { Button } from '@/components/ui/button';
import { readExperimentCase } from '@/lib/api/evaluation-details';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { ExperimentManagement } from './ExperimentManagement';
import { useI18n } from '@/i18n/provider';

type CaseDetail = Awaited<ReturnType<typeof readExperimentCase>>;

export function ExperimentCaseDetail({ projectId, id, caseId }: { projectId: string; id: string; caseId: string }) {
  const { t } = useI18n();
  const [detail, setDetail] = useState<CaseDetail>();
  const [error, setError] = useState<unknown>();
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const request = new AbortController();
    void readExperimentCase(projectId, id, caseId, request.signal).then(
      value => { if (!request.signal.aborted) { setDetail(value); setError(undefined); } },
      failure => { if (!request.signal.aborted) setError(failure); },
    );
    return () => request.abort();
  }, [projectId, id, caseId, refresh]);

  const experimentPath = '/experiments/' + encodeURIComponent(id);
  const version = detail?.experiment.plan.dataset.revision;
  const traceIds = [...new Set([
    detail?.selectedTrace?.traceId,
    ...(detail?.results.map(result => result.traceId) ?? []),
  ].filter((traceId): traceId is string => Boolean(traceId)))];

  return (
    <>
      <Link href={experimentPath} className="mb-3 self-start text-sm text-primary hover:underline">{t('evaluation.experimentCaseDetail.backToExperiment')}</Link>
      <PageHeader title={t('evaluation.experimentCaseDetail.experimentCase')} description={detail?.experiment.name}
        actions={<Button variant="outline" size="sm" onClick={() => { setError(undefined); setRefresh(count => count + 1); }}>{t('evaluation.experimentCaseDetail.refresh')}</Button>} />
      {error !== undefined && (
        <div role="alert" className="mb-3 space-y-2 rounded-md border border-border p-4">
          <p className="break-words text-sm text-error">{errorMessage(error)}</p>
          {error instanceof ApiRequestError && error.status === 401 &&
            <Link href="/login" className="text-sm text-primary hover:underline">{t('evaluation.experimentCaseDetail.connectToProject')}</Link>}
        </div>
      )}
      {!detail && error === undefined && <p role="status" className="text-sm text-foreground-muted">{t('evaluation.experimentCaseDetail.loadingCase')}</p>}
      {detail && (
        <>
          <dl className="mb-5 grid gap-3 rounded-md border border-border p-4 text-sm">
            <div><dt className="text-foreground-muted">{t('evaluation.experimentCaseDetail.caseId')}</dt><dd className="break-all font-mono">{caseId}</dd></div>
            <div><dt className="text-foreground-muted">{t('evaluation.experimentCaseDetail.datasetVersion')}</dt><dd>{version}</dd></div>
            <div><dt className="text-foreground-muted">{t('evaluation.experimentCaseDetail.input')}</dt><dd className="whitespace-pre-wrap break-words">{detail.item.input || t('evaluation.experimentCaseDetail.none')}</dd></div>
            <div><dt className="text-foreground-muted">{t('evaluation.experimentCaseDetail.referenceAnswer')}</dt><dd className="whitespace-pre-wrap break-words">{detail.item.expectedOutput || t('evaluation.experimentCaseDetail.none')}</dd></div>
            {traceIds.length > 0 && <div><dt className="text-foreground-muted">{t('evaluation.experimentCaseDetail.linkedTrace')}</dt>
              {traceIds.map(traceId => <dd key={traceId}><Link className="break-all font-mono text-primary hover:underline"
                href={'/trace/' + encodeURIComponent(traceId)}>{traceId}</Link></dd>)}
            </div>}
          </dl>
          <h2 className="mb-2 text-base font-semibold">{t('evaluation.experimentCaseDetail.caseScores')}</h2>
          {detail.results.length ? (
            <ul className="grid gap-3">
              {detail.results.map(result => {
                const { key, version: evaluatorVersion } = result.evaluator;
                return (
                  <li className="rounded-md border border-border p-4 text-sm" key={JSON.stringify([key, evaluatorVersion])}>
                    <Link href={'/metrics/evaluators/' + encodeURIComponent(key) + '?' + new URLSearchParams({ version: evaluatorVersion })}
                      className="break-all font-medium text-primary hover:underline">{key} · {evaluatorVersion}</Link>
                    <p className="mt-2 break-words">{result.status === 'scored'
                      ? <><strong>{result.score}</strong> <span className="text-foreground-muted">（{result.minimum}–{result.maximum}）</span></>
                      : <>{t('evaluation.experimentCaseDetail.unscored', { reason: result.reason })}</>}</p>
                    {result.evidence && (
                      <details className="mt-2 text-xs">
                        <summary className="cursor-pointer text-foreground-muted">{t('evaluation.experimentCaseDetail.scoringEvidence')}</summary>
                        <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all">{JSON.stringify(result.evidence, null, 2)}</pre>
                      </details>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : <p className="text-sm text-foreground-muted">{t('evaluation.experimentCaseDetail.thisCaseHasNoScoresYet')}</p>}
        </>
      )}
      <ExperimentManagement projectId={projectId} id={id} caseId={caseId} onChanged={() => setRefresh(value => value + 1)} />
    </>
  );
}
