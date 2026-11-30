'use client';

import { useI18n } from '@/i18n/provider';
import { useCallback, useId, useState } from 'react';
import { InsightReadState, useInsightRead } from '@/components/evaluation/InsightReadState';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { createSkillWorkflowApi, type GeneratorAttachment } from '@/lib/api/skill-workflows';
import type { ApiError } from '@/lib/api/observation';

const api = createSkillWorkflowApi();

export function SkillGeneratorAttachments({ projectId, threadId, busy, act }: {
  projectId: string;
  threadId: string;
  busy: boolean;
  act: (run: (signal: AbortSignal) => Promise<void>, refreshSession?: boolean) => Promise<void>;
}) {
  const { localeTag, t } = useI18n();
  const inputId = useId();
  const [changedItems, setChangedItems] = useState<GeneratorAttachment[]>();
  const [rejections, setRejections] = useState<{ name: string; error: ApiError }[]>([]);
  const read = useCallback((signal: AbortSignal) => api.listAttachments(projectId, threadId, signal), [projectId, threadId]);
  const initial = useInsightRead(read);
  const items = changedItems ?? initial?.data?.items;

  return <section className="space-y-2 rounded-md border border-border p-3" aria-label={t('optimization.skillGeneratorAttachments.sessionAttachments')}>
    <label className="grid gap-1 text-sm font-medium" htmlFor={inputId}>{t('optimization.skillGeneratorAttachments.referenceAttachments')}</label>
    <Input id={inputId} type="file" multiple disabled={busy} onChange={event => {
      const files = Array.from(event.currentTarget.files ?? []);
      event.currentTarget.value = '';
      if (!files.length) return;
      setRejections([]);
      void act(async signal => {
        const result = await api.uploadAttachments(projectId, threadId, files, signal);
        if (!signal.aborted) {
          setChangedItems(result.items);
          setRejections(result.errors);
        }
      }, false);
    }} />
    {changedItems === undefined && <InsightReadState state={initial} loading={t('optimization.skillGeneratorAttachments.loadingAttachments')} />}
    {items?.length === 0 && <p className="text-sm text-foreground-muted">{t('optimization.skillGeneratorAttachments.thisSessionHasNoAttachments')}</p>}
    {items?.length ? <ul className="space-y-2">{items.map(item => <li key={item.name}
      className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <span className="min-w-0 break-words">{item.name} · {item.size.toLocaleString(localeTag)}{' ' + t('optimization.skillGeneratorAttachments.bytes')}</span>
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => {
        if (!window.confirm(t('optimization.skillGeneratorAttachments.deleteReferenceAttachment', { name: item.name }))) return;
        setRejections([]);
        void act(async signal => {
          const result = await api.removeAttachment(projectId, threadId, item.name, signal);
          if (!signal.aborted) setChangedItems(result.items);
        }, false);
      }}>{t('optimization.skillGeneratorAttachments.deleteAttachment')}</Button>
    </li>)}</ul> : null}
    {!!rejections.length && <ul role="alert" className="space-y-1 break-words text-sm text-error">
      {rejections.map(({ name, error }, index) => <li key={`${name}:${index}`}>
        {name} · {error.message} · {error.code}{' ' + t('optimization.skillCandidateRecords.errorId') + ' '}{error.error_id}{' ' + t('optimization.skillCandidateRecords.requestId') + ' '}{error.request_id}
      </li>)}
    </ul>}
  </section>;
}
