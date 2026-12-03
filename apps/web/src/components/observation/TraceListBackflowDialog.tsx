'use client';

import { useEffect, useMemo, useRef } from 'react';
import { TraceDatasetBackflow } from '@/components/evaluation/TraceDatasetBackflow';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/provider';

export function TraceListBackflowDialog({ projectId, selection, onClose, onSaved }: {
  projectId: string; selection: readonly string[]; onClose(): void; onSaved(): void;
}) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const sources = useMemo(() => selection.map(id => {
    const [traceId, spanId] = id.split(':');
    return { traceId, ...(spanId && { spanId }) };
  }), [selection]);
  useEffect(() => { dialog.current?.showModal(); }, []);

  return <dialog ref={dialog} onClose={onClose} aria-labelledby="trace-list-backflow-title"
    className="fixed inset-0 m-auto max-h-[90vh] w-[calc(100%-2rem)] max-w-3xl overflow-y-auto rounded-lg border border-border bg-card p-5 text-foreground shadow-xl backdrop:bg-black/50">
    <div className="mb-4 flex items-start justify-between gap-3">
      <h2 id="trace-list-backflow-title" className="text-base font-semibold">{t('tracePage.addToDataset')}</h2>
      <Button type="button" size="sm" variant="ghost" onClick={() => dialog.current?.close()}>{t('common.close')}</Button>
    </div>
    <TraceDatasetBackflow projectId={projectId} sources={sources} presentation="dialog" onSaved={onSaved} />
  </dialog>;
}
