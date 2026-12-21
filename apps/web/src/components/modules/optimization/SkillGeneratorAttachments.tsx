'use client';

import { useI18n } from '@/i18n/provider';
import { useCallback, useRef, useState, type ReactNode } from 'react';
import { Paperclip, Upload, X } from 'lucide-react';
import { InsightReadState, useInsightRead } from '@/components/shared/feedback/InsightReadState';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { createSkillWorkflowApi, type GeneratorAttachment } from '@/lib/api/modules/optimization/skill-workflows';
import type { ApiError } from '@/lib/shared/errors/api-request';

const api = createSkillWorkflowApi();

export function SkillGeneratorAttachments({ projectId, threadId, busy, act, children, workbenchToolbar }: {
  projectId: string;
  threadId: string;
  busy: boolean;
  act: (run: (signal: AbortSignal) => Promise<void>, refreshSession?: boolean) => Promise<void>;
  children: ReactNode;
  workbenchToolbar?: ReactNode;
}) {
  const { localeTag, t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const workbench = workbenchToolbar !== undefined;
  const [changedItems, setChangedItems] = useState<GeneratorAttachment[]>();
  const [rejections, setRejections] = useState<{ name: string; error: ApiError }[]>([]);
  const [error, setError] = useState<{ error: unknown }>();
  const [uploading, setUploading] = useState(false);
  const read = useCallback((signal: AbortSignal) => api.listAttachments(projectId, threadId, signal), [projectId, threadId]);
  const initial = useInsightRead(read);
  const items = changedItems ?? initial?.data?.items;

  function changeAttachments(run: (signal: AbortSignal) => Promise<void>) {
    void act(async signal => {
      setError(undefined);
      setRejections([]);
      try {
        await run(signal);
      } catch (error) {
        if (!signal.aborted) setError({ error });
      }
    }, false);
  }

  const picker = <Input ref={input} type="file" multiple disabled={busy} hidden
    className="hidden" onChange={event => {
      const files = Array.from(event.currentTarget.files ?? []);
      event.currentTarget.value = '';
      if (!files.length) return;
      changeAttachments(async signal => {
        setUploading(true);
        try {
          const result = await api.uploadAttachments(projectId, threadId, files, signal);
          if (signal.aborted) return;
          setChangedItems(result.items);
          setRejections(result.errors);
        } finally {
          if (!signal.aborted) setUploading(false);
        }
      });
    }} />;

  const status = <>
    {changedItems === undefined && <InsightReadState state={initial} loading={t('optimization.skillGeneratorAttachments.loadingAttachments')} />}
    {uploading && <p className="text-xs text-foreground-muted" role="status">{t('optimization.skillGeneratorAttachments.uploading')}</p>}
    {error && <InsightReadState state={error} loading="" />}
    {!!rejections.length && <ul role="alert" className="space-y-1 break-words text-sm text-error">
      {rejections.map(({ name, error }, index) => <li key={`${name}:${index}`}>
        {name} · {error.message} · {error.code}{' ' + t('optimization.skillCandidateRecords.errorId') + ' '}{error.error_id}{' ' + t('optimization.skillCandidateRecords.requestId') + ' '}{error.request_id}
      </li>)}
    </ul>}
  </>;

  const list = !!items?.length && <ul className="flex flex-wrap gap-1.5">{items.map(item => {
    const summary = item.size.toLocaleString(localeTag) + ' ' + t('optimization.skillGeneratorAttachments.bytes');
    return <li key={item.name} title={item.relPath + ' · ' + summary}
      className={workbench
        ? 'generator-reference-attachment inline-flex max-w-full items-center gap-1 rounded bg-background-secondary px-1.5 py-1 text-[10px] text-foreground-secondary'
        : 'generator-reference-attachment inline-flex max-w-full items-center gap-1 rounded-md border border-border bg-card px-1.5 py-0.5 text-xs'}>
      <Paperclip className="size-3 shrink-0 text-foreground-muted" aria-hidden />
      <span className={workbench ? 'min-w-0 max-w-44 truncate' : 'min-w-0 truncate'}>{item.name}</span>
      {!workbench && item.textRelPath && <span className="text-foreground-muted">txt</span>}
      <Button type="button" variant="ghost" size="icon" className={workbench ? 'size-4 shrink-0 hover:text-error' : 'size-5 shrink-0 hover:text-error'}
        aria-label={t('optimization.skillGeneratorAttachments.removeNamedAttachment', { name: item.name })}
        disabled={busy} onClick={() => {
          if (!workbench && !window.confirm(t('optimization.skillGeneratorAttachments.deleteReferenceAttachment', { name: item.name }))) return;
          changeAttachments(async signal => {
            const result = await api.removeAttachment(projectId, threadId, item.name, signal);
            if (!signal.aborted) setChangedItems(result.items);
          });
        }}><X className="size-3" aria-hidden /></Button>
    </li>;
  })}</ul>;

  const uploadLabel = t('optimization.skillGeneratorAttachments.uploadReferenceFiles');
  const upload = workbench
    ? <Button type="button" variant="outline" size="icon"
        className="size-7 shrink-0 rounded text-foreground-secondary" aria-label={uploadLabel} title={uploadLabel}
        disabled={busy} onClick={() => input.current?.click()}><Paperclip className="size-3.5" aria-hidden /></Button>
    : <Button type="button" variant="ghost" size="icon" className="size-8 shrink-0 text-foreground-muted"
        aria-label={uploadLabel} title={t('optimization.skillGeneratorAttachments.uploadTextLimit')}
        disabled={busy} onClick={() => input.current?.click()}><Upload className="size-4" aria-hidden /></Button>;
  const showAttachments = (changedItems === undefined && initial?.data === undefined) || uploading || error ||
    rejections.length > 0 || Boolean(items?.length);

  if (workbench) return <section aria-label={t('optimization.skillGeneratorAttachments.sessionAttachments')}
    className="rounded-lg border border-border bg-card p-2">
    {picker}
    {showAttachments && <div className="mb-2 space-y-1.5">{status}{list}</div>}
    {children}
    <div className="flex flex-wrap items-center gap-1.5">{upload}{workbenchToolbar}</div>
  </section>;

  return <div className="generator-composer">
    {picker}
    {showAttachments && <div className="space-y-1.5 px-2 pt-2">
      {status}
      {list}
    </div>}
    <div className="generator-composer-row">
      {upload}
      {children}
    </div>
  </div>;
}
