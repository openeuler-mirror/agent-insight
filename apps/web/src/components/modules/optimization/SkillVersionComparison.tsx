'use client';

import { ArrowDown, ArrowRight, ArrowUp, Files, PanelsTopLeft } from 'lucide-react';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useInsightRead } from '@/components/shared/feedback/InsightReadState';
import { diffSkillLines } from '@/lib/modules/optimization/skill-version-line-diff';
import { useI18n } from '@/i18n/provider';
import { createSkillCandidateClient } from '@/lib/api/modules/optimization/skill-candidates';
import { isRepairSession, type OptimizationIteration, type OptimizationSession } from '@/lib/api/modules/optimization/skill-optimization-session';
import { changeStarts, compareSkillFiles, numberCandidateDiff } from './candidate-line-diff';
import { candidateMatchesDraft, statusLabels } from './SkillCandidateRecords';
import { SkillFileIcon, SkillWorkspaceMarkdown } from './SkillWorkspaceFileParts';

const candidates = createSkillCandidateClient();
const MarkdownPreview = memo(SkillWorkspaceMarkdown);
const tabs = {
  diff: 'optimization.workspace.diff',
  file: 'optimization.skillGeneratorFiles.filePreview',
  report: 'optimization.parity.optimizationReport',
};
type Tab = keyof typeof tabs;

function readFile(files: Record<string, string>, path: string) {
  return Object.hasOwn(files, path) ? files[path] : undefined;
}

export function SkillVersionComparison({ projectId, name, version, original, workbenchSessionId, session, draft, selectDraft, reviewRequest, zoom, recordsOpen, openRecords }: {
  projectId: string;
  name: string;
  version: number;
  original: Record<string, string>;
  workbenchSessionId?: string;
  session?: OptimizationSession;
  draft?: OptimizationIteration;
  selectDraft(number: number | null): void;
  reviewRequest: number;
  zoom: ReactNode;
  recordsOpen: boolean;
  openRecords(id?: string): void;
}) {
  const { t } = useI18n();
  const [beforeNumber, setBefore] = useState<number | null>(null);
  const [requestedTab, setTab] = useState<Tab>('diff');
  const [selection, setSelection] = useState<string>();
  const [index, setIndex] = useState(0);
  const viewport = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, { top: number; index: number }>());
  const iterations = session?.iterations;
  const beforeDraft = iterations?.find(item => item.draftNumber === beforeNumber);
  const before = beforeDraft?.files ?? original;
  const after = draft?.files ?? original;
  const { changed, unchanged } = useMemo(() => compareSkillFiles(before, after), [before, after]);
  const hasDrafts = !!iterations?.length;
  const tab = !hasDrafts || (requestedTab === 'report' && !draft) ? 'file' : requestedTab;
  const active = selection && (changed.includes(selection) || unchanged.includes(selection)) ? selection :
    changed[0] ?? (unchanged.includes('SKILL.md') ? 'SKILL.md' : unchanged[0] ?? '');
  const previous = readFile(before, active);
  const current = readFile(after, active);
  const diff = useMemo(() => {
    if (tab !== 'diff' || previous === current) return;
    const result = diffSkillLines(previous ?? '', current ?? '');
    if (!result || result.lines.length > 4000) return;
    return { ...result, lines: numberCandidateDiff(result.lines), starts: changeStarts(result.lines) };
  }, [tab, previous, current]);
  const rows = useMemo(() => diff?.lines.map((line, i) =>
    <div className="skopt-line" key={i} data-kind={line.kind} data-current={i === diff.starts[index]}>
      <span aria-hidden>{line.beforeNumber}</span><span aria-hidden>{line.afterNumber}</span>
      <b>{line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ''}</b>
      <code>{line.text || ' '}</code>
    </div>), [diff, index]);

  const sessionId = session?.id;
  const repair = !!sessionId && isRepairSession(sessionId);
  const records = useInsightRead(useCallback((signal: AbortSignal) =>
    candidates.list(projectId, name, version, { sessionId: repair ? workbenchSessionId : sessionId }, signal),
  [projectId, name, version, repair, workbenchSessionId, sessionId, recordsOpen, iterations]), !!sessionId && !!draft && !recordsOpen);
  const candidate = draft && records?.data?.find(record => repair ? record.id === sessionId : candidateMatchesDraft(record, draft, original));
  const lastRequest = useRef(reviewRequest);
  const latest = iterations?.at(-1)?.draftNumber;
  const lastLatest = useRef(latest);
  useEffect(() => {
    if (lastRequest.current === reviewRequest && lastLatest.current === latest) return;
    lastRequest.current = reviewRequest;
    lastLatest.current = latest;
    setBefore(null);
    setSelection(undefined);
    setTab('diff');
  }, [reviewRequest, latest]);

  const location = JSON.stringify([tab, tab === 'diff' && beforeNumber, draft?.draftNumber, tab !== 'report' && active]);
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const saved = positions.current.get(location);
    setIndex(saved?.index ?? 0);
    const first = diff && el.children.item(diff.starts[0]) as HTMLElement | null;
    el.scrollTop = saved?.top ?? (first ? Math.max(0, first.offsetTop - 70) : 0);
  }, [location, diff]);

  function move(step: number) {
    const el = viewport.current;
    if (!el || !diff?.starts.length) return;
    const next = (index + step + diff.starts.length) % diff.starts.length;
    const line = el.children.item(diff.starts[next]) as HTMLElement | null;
    if (line) {
      setIndex(next);
      el.scrollTop = Math.max(0, line.offsetTop - 40);
      positions.current.set(location, { top: el.scrollTop, index: next });
    }
  }

  const options = <>
    <option value="">v{version}</option>
    {iterations?.map(item => <option key={item.draftNumber} value={item.draftNumber}>
      {t('optimization.skillOptimizationSessions.draft')}{item.draftNumber}
    </option>)}
  </>;
  const label = t('evaluation.benchmarkResultView.preview');
  const beforeLabel = t('optimization.skillCandidateRecords.before');
  const afterLabel = t('optimization.skillCandidateRecords.after');
  return <>
    <div className="skopt-bar">
      <h2><PanelsTopLeft />{label}</h2>
      {hasDrafts ? <div className="skopt-versions">
        <select aria-label={beforeLabel} value={beforeDraft?.draftNumber ?? ''}
          onChange={e => { setBefore(Number(e.target.value) || null); setSelection(undefined); }}>{options}</select>
        <ArrowRight size={15} />
        <select aria-label={afterLabel} value={draft?.draftNumber ?? ''}
          onChange={e => { selectDraft(Number(e.target.value) || null); setSelection(undefined); }}>{options}</select>
      </div> : <span className="skopt-count">v{version}</span>}
      {zoom}
    </div>
    {hasDrafts && <nav className="skopt-tabs" aria-label={label}>
      {(Object.keys(tabs) as Tab[]).map(key => <button key={key} type="button" aria-pressed={key === tab}
        disabled={key === 'report' && !draft} onClick={() => setTab(key)}>{t(tabs[key])}</button>)}
    </nav>}
    {tab !== 'report' && <div className="skopt-filebar">
      <SkillFileIcon name={active} />
      <select value={active} title={active} aria-label={t('optimization.workspace.file')} onChange={e => setSelection(e.target.value)}>
        {[changed, unchanged].map((paths, i) => !!paths.length && <optgroup key={i}
          label={t(i ? 'optimization.parity.unchangedFiles' : 'optimization.parity.changedFiles', { count: paths.length })}>
          {paths.map(path => <option key={path} value={path}>{path}</option>)}
        </optgroup>)}
      </select>
      {previous === undefined && <span>{t('optimization.skillCandidateRecords.diffFileAdded')}</span>}
      {current === undefined && <span>{t('optimization.skillCandidateRecords.diffFileDeleted')}</span>}
      {diff && <span className="skopt-delta"><b>+{diff.added}</b>−{diff.removed}</span>}
    </div>}
    <div className="skopt-scroll skopt-view" ref={viewport} data-view={tab} role="region" aria-label={t(tabs[tab])}
      onScroll={event => {
        const el = event.currentTarget;
        const saved = positions.current.get(location);
        if (saved?.top === el.scrollTop) return;
        let next = 0;
        if (diff) {
          for (let i = 1; i < diff.starts.length; i++) {
            const line = el.children.item(diff.starts[i]) as HTMLElement | null;
            if (!line || line.offsetTop > el.scrollTop + 48) break;
            next++;
          }
          setIndex(next);
        }
        positions.current.set(location, { top: el.scrollTop, index: next });
      }}>
      {tab === 'report' ? <article className="skopt-fp-md">
        <h2>{t('optimization.skillOptimizationSessions.draft')}{draft?.draftNumber}</h2>
        <ReactMarkdown remarkPlugins={[remarkGfm]}>{draft?.summary || t('optimization.workspace.noReport')}</ReactMarkdown>
      </article> : tab === 'file' ?
        current === undefined ? <p className="skopt-empty">{t('optimization.workspace.removed')}</p> :
          !current ? <p className="skopt-empty">{t('optimization.skillOptimization.thisFileIsEmpty')}</p> :
          active.toLowerCase().endsWith('.md') ? <MarkdownPreview content={current} /> : <pre className="whitespace-pre-wrap p-4">{current}</pre> :
        previous === current ? <p className="skopt-empty">{t('optimization.parity.noFileChanges')}</p> :
        !diff ? <div className="space-y-3 p-4">
          <strong>{beforeLabel}</strong><pre className="whitespace-pre-wrap">{previous ?? '—'}</pre>
          <strong>{afterLabel}</strong><pre className="whitespace-pre-wrap">{current ?? '—'}</pre>
        </div> : rows}
    </div>
    <footer className="skopt-footer">
      <button type="button" onClick={() => openRecords(candidate?.id)} title={t('optimization.skillCandidateRecords.optimizationCandidates')}>
        <Files size={15} />{candidate ? statusLabels(t)[candidate.status] : t('skillWorkbench.copilot.optimization')}
      </button>
      {!!diff?.starts.length && <div>
        <span>{t('optimization.workspace.position', { current: index + 1, total: diff.starts.length })}</span>
        <button type="button" className="skopt-icon" aria-label={t('optimization.workspace.previous')} onClick={() => move(-1)}><ArrowUp /></button>
        <button type="button" className="skopt-icon" aria-label={t('optimization.workspace.next')} onClick={() => move(1)}><ArrowDown /></button>
      </div>}
    </footer>
  </>;
}
