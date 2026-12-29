'use client';

import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { InsightReadState, insightSelectClass, useInsightRead } from '@/components/shared/feedback/InsightReadState';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import type { OptimizationSkill, SkillVersionStatistics, SkillVersionSummary } from '@/lib/api/modules/optimization/optimization';
import { createSkillLibraryClient } from '@/lib/api/modules/optimization/skill-library';
import { cn } from '@/lib/shared/utils';
import {
  canActivateCatalogVersion, compareSkillVersions, formatSkillVersionDate, optimizationVerificationLabel, skillCatalogVersionLabel, skillVersionFileChange, toggleSkillVersionSelection,
} from '../../../../lib/modules/optimization/skill-catalog-versions';
import { diffSkillLines } from '../../../../lib/modules/optimization/skill-version-line-diff';
import { CatalogVersionHealth, CatalogVersionQualityComparison, useCatalogVersionEvaluations } from './SkillCatalogVersionQuality';

const api = createSkillLibraryClient();
const rowLimit = 4000;
const diffRows = {
  context: { marker: ' ', color: 'text-foreground' },
  added: { marker: '+', color: 'bg-success-subtle text-success' },
  removed: { marker: '−', color: 'bg-error-subtle text-error' },
} as const;
const fileStateLabels = {
  added: 'optimization.skillCandidateRecords.diffFileAdded',
  deleted: 'optimization.skillCandidateRecords.diffFileDeleted',
} as const;

function fileContent(snapshot: Record<string, string> | undefined, path: string) {
  return snapshot && Object.hasOwn(snapshot, path) ? snapshot[path] : undefined;
}

function relativeVersionTime(date: Date, value: string, locale: string, justNow: string) {
  const elapsed = Math.floor((Date.now() - date.getTime()) / 1_000);
  if (elapsed < 0 || elapsed >= 7 * 86_400) return formatSkillVersionDate(value, locale);
  if (elapsed < 60) return justNow;
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  if (elapsed < 3_600) return relative.format(-Math.floor(elapsed / 60), 'minute');
  if (elapsed < 86_400) return relative.format(-Math.floor(elapsed / 3_600), 'hour');
  const days = Math.floor(elapsed / 86_400);
  const dateLabel = relative.format(-days, 'day');
  return days === 1 ? dateLabel + ' ' + date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : dateLabel;
}

export function SkillCatalogVersionComparison({ projectId, skill, selected, select, statistics, busy, activate, remove, children }: {
  projectId: string;
  skill: OptimizationSkill;
  selected: number;
  select: (version: number) => void;
  statistics?: readonly SkillVersionStatistics[];
  busy: boolean;
  activate: (version: number) => void;
  remove: (version: number) => void;
  children: ReactNode;
}) {
  const { t, localeTag } = useI18n();
  const [mode, setMode] = useState<'list' | 'choose' | 'diff'>('list');
  const [choices, setChoices] = useState<number[]>([]);
  const versions = skill.versions.slice().sort((left, right) => right.version - left.version);
  const summaries = useCatalogVersionEvaluations(projectId, skill.name, versions.map(row => row.version).filter(Number.isSafeInteger).join(','));
  const usage = new Map(statistics?.map(row => [row.version, row.usage]));
  const available = (version: number) => versions.some(row => row.version === version);
  const checked = choices.filter(available);
  const pair = compareSkillVersions(checked);
  const choose = mode !== 'list';

  if (mode === 'diff' && pair) {
    const before = versions.find(row => row.version === pair[0])!;
    const after = versions.find(row => row.version === pair[1])!;
    return <section className="space-y-4 rounded-md border border-border p-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" size="sm" onClick={() => setMode('choose')}>{t('skills.skillLibrary.compareBack')}</Button>
        <h3 className="font-mono font-semibold">{skillCatalogVersionLabel(before)} ↔ {skillCatalogVersionLabel(after)}</h3>
      </div>
      <SkillVersionFilesComparison key={pair.join(':')} projectId={projectId} name={skill.name} before={before} after={after}
        metrics={<CatalogVersionQualityComparison
          before={{ version: before.version, summary: summaries.get(before.version), usage: usage.get(before.version) }}
          after={{ version: after.version, summary: summaries.get(after.version), usage: usage.get(after.version) }} />} />
      {skill.canManage && after.version !== skill.activeVersion && <Button type="button" size="sm"
        disabled={busy || !canActivateCatalogVersion(skill, after.version)} onClick={() => activate(after.version)}>
        {t('skills.skillLibraryActions.activateThisVersion')} · {skillCatalogVersionLabel(after)}
      </Button>}
    </section>;
  }

  return <>
    <section className="space-y-3 rounded-md border border-border p-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 className="font-medium">{t('optimization.parity.versionHistory')}</h3>
          <p className="text-xs text-foreground-muted" aria-live="polite">
            {t(choose ? 'skills.skillLibrary.compareSelection' : 'skills.skillLibrary.versionCount',
              { count: choose ? checked.length : versions.length })}
          </p>
        </div>
        {choose ? <div className="flex gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => { setChoices([]); setMode('list'); }}>{t('common.cancel')}</Button>
          <Button type="button" size="sm" disabled={!pair} onClick={() => setMode('diff')}>{t('skills.skillLibrary.compareStart')}</Button>
        </div> : <Button type="button" variant="outline" size="sm" disabled={versions.length < 2} onClick={() => { setChoices([]); setMode('choose'); }}>
          {t('skills.skillLibrary.compareChanges')}
        </Button>}
      </div>
      <ol>
        {versions.map((row, index) => {
          const active = row.version === skill.activeVersion;
          const current = row.version === selected;
          const picked = checked.includes(row.version);
          const label = skillCatalogVersionLabel(row);
          const verification = optimizationVerificationLabel(row);
          const summary = summaries.get(row.version);
          const recentCalls = usage.get(row.version)?.calls7d;
          const publishedAt = new Date(row.createdAt);
          const timestamp = Number.isFinite(publishedAt.getTime()) ? publishedAt.toLocaleString(localeTag) : undefined;
          const evaluationLabel = summary === null ? t('skills.skillLibrary.versionNotEvaluated')
            : summary?.status === 'completed' ? t('skills.skillLibrary.evaluated')
              : summary?.status === 'failed' ? t('skills.skillCatalogVersionComparison.evaluationFailed') : undefined;
          const details = <>
            <span className="flex flex-wrap items-center gap-2 text-sm">
              <strong className="font-mono text-base">{label}</strong>
              {active && <span className="rounded-full bg-success-subtle px-2 py-0.5 text-xs text-success">{t('skills.skillLibrary.activeVersionLabel')}</span>}
              {!active && current && <span className="rounded-full bg-background-secondary px-2 py-0.5 text-xs text-primary">{t('skills.skillLibrary.viewingVersion')}</span>}
              <CatalogVersionHealth summary={summary} />
              {verification && <span className="rounded-full bg-background-secondary px-2 py-0.5 text-xs text-foreground-secondary">
                {t('optimization.experiments.verificationBadge', { status:t(verification) })}
              </span>}
            </span>
            <span className={cn('block whitespace-pre-wrap break-words text-sm', !row.changeLog && 'text-foreground-muted')}>
              {row.changeLog || t('skills.skillLibrary.noChangeLog')}
            </span>
            <span className="flex flex-wrap items-center gap-2 text-[11px] text-foreground-muted">
              {timestamp ? <time dateTime={row.createdAt} title={timestamp}>
                {relativeVersionTime(publishedAt, row.createdAt, localeTag, t('tracePage.justNow'))}
              </time> : <span>—</span>}
              {evaluationLabel && <><span aria-hidden>·</span><span>{evaluationLabel}</span></>}
              {recentCalls !== undefined && recentCalls > 0 && <><span aria-hidden>·</span>
                <span>{t('skills.skillLibrary.versionCalls7d', { count: recentCalls.toLocaleString(localeTag) })}</span>
              </>}
            </span>
          </>;
          return <li key={row.version} data-skill-version={row.version} data-active={active} className="flex gap-2">
            <span aria-hidden className="flex w-4 shrink-0 flex-col items-center">
              <span className={cn('h-4 w-px bg-border', index === 0 && 'invisible')} />
              <span className={cn('size-2.5 rounded-full border border-border bg-card', active && 'border-success bg-success', !active && current && 'border-primary bg-primary')} />
              <span className={cn('w-px flex-1 bg-border', index === versions.length - 1 && 'invisible')} />
            </span>
            <div className={cn('mb-2 min-w-0 flex-1 overflow-hidden rounded-lg border border-border bg-card',
              (choose ? picked : current) && 'border-primary')}>
              {choose ? <label className="flex cursor-pointer items-start gap-3 px-3 py-2 hover:bg-background-secondary">
                <input type="checkbox" className="mt-1 accent-primary" checked={picked}
                  aria-label={t('skills.skillLibrary.compareSelectVersion', { version: label })}
                  onChange={() => setChoices(prior => toggleSkillVersionSelection(prior.filter(available), row.version))} />
                <span className="min-w-0 flex-1 space-y-1">{details}</span>
              </label> : <button type="button" aria-current={current ? 'true' : undefined} onClick={() => select(row.version)}
                className="block w-full space-y-1 px-3 py-2 text-left hover:bg-background-secondary">
                {details}
              </button>}
              {!choose && skill.canManage && !active && <div className="flex gap-2 border-t border-border px-3 py-2">
                <Button type="button" variant="outline" size="sm" disabled={busy || !canActivateCatalogVersion(skill, row.version)}
                  onClick={() => activate(row.version)}>{t('skills.skillLibraryActions.activateThisVersion')}</Button>
                <Button type="button" variant="outline" size="sm" className="text-error" disabled={busy}
                  onClick={() => remove(row.version)}>{t('skills.skillLibraryActions.deleteThisVersion')}</Button>
              </div>}
            </div>
          </li>;
        })}
      </ol>
    </section>
    {!choose && children}
  </>;
}

function SkillVersionFilesComparison({ projectId, name, before, after, metrics }: {
  projectId: string;
  name: string;
  before: SkillVersionSummary;
  after: SkillVersionSummary;
  metrics: ReactNode;
}) {
  const { t, localeTag } = useI18n();
  const [fileChoice, chooseFile] = useState<string>();
  const beforeVersion = before.version;
  const afterVersion = after.version;
  const read = useCallback((signal: AbortSignal) => Promise.all([
    api.getVersion(projectId, name, beforeVersion, signal, true),
    api.getVersion(projectId, name, afterVersion, signal, true),
  ]), [projectId, name, beforeVersion, afterVersion]);
  const result = useInsightRead(read);
  const baseline = result?.data?.[0].fileContents;
  const candidate = result?.data?.[1].fileContents;
  const paths = [...new Set([...Object.keys(baseline ?? {}), ...Object.keys(candidate ?? {})])].sort();
  const fileChange = (path: string) => skillVersionFileChange(fileContent(baseline, path), fileContent(candidate, path));
  const added = paths.filter(path => fileChange(path) === 'added');
  const deleted = paths.filter(path => fileChange(path) === 'deleted');
  const changed = paths.filter(path => fileChange(path) !== 'unchanged');
  const initialFile = paths.includes('SKILL.md') ? 'SKILL.md' : changed[0] ?? paths[0];
  const file = fileChoice && paths.includes(fileChoice) ? fileChoice : initialFile;
  const beforeLabel = t('optimization.skillCandidateRecords.before');
  const afterLabel = t('optimization.skillCandidateRecords.after');
  const sides = [
    { label: beforeLabel, version: before },
    { label: afterLabel, version: after },
  ];

  return <div className="space-y-3">
    <section className="overflow-hidden rounded-md border border-border bg-card">
      <h4 className="border-b border-border px-3 py-2 text-sm font-medium">{t('skills.skillLibrary.compareMetadata')}</h4>
      <table className="w-full table-fixed text-left text-xs">
        <thead className="bg-background-secondary">
          <tr>
            <th scope="col" className="w-1/3" />
            {sides.map(({ label, version }) => <th key={version.version} scope="col" className="break-words px-3 py-2">
              {label} · {skillCatalogVersionLabel(version)}
            </th>)}
          </tr>
        </thead>
        <tbody>
          <tr className="border-t border-border">
            <th scope="row" className="break-words px-3 py-2 font-medium text-foreground-muted">{t('skills.skillLibrary.comparePublishedAt')}</th>
            {sides.map(({ version }) => <td key={version.version} className="break-words px-3 py-2">
              {Number.isNaN(Date.parse(version.createdAt)) ? '—' : <time dateTime={version.createdAt}>
                {new Date(version.createdAt).toLocaleString(localeTag)}
              </time>}
            </td>)}
          </tr>
          <tr className="border-t border-border align-top">
            <th scope="row" className="break-words px-3 py-2 font-medium text-foreground-muted">{t('skill.versions.changeLog')}</th>
            {sides.map(({ version }) => <td key={version.version} className="whitespace-pre-wrap break-words px-3 py-2">
              {version.changeLog || t('skills.skillLibrary.noChangeLog')}
            </td>)}
          </tr>
        </tbody>
      </table>
    </section>
    {metrics}
    <InsightReadState state={result} loading={t('skills.skillLibrary.loadingVersionFiles')} />
    {baseline && candidate && <section className="overflow-hidden rounded-md border border-border bg-card">
      <h4 className="flex flex-wrap gap-3 border-b border-border px-3 py-2 text-sm font-medium">
        {t('skills.skillLibrary.compareFileChanges')}
        {added.length > 0 && <span className="font-mono text-success">+{added.length.toLocaleString(localeTag)}</span>}
        {deleted.length > 0 && <span className="font-mono text-error">−{deleted.length.toLocaleString(localeTag)}</span>}
      </h4>
      {added.length || deleted.length ? <ul className="space-y-1 p-3 text-xs">
        {([...added, ...deleted]).map(path => {
          const state = fileChange(path) === 'added' ? 'added' : 'deleted';
          return <li key={path}>
            <button type="button" aria-pressed={file === path} onClick={() => chooseFile(path)}
              className={cn('break-all rounded px-1.5 py-0.5 text-left font-mono hover:underline aria-pressed:bg-background-secondary',
                state === 'added' ? 'text-success' : 'text-error')}>
              <span className="sr-only">{t(fileStateLabels[state])}{' '}</span>
              <span aria-hidden>{state === 'added' ? '+ ' : '− '}</span>{path}
            </button>
          </li>;
        })}
      </ul> : <p className="p-3 text-xs text-foreground-muted">{t('skills.skillLibrary.compareIdenticalFileList')}</p>}
    </section>}
    {!!paths.length && <label className="flex min-w-0 flex-wrap items-center gap-2 text-sm">{t('optimization.skillGeneratorFiles.filePreview')}
      <select className={insightSelectClass + ' min-w-0'} value={file} onChange={event => chooseFile(event.target.value)}>
        {paths.map(path => {
          const state = fileChange(path);
          return <option key={path} value={path}>
            {path}{(state === 'added' || state === 'deleted') && ' · ' + t(fileStateLabels[state])}
          </option>;
        })}
      </select>
    </label>}
    {baseline && candidate && <p className="text-sm text-foreground-muted">
      {changed.length ? t('optimization.parity.changedFiles', { count: changed.length }) : t('optimization.parity.noFileChanges')}
    </p>}
    {file && <section className="overflow-hidden rounded-md border border-border bg-card">
      <SkillFileChanges file={file}
        before={{ label: beforeLabel, version: beforeVersion, text: fileContent(baseline, file) }}
        after={{ label: afterLabel, version: afterVersion, text: fileContent(candidate, file) }} />
    </section>}
  </div>;
}

type ComparedFile = { label: string; version: number; text?: string };

function SkillFileChanges({ file, before, after }: { file: string; before: ComparedFile; after: ComparedFile }) {
  const { t } = useI18n();
  const diff = useMemo(() => diffSkillLines(before.text ?? '', after.text ?? ''), [before.text, after.text]);
  const fileChange = skillVersionFileChange(before.text, after.text);
  const presenceChanged = fileChange === 'added' || fileChange === 'deleted';
  const heading = <h4 className="break-all font-mono font-medium">{file}</h4>;
  const headerClass = 'flex flex-wrap items-center gap-3 border-b border-border px-3 py-2 text-sm';

  if (!diff) return <>
    <header className={headerClass}>{heading}</header>
    <p className="px-3 py-2 text-sm text-foreground-muted">{t('skills.skillLibrary.diffLargeFile')}</p>
    <div className="grid gap-2 px-3 pb-3 sm:grid-cols-2">
      {[before, after].map(side => <section key={side.version} className="min-w-0 rounded-md border border-border p-3">
        <h5 className="mb-2 text-sm font-medium">{side.label} · v{side.version}</h5>
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words text-xs">{side.text ?? '—'}</pre>
      </section>)}
    </div>
  </>;

  const preview = diff.lines.length > rowLimit ? diff.lines.filter(line => line.kind !== 'context').slice(0, rowLimit) : diff.lines;
  const hasChanges = diff.added > 0 || diff.removed > 0;
  return <>
    <header className={headerClass}>
      {heading}
      {presenceChanged && <span data-file-change={fileChange}
        className={cn('rounded-full px-2 py-0.5 text-xs', fileChange === 'added' ? 'bg-success-subtle text-success' : 'bg-error-subtle text-error')}>
        {t(fileStateLabels[fileChange])}
      </span>}
      <span className="flex gap-2 font-mono text-xs" aria-label={t('skills.skillLibrary.diffLineCounts', { added: diff.added, removed: diff.removed })}>
        <span data-line-diff-count="added" className="text-success">+{diff.added}</span>
        <span data-line-diff-count="removed" className="text-error">−{diff.removed}</span>
      </span>
    </header>
    {hasChanges ? <pre className="max-h-96 overflow-auto text-xs leading-6">
      {preview.map(({ kind, text }, index) => <span key={index} data-line-diff={kind} className={'flex min-w-max ' + diffRows[kind].color}>
        <span aria-hidden className="w-7 shrink-0 select-none text-center">{diffRows[kind].marker}</span>
        <span className="pr-3">{text || ' '}</span>
      </span>)}
    </pre> : !presenceChanged && <p className="p-3 text-sm text-foreground-muted">{t('skills.skillLibrary.compareIdenticalContent')}</p>}
    {hasChanges && preview.length < diff.lines.length && <p className="border-t border-border px-3 py-2 text-xs text-foreground-muted">
      {t('skills.skillLibrary.diffPreviewLimited')}
    </p>}
  </>;
}
