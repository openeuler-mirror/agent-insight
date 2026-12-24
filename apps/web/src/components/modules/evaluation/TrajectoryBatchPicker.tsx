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

import Link from 'next/link';
import { Check, ChevronDown, ClipboardList } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import { createExperimentManagementApi } from '@/lib/api/modules/evaluation/experiment-management';
import type { TrajectoryRun } from '@/lib/api/modules/evaluation/trajectory-evaluation';
import { useEvaluationMutation } from './useEvaluationMutation';

const api = createExperimentManagementApi();
const prefix = 'evaluation.trajectoryBatchPicker.';

export function TrajectoryBatchPicker({ projectId, tasks, selected, loading, offset, nextOffset, select, page, create, deleted }: {
  projectId: string;
  tasks: readonly TrajectoryRun[];
  selected?: TrajectoryRun;
  loading: boolean;
  offset: number;
  nextOffset?: number | null;
  select(id: string): void;
  page(offset: number): void;
  create(): void;
  deleted(id: string): void;
}) {
  const { t, localeTag } = useI18n();
  const listId = useId();
  const host = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const mutation = useEvaluationMutation();
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !host.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  function remove(task: TrajectoryRun) {
    if (!window.confirm(t(prefix + (task.runningCount ? 'confirmStopDelete' : 'confirmDelete'), { name: task.taskTitle }))) return;
    void mutation.run('remove:' + task.runId, async signal => {
      await api.deleteExperiment(projectId, task.runId, signal);
      if (!signal.aborted) deleted(task.runId);
    });
  }

  return <div className="relative flex min-w-0 flex-wrap items-center gap-2" ref={host}
    onKeyDown={event => {
      if (open && event.key === 'Escape') { event.preventDefault(); close(); }
    }}>
    <Button type="button" size="sm" variant="outline" className="border-dashed border-primary-border bg-primary-subtle text-primary" onClick={() => {
      setOpen(false);
      create();
    }}>{t(prefix + 'newTask')}</Button>
    <button type="button" ref={trigger} aria-label={t(prefix + 'tasks')} aria-controls={listId} aria-expanded={open}
      onClick={() => { mutation.clearError(); setOpen(value => !value); }}
      className="inline-flex max-w-full min-w-0 items-center gap-2 rounded-md border border-primary-border bg-primary-subtle px-3 py-1.5 text-sm font-semibold text-primary hover:bg-primary-subtle/70">
      <ClipboardList className="size-4 shrink-0" aria-hidden />
      <span className="max-w-56 truncate">{selected?.taskTitle || t(prefix + 'chooseTask')}</span>
      <ChevronDown className={'size-3 shrink-0' + (open ? ' rotate-180' : '')} aria-hidden />
    </button>
    {selected && <Button asChild size="sm" variant="outline">
      <Link href={'/experiments/' + encodeURIComponent(selected.runId)} target="_blank" rel="noopener noreferrer">
        {t(prefix + 'details')}
      </Link>
    </Button>}
    {open && <div id={listId} aria-label={t(prefix + 'tasks')}
      className="absolute top-full left-0 z-30 mt-1 max-h-[340px] w-full min-w-0 overflow-auto rounded-lg border border-border bg-card p-1.5 text-foreground shadow-lg sm:max-w-[360px]">
      {tasks.length ? <ul className="space-y-0.5">
        {tasks.map(task => {
          const current = task.runId === selected?.runId;
          return <li key={task.runId} className={'grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-1 rounded-md' +
            (current ? ' bg-primary-subtle' : '')}>
            <button type="button" aria-current={current ? 'true' : undefined} onClick={() => { select(task.runId); close(); }}
              className="min-w-0 rounded-md px-3 py-2 text-left hover:bg-background-secondary">
              <span className="flex min-w-0 items-center gap-1.5 text-sm font-semibold">
                {current && <Check className="size-3.5 shrink-0 text-primary" aria-hidden />}
                <span className="truncate">{task.taskTitle || task.runId.slice(0, 8)}</span>
              </span>
              <span className="mt-0.5 block text-xs text-foreground-muted">
                {t(prefix + 'count', { total: task.traceCount, done: task.doneCount })}
                {task.runningCount > 0 && ' · ' + t(prefix + 'running', { count: task.runningCount })}
                {task.createdAt && ' · ' + new Date(task.createdAt).toLocaleDateString(localeTag)}
              </span>
            </button>
            <Button type="button" variant="ghost" size="sm" disabled={mutation.busy} onClick={() => remove(task)}>
              {task.runningCount ? t(prefix + 'stopDelete') : t('common.delete')}
            </Button>
          </li>;
        })}
      </ul> : <p role="status" className="p-2 text-sm text-foreground-muted">
        {t(loading ? 'evaluation.trajectoryEvaluation.loadingTrajectoryEvaluationBatches' : prefix + 'empty')}
      </p>}
      {(offset > 0 || nextOffset != null) && <div className="flex flex-wrap items-center gap-2 border-t border-border px-2 py-1">
        {offset > 0 && <Button type="button" size="sm" variant="ghost" disabled={loading} onClick={() => page(0)}>
          {t('evaluation.trajectoryEvaluation.firstPage')}
        </Button>}
        {nextOffset != null && <Button type="button" size="sm" variant="ghost" disabled={loading} onClick={() => page(nextOffset)}>
          {t('evaluation.trajectoryEvaluation.loadMoreBatches')}
        </Button>}
      </div>}
      {mutation.error && <p role="alert" className="px-2 py-1 text-xs text-error">{mutation.error}</p>}
    </div>}
  </div>;
}
