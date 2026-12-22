'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { useI18n } from '@/i18n/provider';

export const insightSelectClass = 'rounded-md border border-border bg-background px-2 py-1.5 text-sm';

export function formatMetric(value: number | null, suffix = '', localeTag = 'zh-CN') {
  return value === null ? '—' : value.toLocaleString(localeTag, { maximumFractionDigits: 4 }) + suffix;
}

type ReadState<T> = { data: T; error?: never } | { data?: never; error: unknown };

export function useInsightRead<T>(read: (signal: AbortSignal) => Promise<T>, enabled = true, retainKey?: string):
  (ReadState<T> & { retained?: true }) | undefined {
  const [state, setState] = useState<{ read: typeof read; retainKey?: string; result: ReadState<T> }>();
  useEffect(() => {
    if (!enabled) return;
    const request = new AbortController();
    void read(request.signal).then(
      data => { if (!request.signal.aborted) setState({ read, retainKey, result: { data } }); },
      error => { if (!request.signal.aborted) setState({ read, retainKey, result: { error } }); },
    );
    return () => request.abort();
  }, [read, enabled, retainKey]);
  if (!enabled || !state) return undefined;
  if (state.read === read && state.retainKey === retainKey) return state.result;
  if (retainKey !== undefined && state.retainKey === retainKey && 'data' in state.result) return { ...state.result, retained: true };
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
