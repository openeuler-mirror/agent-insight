'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { createEvaluationClient, type EvaluatorDescriptor } from '@/lib/api/evaluation';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createEvaluationClient();
const labels = (t: Translate): Record<string, { name: string; description: string }> => ({
  'preset-text-rouge': { name: t('evaluation.evaluatorCatalog.rouge'), description: t('evaluation.evaluatorCatalog.measureWordAndSequenceOverlapBetween') },
  'preset-text-exact-match': { name: t('evaluation.evaluatorCatalog.exactMatch'), description: t('evaluation.evaluatorCatalog.checkWhetherTheFinalOutputMatches') },
  'preset-text-entity-f1': { name: t('evaluation.evaluatorCatalog.entityF1Match'), description: t('evaluation.evaluatorCatalog.matchEntitiesOneToOneBetween') },
});

export function EvaluatorCatalog({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const [result, setResult] = useState<{ items: EvaluatorDescriptor[] } | { error: unknown }>();
  useEffect(() => {
    const request = new AbortController();
    api.listEvaluators(projectId, request.signal).then(
      response => { if (!request.signal.aborted) setResult(response); },
      error => { if (!request.signal.aborted) setResult({ error }); },
    );
    return () => request.abort();
  }, [projectId]);

  if (!result) return <p role="status" className="text-sm text-foreground-muted">{t('evaluation.evaluatorCatalog.loadingEvaluators')}</p>;
  if ('error' in result) return (
    <div role="alert" className="space-y-2 rounded-md border border-border p-4">
      <p className="text-sm text-error">{errorMessage(result.error)}</p>
      {result.error instanceof ApiRequestError && result.error.status === 401 &&
        <Link href="/login" className="text-sm text-primary hover:underline">{t('evaluation.evaluatorCatalog.connectToProject')}</Link>}
    </div>
  );
  if (!result.items.length) return <p className="text-sm text-foreground-muted">{t('evaluation.evaluatorCatalog.noEvaluatorsAreRegistered')}</p>;
  return (
    <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {result.items.map(({ key, version, required }) => (
        <li key={key + '@' + version} className="rounded-lg border border-border bg-background-secondary p-5">
          <h2 className="font-medium"><Link className="text-primary hover:underline"
            href={`/metrics/evaluators/${encodeURIComponent(key)}?version=${encodeURIComponent(version)}`}>
            {labels(t)[key]?.name ?? key}
          </Link></h2>
          {labels(t)[key] && <p className="mt-2 text-sm text-foreground-muted">{labels(t)[key].description}</p>}
          <dl className="mt-4 flex flex-wrap gap-x-4 gap-y-2 text-xs">
            <div className="flex gap-1"><dt className="text-foreground-muted">{t('common.version')}</dt><dd>{version}</dd></div>
            <div className="flex gap-1"><dt className="text-foreground-muted">{t('evaluation.evaluatorCatalog.input')}</dt><dd>{required.map(item =>
              item === 'output' ? t('evaluation.evaluatorCatalog.agentOutput') : item === 'reference' ? t('evaluation.evaluatorCatalog.referenceAnswer') : item).join(t('evaluation.shared.listSeparator'))}</dd></div>
          </dl>
        </li>
      ))}
    </ul>
  );
}
