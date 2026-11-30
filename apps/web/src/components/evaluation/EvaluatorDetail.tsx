'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { PageHeader } from '@/components/shell/PageContainer';
import { createEvaluationClient, type EvaluatorDescriptor } from '@/lib/api/evaluation';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createEvaluationClient();
const evidenceLabels = (t: Translate): Record<string, string> => ({ output: t('evaluation.evaluatorDetail.agentOutput'), reference: t('evaluation.evaluatorDetail.referenceAnswer'), trajectory: t('evaluation.evaluatorDetail.trace') });

export function EvaluatorDetail({ projectId, id, version }: { projectId: string; id: string; version?: string }) {
  const { t } = useI18n();
  const [catalog, setCatalog] = useState<{ items: EvaluatorDescriptor[] } | { error: unknown }>();
  useEffect(() => {
    const request = new AbortController();
    void api.listEvaluators(projectId, request.signal).then(
      response => { if (!request.signal.aborted) setCatalog(response); },
      error => { if (!request.signal.aborted) setCatalog({ error }); },
    );
    return () => request.abort();
  }, [projectId]);

  const versions = catalog && 'items' in catalog ? catalog.items.filter(item => item.key === id) : [];
  const evaluator = version ? versions.find(item => item.version === version) :
    versions.length === 1 ? versions[0] : undefined;
  const versionLinks = versions.map(item => (
    <li key={item.version}>
      <Link className="text-primary hover:underline" aria-current={item.version === evaluator?.version ? 'page' : undefined}
        href={'/metrics/evaluators/' + encodeURIComponent(id) + '?' + new URLSearchParams({ version: item.version })}>{item.version}</Link>
    </li>
  ));

  return (
    <>
      <Link href="/metrics" className="mb-3 self-start text-sm text-primary hover:underline">{t('evaluation.evaluatorDetail.backToEvaluators')}</Link>
      <PageHeader title={t('evaluation.evaluatorDetail.evaluatorDetails')} description={id} />
      {!catalog && <p role="status" className="text-sm text-foreground-muted">{t('evaluation.evaluatorDetail.loadingEvaluators')}</p>}
      {catalog && 'error' in catalog && (
        <div role="alert" className="space-y-2 rounded-md border border-border p-4">
          <p className="break-words text-sm text-error">{errorMessage(catalog.error)}</p>
          {catalog.error instanceof ApiRequestError && catalog.error.status === 401 &&
            <Link href="/login" className="text-sm text-primary hover:underline">{t('evaluation.evaluatorDetail.connectToProject')}</Link>}
        </div>
      )}
      {catalog && 'items' in catalog && !evaluator && (version || !versions.length) &&
        <p role="alert" className="mb-3 text-sm text-error">{t('evaluation.evaluatorDetail.theSelectedEvaluatorVersionWasNot') + ' · WEB_EVALUATOR_NOT_FOUND'}</p>}
      {versions.length > 0 && (
        <nav aria-label={t('evaluation.evaluatorDetail.evaluatorVersion')} className="mb-4 flex flex-wrap items-center gap-3 text-sm">
          <span className="text-foreground-muted">{t('evaluation.evaluatorDetail.registeredVersions')}</span><ul className="flex flex-wrap gap-3">{versionLinks}</ul>
        </nav>
      )}
      {evaluator && (
        <dl className="grid gap-3 rounded-md border border-border p-4 text-sm">
          <div><dt className="text-foreground-muted">{t('evaluation.evaluatorDetail.currentVersion')}</dt><dd>{evaluator.version}</dd></div>
          <div><dt className="text-foreground-muted">{t('evaluation.evaluatorDetail.requiredInputs')}</dt>
            <dd>{evaluator.required.map(kind => evidenceLabels(t)[kind] ?? kind).join(t('evaluation.shared.listSeparator')) || t('evaluation.evaluatorDetail.none')}</dd>
          </div>
        </dl>
      )}
    </>
  );
}
