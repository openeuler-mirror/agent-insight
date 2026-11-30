'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { useI18n } from '@/i18n/provider';

export const insightSelectClass = 'rounded-md border border-border bg-background px-2 py-1.5 text-sm';

export function formatMetric(value: number | null, suffix = '', localeTag = 'zh-CN') {
  return value === null ? '—' : value.toLocaleString(localeTag, { maximumFractionDigits: 4 }) + suffix;
}

type ReadState<T> = { data: T; error?: never } | { data?: never; error: unknown };

export function useInsightRead<T>(read: (signal: AbortSignal) => Promise<T>, enabled = true) {
  const [state, setState] = useState<{ read: typeof read; result: ReadState<T> }>();
  useEffect(() => {
    if (!enabled) return;
    const request = new AbortController();
    void read(request.signal).then(
      data => { if (!request.signal.aborted) setState({ read, result: { data } }); },
      error => { if (!request.signal.aborted) setState({ read, result: { error } }); },
    );
    return () => request.abort();
  }, [read, enabled]);
  return enabled && state?.read === read ? state.result : undefined;
}

export function InsightReadState({ state, loading }: { state: ReadState<unknown> | undefined; loading: string }) {
  const { t } = useI18n();
  if (!state) return <p role="status" className="text-sm text-foreground-muted">{loading}</p>;
  if ('error' in state) return (
    <div role="alert" className="mb-3 space-y-2 rounded-md border border-border p-4">
      <p className="break-words text-sm text-error">{errorMessage(state.error)}</p>
      {state.error instanceof ApiRequestError && state.error.status === 401 &&
        <Link href="/login" className="text-sm text-primary hover:underline">{t('evaluation.insightReadState.connectToProject')}</Link>}
    </div>
  );
  return null;
}
