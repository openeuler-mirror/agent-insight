'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { createEvaluationRequests } from '@/lib/api/modules/evaluation/evaluation-requests';
import type { PendingExperimentCancellation } from '@/lib/api/modules/evaluation/evaluation-requests';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { useI18n } from '@/i18n/provider';

const api = createEvaluationRequests();

export function PendingExperimentCancellations({ projectId, revision }: { projectId: string; revision: number }) {
  const { t } = useI18n();
  const [items, setItems] = useState<PendingExperimentCancellation[]>();
  const [error, setError] = useState('');
  const [cursor, setCursor] = useState<string>();
  const [next, setNext] = useState<string>();
  const [retry, refresh] = useState(0);
  useEffect(() => {
    const active = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const data = await api.pendingCancellations(projectId, cursor, active.signal);
        if (active.signal.aborted) return;
        if (cursor && data.items.length === 0) {
          setCursor(undefined);
          return;
        }
        setItems(data.items);
        setNext(data.nextCursor);
        setError('');
      } catch (failure) {
        if (!active.signal.aborted) setError(errorMessage(failure));
      } finally {
        if (!active.signal.aborted) timer = setTimeout(() => void load(), 5000);
      }
    }
    void load();
    return () => { active.abort(); clearTimeout(timer); };
  }, [cursor, projectId, revision, retry]);

  if (!items?.length) return null;
  const needsAttention = items.some(item => item.state === 'retry_needed' || item.error);
  return <details className="my-3 rounded border border-border p-3 text-xs text-foreground-secondary">
    <summary className="cursor-pointer">{t('evaluation.pendingExperimentCancellations.pendingSummary', {
      count: next ? `${items.length}+` : items.length,
      status: t(needsAttention ? 'evaluation.pendingExperimentCancellations.attentionSummary'
        : 'evaluation.pendingExperimentCancellations.waitingInBackground'),
    })}</summary>
    {error && <p role="alert" className="mt-2 break-words text-error">{error}</p>}
    <ul className="mt-2 space-y-1">{items.map(item => <li key={item.id}>
      {item.experimentDeleted ? <span>{item.experimentId}</span> : <Link href={'/experiments/' + encodeURIComponent(item.experimentId)} className="text-primary hover:underline">
        {item.experimentId}{item.caseId ? ' · ' + item.caseId : ''}
      </Link>}
      {' · '}{item.state === 'pending' ? t('evaluation.pendingExperimentCancellations.waitingForTheExecutorToConfirm') : t('evaluation.pendingExperimentCancellations.needsAttention')}
      {item.error && <span className="break-words text-error">{' · ' + errorMessage(new ApiRequestError(409, item.error))}</span>}
    </li>)}</ul>
    <div className="mt-2 flex gap-2">
      <Button type="button" size="sm" variant="outline" onClick={() => refresh(value => value + 1)}>{t('evaluation.pendingExperimentCancellations.refresh')}</Button>
      {cursor && <Button type="button" size="sm" variant="outline" onClick={() => setCursor(undefined)}>{t('evaluation.pendingExperimentCancellations.firstPage')}</Button>}
      {next && <Button type="button" size="sm" variant="outline" onClick={() => setCursor(next)}>{t('evaluation.pendingExperimentCancellations.nextPage')}</Button>}
    </div>
  </details>;
}
