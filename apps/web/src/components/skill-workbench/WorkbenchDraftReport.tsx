'use client';

import { GitCompareArrows } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { InsightReadState, useInsightRead } from '@/components/evaluation/InsightReadState';
import { CandidateDiffPreview } from '@/components/optimization/CandidateDiffPreview';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/provider';
import { createSkillLibraryClient } from '@/lib/api/skill-library';
import type { OptimizationIteration } from '@/lib/api/skill-optimization-session';

const library = createSkillLibraryClient();

export function WorkbenchDraftReport({ projectId, name, version, selected, drafts, onSelect, onClose }: {
  projectId: string;
  name: string;
  version: number;
  selected: OptimizationIteration;
  drafts: OptimizationIteration[];
  onSelect(draftNumber: number): void;
  onClose(): void;
}) {
  const { t } = useI18n();
  const heading = useRef<HTMLHeadingElement>(null);
  const [revision, refresh] = useState(0);
  useEffect(() => heading.current?.focus(), []);
  const read = useCallback((signal: AbortSignal) => library.getVersion(projectId, name, version, signal, true),
    [projectId, name, version, revision]);
  const baseline = useInsightRead(read);
  const original = baseline?.data?.fileContents;
  const files = useMemo(() => {
    if (!original) return [];
    return [...new Set([...Object.keys(original), ...Object.keys(selected.files)])].sort().flatMap(path => {
      const before = Object.hasOwn(original, path) ? original[path] : undefined;
      const after = Object.hasOwn(selected.files, path) ? selected.files[path] : undefined;
      return before === after ? [] : [{ path, before, after }];
    });
  }, [original, selected.files]);
  const title = t('optimization.parity.optimizationReport');

  return <section aria-label={title} className="@container min-w-0 space-y-3">
    <div className="flex flex-wrap items-center gap-2">
      <GitCompareArrows className="size-4 shrink-0 text-primary" aria-hidden />
      <h3 ref={heading} tabIndex={-1} className="mr-auto text-sm font-semibold">{title}</h3>
      <Button type="button" size="sm" variant="outline" onClick={onClose}>{t('optimization.skillOptimizationSessions.closeReport')}</Button>
    </div>
    <div className="grid min-w-0 overflow-hidden rounded-lg border border-border bg-card @min-[580px]:grid-cols-[180px_minmax(0,1fr)]">
      <nav aria-label={t('optimization.skillOptimizationSessions.draftHistory')}
        className="space-y-1 border-b border-border bg-background-secondary p-2 @min-[580px]:border-r @min-[580px]:border-b-0">
        {drafts.map(draft => <button key={draft.draftNumber} type="button" aria-pressed={selected.draftNumber === draft.draftNumber}
          className="w-full rounded-md border border-transparent p-2 text-left text-xs hover:bg-card aria-pressed:border-primary aria-pressed:bg-card"
          onClick={() => onSelect(draft.draftNumber)}>
          <b>{t('optimization.skillOptimizationSessions.draft')}{draft.draftNumber}</b>
          <p className="mt-1 line-clamp-2 break-words text-foreground-muted">{draft.summary}</p>
        </button>)}
      </nav>
      <article className="min-w-0 space-y-3 p-3">
        <h4 className="text-sm font-semibold">v{version} → {t('optimization.skillOptimizationSessions.draft')}{selected.draftNumber}</h4>
        <p className="whitespace-pre-wrap break-words text-xs text-foreground-secondary">{selected.summary}</p>
        <InsightReadState state={baseline} loading={t('optimization.skillOptimization.loadingVersion')} />
        {baseline?.data && !original && <p role="alert" className="text-xs text-error">
          {t('skillWorkbench.skillWorkbench.couldNotLoadTheFilesForThisVersion')}
        </p>}
        {baseline?.error !== undefined && <Button type="button" size="sm" variant="outline" onClick={() => refresh(value => value + 1)}>
          {t('skillWorkbench.skillWorkbench.refreshProgress')}
        </Button>}
        {original && (files.length ? <CandidateDiffPreview key={selected.draftNumber} files={files} expanded />
          : <p className="text-xs text-foreground-muted">{t('optimization.parity.noFileChanges')}</p>)}
      </article>
    </div>
  </section>;
}
