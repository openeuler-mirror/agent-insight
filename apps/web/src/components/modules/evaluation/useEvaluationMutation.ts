'use client';

import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { safeUUID } from '@/lib/shared/client/safe-uuid';

export function useEvaluationMutation() {
  const pending = useRef<AbortController | null>(null);
  const key = useRef<{ action: string; id: string }>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => () => pending.current?.abort(), []);
  async function run(action: string, execute: (signal: AbortSignal, id: string) => Promise<void>) {
    if (pending.current) return;
    const request = new AbortController();
    pending.current = request;
    if (key.current?.action !== action) key.current = { action, id: safeUUID() };
    setBusy(true);
    setError('');
    try {
      await execute(request.signal, key.current.id);
      key.current = undefined;
    } catch (failure) {
      if (!request.signal.aborted) setError(errorMessage(failure));
    } finally {
      pending.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }
  function clearError() { setError(''); }
  return { run, busy, error, clearError };
}
