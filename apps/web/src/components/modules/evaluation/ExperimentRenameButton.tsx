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

import { Pencil } from 'lucide-react';
import { useId, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import { createExperimentManagementApi } from '@/lib/api/modules/evaluation/experiment-management';
import { isNativeBenchmarkExperiment } from '@/lib/modules/evaluation/harbor-report';
import { useEvaluationMutation } from './useEvaluationMutation';

const api = createExperimentManagementApi();

export function ExperimentRenameButton({ experimentId, projectId, name, onRenamed, showLabel = false, disabled = false }: {
  experimentId: string;
  projectId: string;
  name: string;
  onRenamed: (name: string) => void;
  showLabel?: boolean;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const maxNameLength = isNativeBenchmarkExperiment(experimentId) ? 120 : 100;
  const inputId = useId();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState('');
  const mutation = useEvaluationMutation();

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextName = draft.trim();
    if (!nextName || nextName.length > maxNameLength) return;
    if (nextName === name) { dialog.current?.close(); return; }
    void mutation.run('rename', async signal => {
      const result = await api.renameExperiment(projectId, experimentId, nextName, signal);
      if (!signal.aborted) {
        onRenamed(result.name);
        dialog.current?.close();
      }
    });
  }

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size={showLabel ? 'sm' : 'icon'}
        className={showLabel ? 'text-foreground-secondary' : 'size-6 text-foreground-muted'}
        aria-label={t('evaluation.experimentList.rename')}
        title={t('evaluation.experimentList.rename')}
        disabled={disabled}
        onClick={event => {
          event.stopPropagation();
          mutation.clearError();
          setDraft(name);
          dialog.current?.showModal();
        }}
      >
        <Pencil className="size-3.5" aria-hidden />
        {showLabel && t('evaluation.experimentList.rename')}
      </Button>
      <dialog ref={dialog} aria-labelledby={titleId}
        className="fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-md rounded-lg border border-border bg-card p-6 text-foreground shadow-xl backdrop:bg-black/50"
        onClick={event => event.stopPropagation()}
        onCancel={event => { if (mutation.busy) event.preventDefault(); }}>
        <h2 id={titleId} className="mb-4 text-lg font-semibold">{t('evaluation.experimentList.rename')}</h2>
        <form onSubmit={save} className="space-y-4">
          <div className="space-y-2">
            <label htmlFor={inputId} className="text-sm text-foreground-secondary">{t('evaluation.experimentManagement.experimentName')}</label>
            <input
              id={inputId}
              autoFocus
              required
              value={draft}
              disabled={mutation.busy}
              maxLength={maxNameLength}
              onChange={event => setDraft(event.target.value)}
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            />
            <p className="text-xs text-foreground-muted">{draft.length}/{maxNameLength}</p>
            {mutation.error && <p role="alert" className="break-words text-xs text-error">{mutation.error}</p>}
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={mutation.busy} onClick={() => dialog.current?.close()}>{t('common.cancel')}</Button>
            <Button type="submit" disabled={mutation.busy || !draft.trim()}>
              {mutation.busy ? t('evaluation.datasetWorkspace.saving') : t('common.save')}
            </Button>
          </div>
        </form>
      </dialog>
    </>
  );
}
