/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

'use client';

import { X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { useI18n } from '@/i18n/provider';

const prefix = 'evaluation.trajectoryBatchPicker.';

export function TrajectoryBatchDialog({ evaluators, busy, error, close, create }: {
  evaluators: readonly { id: string; name: string }[];
  busy: boolean;
  error: string;
  close(): void;
  create(title: string, description: string): void;
}) {
  const { t, localeTag } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState('');
  const [timestamp] = useState(() => new Intl.DateTimeFormat(localeTag, {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date()));
  const fallbackTitle = t(prefix + 'defaultName', { timestamp });
  useEffect(() => {
    const node = dialog.current;
    if (node && !node.open) node.showModal();
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !evaluators.length) return;
    const fields = new FormData(event.currentTarget);
    create(title.trim() || fallbackTitle, String(fields.get('description') ?? '').trim());
  }

  return <dialog ref={dialog} aria-labelledby={titleId} onClose={close} onCancel={event => {
    if (busy) event.preventDefault();
  }} className="fixed inset-x-0 top-[10vh] mx-auto max-h-[80vh] w-[calc(100%-2rem)] max-w-[580px] overflow-auto rounded-xl border border-border bg-card text-foreground shadow-xl backdrop:bg-black/45"
    onClick={event => {
      if (event.target === event.currentTarget && !busy) dialog.current?.close();
    }}>
    <div>
      <header className="flex items-center justify-between border-b border-border px-[18px] py-3">
        <h2 id={titleId} className="text-sm font-semibold">{t(prefix + 'newTask')}</h2>
        <Button type="button" size="icon" variant="ghost" className="size-7" aria-label={t('common.close')} disabled={busy}
          onClick={() => dialog.current?.close()}><X className="size-4" aria-hidden /></Button>
      </header>
      <form onSubmit={submit} className="space-y-4 p-[18px]">
        <label className="grid gap-1 text-xs font-semibold">{t(prefix + 'taskName')}
          <Input name="title" autoFocus maxLength={60} value={title} onChange={event => setTitle(event.target.value)}
            placeholder={t(prefix + 'defaultPlaceholder', { name: fallbackTitle })} disabled={busy} />
          <span className="font-normal text-foreground-muted">{t(prefix + 'nameHint', { count: title.length })}</span>
        </label>
        <label className="grid gap-1 text-xs font-semibold">{t(prefix + 'description')}
          <textarea name="description" rows={3} maxLength={500} disabled={busy} placeholder={t(prefix + 'descriptionPlaceholder')}
            className="min-h-16 w-full rounded-md border border-border bg-background px-3 py-2 text-sm font-normal" />
        </label>
        <div className="space-y-1.5 text-xs">
          <p className="font-semibold">{t('evaluation.trajectoryRunForm.evaluators')}</p>
          {evaluators.length ? <ul className="flex flex-wrap gap-1.5">
            {evaluators.map(({ id, name }) => <li key={id} className="rounded-full border border-primary-border bg-primary-subtle px-2 py-1 text-primary">{name}</li>)}
          </ul> : <p role="alert" className="rounded bg-error-subtle px-3 py-2 text-error">{t(prefix + 'needsEvaluator')}</p>}
          <p className="text-foreground-muted">{t(prefix + 'evaluatorHint')}</p>
        </div>
        {error && <p role="alert" className="text-sm text-error">{error}</p>}
        <footer className="flex justify-end gap-2 border-t border-border pt-3">
          <Button type="button" variant="outline" disabled={busy} onClick={() => dialog.current?.close()}>{t('common.cancel')}</Button>
          <Button type="submit" disabled={busy || !evaluators.length}>{busy ? t('evaluation.trajectoryRunForm.submitting') : t(prefix + 'createTask')}</Button>
        </footer>
      </form>
    </div>
  </dialog>;
}
