'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { FileJson, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { createUiError } from '@/i18n/client-message';
import { useI18n } from '@/i18n/provider';
import { createObservationClient, errorMessage, type TraceImportResult } from '@/lib/api/observation';

const api = createObservationClient();

type ImportFile = {
  id: number;
  file: File;
} & (
  { state: 'pending' | 'importing' } |
  { state: 'imported'; result: TraceImportResult } |
  { state: 'failed'; error: unknown }
);

export function TraceImportDialog({ projectId, onClose, onImported }: {
  projectId: string;
  onClose: () => void;
  onImported: (singleResult?: TraceImportResult) => void;
}) {
  const { t, localeTag } = useI18n();
  const [files, setFiles] = useState<ImportFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [pauseRequested, setPauseRequested] = useState(false);
  const lastFileId = useRef(0);
  const pause = useRef(false);
  const request = useRef<AbortController | null>(null);
  const pending = files.filter(item => item.state === 'pending');
  const failed = files.filter(item => item.state === 'failed');
  useEffect(() => () => request.current?.abort(), []);

  function selectFiles(incoming: FileList | null) {
    if (!incoming || request.current) return;
    const items = Array.from(incoming, file => ({ id: ++lastFileId.current, file, state: 'pending' as const }));
    setFiles(previous => [...previous, ...items]);
  }

  async function importFiles(queue: readonly ImportFile[]) {
    if (!queue.length || request.current) return;
    const controller = request.current = new AbortController();
    const queuedIds = new Set(queue.map(item => item.id));
    const openSingleResult = files.length === 1;
    pause.current = false;
    setPauseRequested(false);
    setBusy(true);
    setFiles(previous => previous.map(item => queuedIds.has(item.id) ? { id: item.id, file: item.file, state: 'pending' } : item));
    let imported: TraceImportResult | undefined;
    try {
      for (const { id, file } of queue) {
        if (controller.signal.aborted) return;
        if (pause.current) break;
        setFiles(previous => previous.map(item => item.id === id ? { id, file, state: 'importing' } : item));
        try {
          const content = await file.arrayBuffer().catch(() => {
            throw createUiError('observation.trace-workspace.import-file-unreadable', 'WEB_TRACE_IMPORT_FILE_READ');
          });
          if (controller.signal.aborted) return;
          const result = await api.importTrace(projectId, content, controller.signal);
          if (controller.signal.aborted) return;
          imported = result;
          setFiles(previous => previous.map(item => item.id === id ? { id, file, state: 'imported', result } : item));
        } catch (failure) {
          if (controller.signal.aborted) return;
          setFiles(previous => previous.map(item => item.id === id ? { id, file, state: 'failed', error: failure } : item));
        }
      }
      if (imported) onImported(openSingleResult ? imported : undefined);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function pauseImports() {
    pause.current = true;
    setPauseRequested(true);
  }

  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
    <section role="dialog" aria-modal="true" aria-labelledby="import-title" className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-lg border border-border bg-card p-6 shadow-xl">
      <div className="mb-4 flex items-center justify-between">
        <h2 id="import-title" className="text-lg font-semibold">{t('observation.trace-workspace.import-trace')}</h2>
        <Button variant="ghost" size="icon" aria-label={t('observation.trace-workspace.close-import')} disabled={busy} onClick={onClose}><X /></Button>
      </div>
      <p className="mb-5 text-sm text-foreground-muted">{t('observation.trace-workspace.choose-an-exported-json-trace-file-to-import')}{" "}
        <span className="font-mono text-foreground">{projectId}</span>
      </p>
      <label className="block rounded-lg border border-dashed border-border p-6"
        onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); selectFiles(event.dataTransfer.files); }}>
        <span className="mb-3 flex items-center gap-2 text-sm"><FileJson size={18} />{t('observation.trace-workspace.choose-json-file')}</span>
        <input type="file" accept=".json,application/json" multiple disabled={busy} className="w-full text-sm"
          onChange={event => { selectFiles(event.currentTarget.files); event.currentTarget.value = ''; }} />
      </label>
      {files.length > 0 && <ul className="mt-3 divide-y divide-border" aria-live="polite">
        {files.map(item => <li key={item.id} className="space-y-1 py-2 text-sm">
          <div className="flex items-baseline justify-between gap-2">
            <span className="min-w-0 break-all">{item.file.name} <span className="text-xs text-foreground-muted">
              · {item.file.size.toLocaleString(localeTag)}{" "}{t('observation.trace-workspace.bytes')}
            </span></span>
            {!busy && item.state !== 'imported' && <Button variant="ghost" size="sm" onClick={() => setFiles(previous => previous.filter(file => file.id !== item.id))}>
              {t('observation.trace-workspace.remove-import-file')}
            </Button>}
          </div>
          {item.state === 'importing' && <p role="status" className="text-foreground-muted">{t('observation.trace-workspace.importing')}</p>}
          {item.state === 'pending' && pauseRequested && <p className="text-foreground-muted">{t('observation.trace-workspace.file-import-paused')}</p>}
          {item.state === 'imported' && <p className="space-x-2">
            <span className="text-success">{t('observation.trace-workspace.file-imported')}</span>
            {!busy && <Link href={'/trace/' + encodeURIComponent(item.result.rootExecutionId)} onClick={onClose} className="text-primary hover:underline">
              {t('observation.trace-workspace.view-imported-trace')}
            </Link>}
          </p>}
          {item.state === 'failed' && <p role="alert" className="break-words text-error">
            {t('observation.trace-workspace.file-import-failed')}{" · "}{errorMessage(item.error)}
          </p>}
        </li>)}
      </ul>}
      {pauseRequested && pending.length > 0 && <p role="status" className="mt-3 text-sm text-foreground-muted">
        {t(busy ? 'observation.trace-workspace.import-pausing' : 'observation.trace-workspace.import-paused', { count: pending.length })}
      </p>}
      <div className="mt-6 flex flex-wrap justify-end gap-2">
        <Button variant="outline" disabled={busy} onClick={onClose}>{t('observation.trace-workspace.close-import')}</Button>
        {failed.length > 0 && <Button variant="outline" disabled={busy} onClick={() => void importFiles(failed)}>{t('observation.trace-workspace.retry-failed-imports')}</Button>}
        {busy && pending.length > 0 && <Button variant="outline" disabled={pauseRequested} onClick={pauseImports}>
          {t('observation.trace-workspace.pause-imports')}
        </Button>}
        <Button disabled={!pending.length || busy} onClick={() => void importFiles(pending)}>
          {t(busy ? 'observation.trace-workspace.importing' : pauseRequested ? 'observation.trace-workspace.resume-imports' : 'observation.trace-workspace.start-import')}
        </Button>
      </div>
    </section>
  </div>;
}
