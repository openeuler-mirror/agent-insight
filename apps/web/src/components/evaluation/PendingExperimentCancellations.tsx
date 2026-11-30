'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { createEvaluationRequests } from '@/lib/api/evaluation-requests';
import type { PendingExperimentCancellation } from '@/lib/api/evaluation-requests';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { useI18n } from '@/i18n/provider';

const api = createEvaluationRequests();

export function PendingExperimentCancellations({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<PendingExperimentCancellation[]>();
  const [error, setError] = useState('');
  const [cursor, setCursor] = useState<string>();
  const [next, setNext] = useState<string>();
  const [revision, refresh] = useState(0);
  useEffect(() => {
    if (!open) return;
    const active = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const data = await api.pendingCancellations(projectId, cursor, active.signal);
        if (active.signal.aborted) return;
        setItems(data.items);
        setNext(data.nextCursor);
        setError('');
        timer = setTimeout(() => void load(), 5000);
      } catch (failure) { if (!active.signal.aborted) setError(errorMessage(failure)); }
    }
    void load();
    return () => { active.abort(); clearTimeout(timer); };
  }, [cursor, open, projectId, revision]);
  return <details className="mb-4 rounded-md border border-border p-3 text-sm" open={open}
    onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer font-medium">{t('evaluation.pendingExperimentCancellations.viewStoppingExperiments')}</summary>
    {!error && !items && <p role="status" className="mt-2 text-foreground-muted">{t('evaluation.pendingExperimentCancellations.loadingStopProgress')}</p>}
    {error && <p role="alert" className="mt-2 break-words text-error">{error}</p>}
    {items?.length === 0 && <p className="mt-2 text-foreground-muted">{t('evaluation.pendingExperimentCancellations.noExperimentsAreWaitingToStop')}</p>}
    <ul className="mt-2 space-y-1">{items?.map(item => <li key={item.id}>
      <Link href={'/experiments/' + encodeURIComponent(item.experimentId)} className="text-primary hover:underline">
        {item.experimentId}{item.caseId ? ' · ' + item.caseId : ''}
      </Link>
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
