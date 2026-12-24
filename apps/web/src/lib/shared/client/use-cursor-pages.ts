'use client';

import { useEffect, useRef, useState } from 'react';

type Result<T> = { value: T } | { error: unknown };
type Page<T> = { items: T[]; nextCursor?: string; total?: number };

export function useCursorPages<T>(read: (signal: AbortSignal, cursor?: string) => Promise<Page<T>>, keyOf: (item: T) => string) {
  const [snapshot, setSnapshot] = useState<{
    read: typeof read;
    result: Result<Page<T>>;
    loading?: boolean;
    pageError?: { details: unknown };
  }>();
  const current = snapshot?.read === read ? snapshot : undefined;
  const result = current?.result;
  const nextRequest = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void read(controller.signal).then(
      value => { if (!controller.signal.aborted) setSnapshot({ read, result: { value } }); },
      error => { if (!controller.signal.aborted) setSnapshot({ read, result: { error } }); },
    );
    return () => {
      controller.abort();
      nextRequest.current?.abort();
      nextRequest.current = null;
    };
  }, [read]);

  async function loadMore() {
    if (!current || 'error' in current.result || !current.result.value.nextCursor || nextRequest.current) return;
    const controller = new AbortController();
    nextRequest.current = controller;
    setSnapshot({ ...current, loading: true, pageError: undefined });
    const { items, nextCursor, total } = current.result.value;
    try {
      const page = await read(controller.signal, nextCursor);
      if (controller.signal.aborted) return;
      const seen = new Set(items.map(keyOf));
      const appended = page.items.filter(item => {
        const key = keyOf(item);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      setSnapshot({ read, result: { value: { ...page, total: page.total ?? total, items: [...items, ...appended] } } });
    } catch (details) {
      if (!controller.signal.aborted) setSnapshot({ ...current, loading: false, pageError: { details } });
    } finally {
      if (nextRequest.current === controller) nextRequest.current = null;
    }
  }

  const page = result && 'value' in result ? result.value : undefined;
  return { result, page, loading: current?.loading ?? false, pageError: current?.pageError, loadMore };
}
