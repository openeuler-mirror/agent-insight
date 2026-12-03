'use client';

import { useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useI18n } from '@/i18n/provider';
import type { OptimizationIteration } from '@/lib/api/skill-optimization-session';

export function SkillVersionComparison({ version, baseline, drafts }: {
  version: number;
  baseline: Record<string, string>;
  drafts: OptimizationIteration[];
}) {
  const { t } = useI18n();
  const [requestedBefore, setBefore] = useState('baseline');
  const [requestedAfter, setAfter] = useState<string>();
  const [selection, setSelection] = useState<string>();
  const snapshots = useMemo(() => [
    { id: 'baseline', label: 'v' + version, files: baseline, summary: '' },
    ...drafts.map(draft => ({ id: String(draft.draftNumber), label: t('optimization.skillOptimizationSessions.draft') + draft.draftNumber,
      files: draft.files, summary: draft.summary })),
  ], [version, baseline, drafts, t]);
  const before = snapshots.find(item => item.id === requestedBefore) ?? snapshots[0];
  const after = snapshots.find(item => item.id === requestedAfter) ?? snapshots.at(-1)!;
  const paths = useMemo(() => [...new Set([...Object.keys(before.files), ...Object.keys(after.files)])].sort(),[before, after]);
  const read = (files: Record<string, string>, path: string) => Object.hasOwn(files, path) ? files[path] : undefined;
  const changed = paths.filter(path => read(before.files, path) !== read(after.files, path));
  const unchanged = paths.filter(path => read(before.files, path) === read(after.files, path));
  const active = selection && paths.includes(selection) ? selection : undefined;
  const beforeLabel = t('optimization.skillCandidateRecords.before');
  const afterLabel = t('optimization.skillCandidateRecords.after');

  return <section className="skopt-fd-wrap overflow-hidden rounded-md border border-border" aria-label={t('optimization.parity.compareVersions')}>
    <div className="skopt-fd-versionbar">
      <label>{beforeLabel}<select value={before.id} onChange={event => setBefore(event.target.value)}>
        {snapshots.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select></label>
      <span className="vs" aria-hidden>⇄</span>
      <label>{afterLabel}<select value={after.id} onChange={event => setAfter(event.target.value)}>
        {snapshots.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select></label>
    </div>
    <div className="skopt-fd-root">
      <aside className="skopt-fd-list">
        {after.summary && <button type="button" aria-pressed={!active} className={'skopt-fd-row report' + (!active ? ' active' : '')}
          onClick={() => setSelection(undefined)}>{t('optimization.parity.optimizationReport')}</button>}
        {[{ paths: changed, key: 'changedFiles' }, { paths: unchanged, key: 'unchangedFiles' }].map(group => <div key={group.key} className="skopt-fd-section">
          <div className="skopt-fd-section-head">{t('optimization.parity.' + group.key, { count: group.paths.length })}</div>
          {group.paths.map(path => <button key={path} type="button" title={path} aria-pressed={active === path}
            className={'skopt-fd-row file' + (active === path ? ' active' : '')} onClick={() => setSelection(path)}><span className="path">{path}</span></button>)}
        </div>)}
      </aside>
      <div className="min-w-0 flex-1 p-2">
        {active ? <>
          <h3 className="mb-2 break-all font-mono text-xs">{active}</h3>
          <div className="grid gap-2 xl:grid-cols-2">
            {[{ heading: beforeLabel, snapshot: before }, { heading: afterLabel, snapshot: after }].map(({ heading, snapshot }) => <section key={heading} className="min-w-0">
              <h4 className="mb-1 text-xs font-semibold">{heading} · {snapshot.label}</h4>
              <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-md border border-border bg-card p-2 text-xs">
                {read(snapshot.files, active) ?? '—'}
              </pre>
            </section>)}
          </div>
        </> : after.summary ? <div className="skopt-fp-md"><ReactMarkdown remarkPlugins={[remarkGfm]}>{after.summary}</ReactMarkdown></div> :
          <p className="p-2 text-xs text-foreground-muted">{changed.length ? t('optimization.skillGeneratorFiles.filePreview') : t('optimization.parity.noFileChanges')}</p>}
      </div>
    </div>
  </section>;
}
