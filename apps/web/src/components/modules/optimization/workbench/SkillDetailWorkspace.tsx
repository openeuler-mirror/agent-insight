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

import { Download, FileText, FolderOpen } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useI18n } from '@/i18n/provider';
import { downloadBlob } from '@/lib/shared/client/download-blob';
import { cn } from '@/lib/shared/utils';

export function SkillDetailWorkspace({ files, actions }: {
  files: Record<string, string>;
  actions?: ReactNode;
}) {
  const { t } = useI18n();
  const paths = useMemo(() => Object.keys(files).sort((left, right) => {
    if (left === right) return 0;
    if (left === 'SKILL.md') return -1;
    if (right === 'SKILL.md') return 1;
    return left.localeCompare(right);
  }), [files]);
  const [selectedPath, setSelectedPath] = useState(paths[0] ?? '');
  const selected = Object.hasOwn(files, selectedPath) ? selectedPath : paths[0];

  useEffect(() => {
    setSelectedPath(current => Object.hasOwn(files, current) ? current : paths[0] ?? '');
  }, [files, paths]);

  function downloadFile() {
    if (!selected) return;
    const file = new Blob([files[selected]], { type: 'text/plain;charset=utf-8' });
    downloadBlob(file, selected.split('/').at(-1) || 'file');
  }

  return <section className="flex min-h-0 min-w-0 flex-1 overflow-hidden" aria-label={t('skillWorkbench.skillWorkbench.sessionFiles')}>
    <aside className="w-[min(40%,240px)] shrink-0 overflow-y-auto overscroll-contain border-r border-border bg-card p-3">
      <div className="mb-2 flex items-center gap-2 px-2 text-[11px] font-medium text-foreground-muted">
        <FolderOpen className="size-3.5 shrink-0" aria-hidden />{t('optimization.parity.snapshotFiles', { count: paths.length })}
      </div>
      <div className="space-y-0.5">
        {paths.map(path => <button
          type="button"
          key={path}
          onClick={() => setSelectedPath(path)}
          aria-pressed={path === selected}
          title={path}
          className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs',
            path === selected ? 'bg-primary-subtle text-primary' : 'text-foreground-secondary hover:bg-background-secondary')}
        >
          <FileText className="size-3.5 shrink-0" aria-hidden /><span className="truncate">{path}</span>
        </button>)}
      </div>
    </aside>

    <div className="flex min-w-0 flex-1 flex-col">
      <header className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b border-border bg-card px-4 py-1.5">
        <span className="min-w-0 grow truncate text-xs font-medium text-foreground" title={selected}>
          {selected || t('optimization.parity.noFiles')}
        </span>
        {actions}
        <button type="button"
          disabled={!selected}
          onClick={downloadFile}
          className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-border px-2 text-[11px] text-foreground-secondary hover:bg-background-secondary disabled:opacity-40"
        >
          <Download className="size-3.5" aria-hidden />{t('skillWorkbench.copilot.downloadCurrentFile')}
        </button>
      </header>
      <pre tabIndex={selected ? 0 : undefined} aria-label={selected}
        className="min-h-0 flex-1 overflow-auto overscroll-contain bg-background p-5 font-mono text-xs leading-6 whitespace-pre text-foreground-secondary">
        {selected ? files[selected] : t('skillWorkbench.skillWorkbench.thisSessionHasNoSavedFiles')}
      </pre>
    </div>
  </section>;
}
