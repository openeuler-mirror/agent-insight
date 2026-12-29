import { useMemo, useState } from 'react';
import { diffSkillLines } from '@/lib/modules/optimization/skill-version-line-diff';
import { useI18n } from '@/i18n/provider';
import type { SkillCandidate } from '@/lib/api/modules/optimization/skill-candidates';
import { cn } from '@/lib/shared/utils';
import { alignCandidateDiff, candidateDiffFileStatus, numberCandidateDiff, type NumberedDiffLine } from './candidate-line-diff';
import { MonacoDiffEditor } from './MonacoDiffEditor';

type CandidateFile = NonNullable<SkillCandidate['diff']>[number];
type DiffMode = 'inline' | 'split';

const viewKeys = {
  inline: 'optimization.skillCandidateRecords.diffInline',
  split: 'optimization.skillCandidateRecords.diffSplit',
} as const;
const fileStatusKeys = {
  added: 'optimization.skillCandidateRecords.diffFileAdded',
  deleted: 'optimization.skillCandidateRecords.diffFileDeleted',
  modified: 'optimization.skillCandidateRecords.diffFileModified',
  changed: 'optimization.skillCandidateRecords.diffFileChanged',
} as const;
const lineAppearance = {
  context: { marker: '', style: 'text-foreground' },
  added: { marker: '+', style: 'bg-success-subtle text-success' },
  removed: { marker: '−', style: 'bg-error-subtle text-error' },
} as const;
const viewModes: DiffMode[] = ['inline', 'split'];
const lineNumberClass = 'w-9 shrink-0 select-none border-r border-border px-1 text-right text-foreground-muted';
const rowLimit = 4000;

export function CandidateDiffPreview({ files, expanded = false, editor = false }: { files: CandidateFile[]; expanded?: boolean; editor?: boolean }) {
  const { t } = useI18n();
  const [hasOpened, setHasOpened] = useState(false);
  if (expanded) return <CandidateDiffFiles files={files} expanded />;
  return <details className="space-y-2 text-sm" onToggle={event => {
    if (event.currentTarget.open) setHasOpened(true);
  }}>
    <summary className="cursor-pointer font-medium">{t('optimization.skillCandidateRecords.viewFileChanges')}</summary>
    {hasOpened && <CandidateDiffFiles files={files} expanded={editor} />}
  </details>;
}

function CandidateDiffFiles({ files, expanded = false }: { files: CandidateFile[]; expanded?: boolean }) {
  const { t, localeTag } = useI18n();
  const [requestedPath, chooseFile] = useState<string>();
  const [mode, setMode] = useState<DiffMode>('inline');
  const changes = useMemo(() => files.map(file => ({
    file,
    diff: diffSkillLines(file.before ?? '', file.after ?? ''),
  })), [files]);
  const selected = changes.find(({ file }) => file.path === requestedPath) ?? changes[0];
  if (!selected) return null;

  const status = candidateDiffFileStatus(selected.file.before, selected.file.after);
  const filesLabel = t('optimization.parity.changedFiles', { count: files.length.toLocaleString(localeTag) });
  const diff = selected.diff;
  const linePreview = diff ? <CandidateDiffLines key={selected.file.path} diff={diff} mode={mode} />
    : <CandidateDiffSources file={selected.file} />;
  const showEditor = expanded && diff && diff.lines.length <= rowLimit && (diff.added > 0 || diff.removed > 0);
  return <section className="@container overflow-hidden rounded-md border border-border bg-card">
    <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
      <h5 className="font-medium">{t('optimization.skillCandidateRecords.diffVersionTitle')}</h5>
      <span className="text-xs text-foreground-muted">{filesLabel}</span>
    </header>
    <div className={cn('grid min-w-0', expanded ? '@min-[500px]:grid-cols-[220px_minmax(0,1fr)]' :
      '@min-[500px]:grid-cols-[minmax(0,11rem)_minmax(0,1fr)]')}>
      <nav aria-label={filesLabel} className="max-h-40 overflow-auto border-b border-border bg-background-secondary p-2 @min-[500px]:max-h-[360px] @min-[500px]:border-r @min-[500px]:border-b-0">
        {changes.map(({ file, diff }) => <button key={file.path} type="button" title={file.path}
          data-candidate-diff-file={file.path} aria-pressed={file.path === selected.file.path} onClick={() => chooseFile(file.path)}
          className={cn('flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-2 text-left text-xs',
            file.path === selected.file.path ? 'bg-card text-foreground shadow-sm' : 'text-foreground-secondary hover:bg-card')}>
          <span className="min-w-0 flex-1 truncate">{file.path}</span>
          {diff && (diff.added > 0 || diff.removed > 0) && <span className="flex gap-1 font-mono tabular-nums"
            aria-label={t('skills.skillLibrary.diffLineCounts', { added: diff.added, removed: diff.removed })}>
            {diff.added > 0 && <span aria-hidden className="text-success">+{diff.added}</span>}
            {diff.removed > 0 && <span aria-hidden className="text-error">−{diff.removed}</span>}
          </span>}
        </button>)}
      </nav>
      <section className="min-w-0" aria-label={t('optimization.skillCandidateRecords.fileDiff', { path: selected.file.path })}>
        <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2 text-xs">
          <span className="min-w-0 grow break-all font-medium">{selected.file.path}</span>
          <span data-candidate-diff-status={status} className="rounded bg-background-secondary px-1.5 py-0.5 text-foreground-muted">
            {t(fileStatusKeys[status])}
          </span>
          {selected.diff && <div className="flex rounded-md border border-border p-0.5">
            {viewModes.map(view => <button key={view} type="button" data-candidate-diff-mode={view}
              aria-pressed={mode === view} onClick={() => setMode(view)} className={cn('rounded px-2 py-0.5',
                mode === view ? 'bg-primary-subtle text-primary' : 'text-foreground-muted hover:text-foreground')}>
              {t(viewKeys[view])}
            </button>)}
          </div>}
        </header>
        {showEditor ? <MonacoDiffEditor key={selected.file.path} path={selected.file.path}
          before={selected.file.before ?? ''} after={selected.file.after ?? ''} mode={mode} fallback={linePreview} /> : linePreview}
      </section>
    </div>
  </section>;
}

function CandidateDiffLines({ diff, mode }: { diff: NonNullable<ReturnType<typeof diffSkillLines>>; mode: DiffMode }) {
  const { t } = useI18n();
  const lines = useMemo(() => numberCandidateDiff(diff.lines), [diff.lines]);
  const aligned = useMemo(() => mode === 'split' ? alignCandidateDiff(lines) : [], [lines, mode]);
  const limited = (mode === 'split' ? aligned.length : lines.length) > rowLimit;
  const before = t('optimization.skillCandidateRecords.before');
  const after = t('optimization.skillCandidateRecords.after');
  if (!diff.added && !diff.removed) return <p className="p-3 text-xs text-foreground-muted">{t('optimization.parity.noFileChanges')}</p>;

  return <>
    {mode === 'inline' ? <div className="max-h-[324px] overflow-auto font-mono text-xs leading-5">
      <div className="sr-only">{before} → {after}</div>
      {(limited ? lines.filter(line => line.kind !== 'context').slice(0, rowLimit) : lines).map((line, index) =>
        <div key={index} data-candidate-line-kind={line.kind} data-candidate-before-line={line.beforeNumber}
          data-candidate-after-line={line.afterNumber} className={cn('flex', lineAppearance[line.kind].style)}>
          <span aria-hidden className={lineNumberClass}>{line.beforeNumber}</span>
          <span aria-hidden className={lineNumberClass}>{line.afterNumber}</span>
          <CandidateLineText line={line} />
        </div>)}
    </div> : <div className="max-h-[324px] overflow-auto font-mono text-xs leading-5">
      <div className="sticky top-0 grid grid-cols-2 divide-x divide-border border-b border-border bg-background-secondary font-sans text-foreground-muted">
        <span className="px-2 py-1">{before}</span>
        <span className="px-2 py-1">{after}</span>
      </div>
      {(limited ? aligned.filter(row => row.before?.kind !== 'context').slice(0, rowLimit) : aligned).map((row, index) =>
        <div key={index} data-candidate-diff-row="" className="grid grid-cols-2 divide-x divide-border">
          <div data-candidate-side="before" data-candidate-before-line={row.before?.beforeNumber}
            className={cn('flex min-w-0', row.before && lineAppearance[row.before.kind].style)}>
            <span aria-hidden className={lineNumberClass}>{row.before?.beforeNumber}</span>
            {row.before && <CandidateLineText line={row.before} />}
          </div>
          <div data-candidate-side="after" data-candidate-after-line={row.after?.afterNumber}
            className={cn('flex min-w-0', row.after && lineAppearance[row.after.kind].style)}>
            <span aria-hidden className={lineNumberClass}>{row.after?.afterNumber}</span>
            {row.after && <CandidateLineText line={row.after} />}
          </div>
        </div>)}
    </div>}
    {limited && <p className="border-t border-border px-3 py-2 text-xs text-foreground-muted">{t('skills.skillLibrary.diffPreviewLimited')}</p>}
  </>;
}

function CandidateLineText({ line }: { line: NumberedDiffLine }) {
  return <>
    <span className="w-4 shrink-0 select-none text-center">{lineAppearance[line.kind].marker}</span>
    <span className="min-w-0 whitespace-pre-wrap pr-2 [overflow-wrap:anywhere]">{line.text || ' '}</span>
  </>;
}

function CandidateDiffSources({ file }: { file: CandidateFile }) {
  const { t } = useI18n();
  const sides = [
    { key: 'before', text: file.before },
    { key: 'after', text: file.after },
  ] as const;
  return <>
    <p className="px-3 py-2 text-xs text-foreground-muted">{t('skills.skillLibrary.diffLargeFile')}</p>
    <div className="grid grid-cols-2 divide-x divide-border border-t border-border">
      {sides.map(({ key, text }) => <section key={key} className="min-w-0">
        <h6 className="border-b border-border bg-background-secondary px-2 py-1 text-xs text-foreground-muted">{t(`optimization.skillCandidateRecords.${key}`)}</h6>
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap p-2 text-xs [overflow-wrap:anywhere]">{text ?? '—'}</pre>
      </section>)}
    </div>
  </>;
}
