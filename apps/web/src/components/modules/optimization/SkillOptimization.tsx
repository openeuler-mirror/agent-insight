'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, AtSign, ChevronDown, ListChecks, Maximize2, Minimize2, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/shared/ui/dialog';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { SkillWorkspaceTabs } from '@/components/shared/layout/SkillWorkspaceTabs';
import { SkillOptimizationFilePreview } from './SkillOptimizationFilePreview';
import { SkillVersionComparison } from './SkillVersionComparison';
import { InsightReadState, useInsightRead } from '@/components/shared/feedback/InsightReadState';
import './skill-optimization-catalog.css';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { SkillCandidateRecords } from './SkillCandidateRecords';
import { SkillOptimizationSessions } from './SkillOptimizationSessions';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { createOptimizationWorkspaceReader } from '@/lib/modules/optimization/skill-optimization-workspace';
import type { OptimizationPlan } from '@/lib/api/modules/optimization/skill-optimization-session';
import { useCursorPages } from '@/lib/shared/client/use-cursor-pages';
import {
  createCandidateRequestKey, createOptimizationClient, type OptimizationPoint, type OptimizationSkill,
  type SkillRevision, type SkillVersionFiles,
} from '@/lib/api/modules/optimization/optimization';

const api = createOptimizationClient();
const workspaceReader = createOptimizationWorkspaceReader();

type Load<T> = { value: T } | { error: unknown };

function RequestError({ error }: { error: unknown }) {
  const { t } = useI18n();
  return (
    <div role="alert" className="space-y-2 rounded-md border border-border p-4">
      <p className="break-words text-sm text-error">{errorMessage(error)}</p>
      {error instanceof ApiRequestError && error.status === 401 &&
        <Link href="/login" className="text-sm text-primary hover:underline">{t('platform.clientInstall.connectToProject')}</Link>}
    </div>
  );
}

function SkillFiles({ projectId, name, version, detail }: {
  projectId: string;
  name: string;
  version: number;
  detail: SkillVersionFiles;
}) {
  const files = useMemo(() => ({ ...detail.fileContents, 'SKILL.md': detail.content }), [detail]);
  const paths = useMemo(() => [...new Set(['SKILL.md', ...detail.files, ...Object.keys(files)])], [detail, files]);
  const load = useCallback((path: string, signal: AbortSignal) => api.getFile(projectId, name, version, path, signal), [projectId, name, version]);
  return <SkillOptimizationFilePreview files={files} paths={paths} loadContent={load} />;
}

function VersionPreview({ projectId, name, version }: {
  projectId: string;
  name: string;
  version: number;
}) {
  const { t } = useI18n();
  const [result, setResult] = useState<Load<SkillVersionFiles>>();
  useEffect(() => {
    const controller = new AbortController();
    api.getVersion(projectId, name, version, controller.signal).then(
      value => { if (!controller.signal.aborted) setResult({ value }); },
      error => { if (!controller.signal.aborted) setResult({ error }); },
    );
    return () => controller.abort();
  }, [projectId, name, version]);

  if (!result) return <p role="status" className="text-sm text-foreground-muted">{t('optimization.skillOptimization.loadingVersion')}</p>;
  if ('error' in result) return <RequestError error={result.error} />;
  return <SkillFiles projectId={projectId} name={name} version={version} detail={result.value} />;
}

export function SkillOptimizationCatalog({ projectId }: { projectId: string }) {
  const { t, localeTag } = useI18n();
  const [query, setQuery] = useState('');
  const [settledSearch, setSettledSearch] = useState('');
  const [selection, setSelection] = useState<{ projectId: string; skill: OptimizationSkill }>();
  const [chosenVersions, setChosenVersions] = useState<Record<string, number>>({});
  const search = query.trim();
  const searchPending = search !== settledSearch;

  useEffect(() => {
    const timer = window.setTimeout(() => setSettledSearch(search), 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  const read = useCallback((signal: AbortSignal, cursor?: string) =>
    api.listSkills(projectId, signal, cursor, { search: settledSearch }), [projectId, settledSearch]);
  const { result, page, loading, pageError, loadMore } = useCursorPages(read, skill => skill.name);
  const skills = page?.items ?? [];
  const stored = selection?.projectId === projectId ? selection.skill : undefined;
  const selected = stored ? skills.find(skill => skill.name === stored.name) ?? stored : skills[0];
  const selectionKey = JSON.stringify([projectId, selected?.name]);
  const selectedVersion = selected ? chosenVersions[selectionKey] ?? selected.activeVersion : undefined;
  const version = selected?.versions.find(item => item.version === selectedVersion);

  useEffect(() => {
    if (selected && selected !== stored) setSelection({ projectId, skill: selected });
  }, [projectId, selected, stored]);

  return <>
    <WorkspaceTopBar title={t('nav.skillOpt')} />
    <SkillWorkspaceTabs />
    <div className="skopt-list-root">
      <div className="skopt-list-toolbar">
        <input className="skopt-search-input" value={query} maxLength={256} onChange={event => setQuery(event.target.value)}
          placeholder={t('skills.skillLibrary.nameOrDescription')} aria-label={t('skills.skillLibrary.nameOrDescription')} />
      </div>

      <div className="skopt-list-3col">
        <section className="skopt-col skopt-col-skills" aria-label={t('optimization.skillOptimization.skillList')}>
          <h2 className="skopt-col-head">Skill{!searchPending && page ? ' (' + (page.total ?? skills.length) + ')' : ''}</h2>
          <div className="skopt-col-body">
            {searchPending || !result ? <p role="status" className="skopt-list-empty">{t('optimization.skillOptimization.loadingSkills')}</p> : <>
              {'error' in result && <RequestError error={result.error} />}
              {page && !skills.length && <p className="skopt-list-empty">{search ? t('skills.skillLibrary.noMatchingSkills') : t('optimization.skillOptimization.thisProjectHasNoSkills')}</p>}
              {skills.map(skill => <button type="button" key={skill.name} aria-pressed={selected?.name === skill.name}
                className={`skopt-row ${selected?.name === skill.name ? 'active' : ''}`} onClick={() => setSelection({ projectId, skill })}>
                <span className="skopt-row-name block" title={skill.name}>{skill.name}</span>
                <span className="skopt-row-meta">
                  {skill.category && <span className="cat">{skill.category}</span>}
                  <span className="ver">v{skill.activeVersion}</span>
                </span>
              </button>)}
              {page?.nextCursor && <div className="p-3"><Button variant="outline" size="sm" disabled={loading} onClick={loadMore}>
                {loading ? t('optimization.skillOptimization.loading') : t('optimization.skillOptimization.loadMore')}
              </Button></div>}
              {pageError && <RequestError error={pageError.details} />}
            </>}
          </div>
        </section>

        <section className="skopt-col skopt-col-version">
          <h2 className="skopt-col-head">{t('common.version')}</h2>
          <div className="skopt-col-body">
            {!selected ? <p className="skopt-list-empty">{t('optimization.parity.selectSkill')}</p> :
              <div className="skopt-version-picker">
                <select aria-label={t('common.version')} value={version?.version ?? ''} disabled={!selected.versions.length}
                  onChange={event => setChosenVersions(current => ({ ...current, [selectionKey]: Number(event.target.value) }))}>
                  {!version && <option value="">{t('optimization.skillOptimization.selectAVersion')}</option>}
                  {selected.versions.map(item => <option key={item.version} value={item.version}>v{item.version}
                    {item.version === selected.activeVersion ? ' (' + t('platform.modelConfiguration.current') + ')' : ''}
                  </option>)}
                </select>
                {(version?.changeLog || version?.createdAt && !Number.isNaN(Date.parse(version.createdAt))) && <div className="version-meta">
                  {version.changeLog && <div className="changelog">{version.changeLog}</div>}
                  {version.createdAt && !Number.isNaN(Date.parse(version.createdAt)) &&
                    <div className="created">{t('optimization.parity.versionCreatedAt', { date: new Date(version.createdAt).toLocaleString(localeTag) })}</div>}
                </div>}
                {version && <Link className="skopt-optimize-btn" href={`/skill-opt/${encodeURIComponent(selected.name)}/${version.version}`}>{t('nav.optimize')} →</Link>}
              </div>}
          </div>
        </section>

        <section className="skopt-col skopt-col-preview">
          <h2 className="skopt-col-head">{t('evaluation.benchmarkResultView.preview')}
            {selected && version && <span className="head-sub"> · {selected.name} v{version.version}</span>}
          </h2>
          <div className="skopt-col-body skopt-col-body-flush">
            {selected && version ?
              <VersionPreview key={JSON.stringify([projectId, selected.name, version.version])} projectId={projectId} name={selected.name} version={version.version} /> :
              <p className="skopt-list-empty">{t('optimization.parity.selectSkill')}</p>}
          </div>
        </section>
      </div>
    </div>
  </>;
}

const severityLabels = (t: Translate) => ({ high: t('quality.problems.high'), medium: t('quality.problems.medium'), low: t('quality.problems.low') });

function SourceLink({ source }: { source: NonNullable<OptimizationPoint['source']> }) {
  if (source.url && /^\/(?!\/)[^\\\u0000-\u0020\u007f]*$/.test(source.url)) {
    return <Link href={source.url} className="text-primary hover:underline">{source.label}</Link>;
  }
  return <p className="text-foreground-muted">{source.label}</p>;
}

function OptimizationPoints({ points, quote }: { points: OptimizationPoint[]; quote?: (point: OptimizationPoint) => void }) {
  const { t } = useI18n();
  const [selection, setSelection] = useState<string | null>();
  const selected = selection === undefined ? points[0]?.id : selection;
  const labels = severityLabels(t);
  if (!points.length) return <p className="skopt-empty">{t('optimization.skillOptimization.thisVersionHasNoOptimizationPoints')}</p>;
  return <ul className="skopt-issues">
    {points.map(point => {
      const open = point.id === selected;
      return <li key={point.id} className="skopt-issue" data-open={open}>
        <button type="button" aria-expanded={open} onClick={() => setSelection(open ? null : point.id)}>
          <span className="skopt-risk">
            <span data-level={point.severity}>{t('optimization.workspace.risk', { severity: labels[point.severity] })}</span>
            {point.category}{point.resolvedAt && t('optimization.skillOptimization.optimized')}<ChevronDown size={14} />
          </span>
          <strong>{point.summary}</strong>
        </button>
        {open && <>
          {point.improvementSuggestion && <p className="whitespace-pre-wrap">{point.improvementSuggestion}</p>}
          {point.source && <SourceLink source={point.source} />}
          <div className="skopt-evidence">
            {point.evidence && <details><summary>{t('optimization.skillOptimization.viewEvidence')}</summary>
              <pre className="whitespace-pre-wrap font-sans">{point.evidence}</pre>
            </details>}
            {quote && <button type="button" onClick={() => quote(point)}><AtSign size={14} />{t('optimization.workspace.insert')}</button>}
          </div>
        </>}
      </li>;
    })}
  </ul>;
}

function CandidateForm({ projectId, skill, onCreated }: { projectId: string; skill: SkillRevision; onCreated: () => void }) {
  const { t } = useI18n();
  const [diagnosisId, setDiagnosisId] = useState('');
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<Load<{ id: string }>>();
  const pending = useRef<{ diagnosisId: string; key: string } | null>(null);

  async function propose(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const id = diagnosisId.trim();
    if (saving || !id) return;
    setSaving(true);
    setResult(undefined);
    try {
      if (pending.current?.diagnosisId !== id) {
        pending.current = { diagnosisId: id, key: createCandidateRequestKey() };
      }
      setResult({ value: await api.proposeCandidate(projectId, id, skill, pending.current.key) });
      onCreated();
    } catch (error) {
      setResult({ error });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="space-y-3">
      <h2 className="font-semibold">{t('optimization.skillOptimization.generateAnOptimizationCandidate')}</h2>
      <form onSubmit={propose} className="flex flex-wrap items-end gap-3">
        <label className="block min-w-0 max-w-lg flex-1 text-sm">
          <span className="mb-1 block font-medium">{t('optimization.skillOptimization.completedDiagnosisId')}</span>
          <Input value={diagnosisId} onChange={event => { setDiagnosisId(event.target.value); setResult(undefined); }}
            disabled={saving} required maxLength={128} />
        </label>
        <Button type="submit" disabled={saving || !diagnosisId.trim() || !!(result && 'value' in result)}>
          {saving ? t('platform.accountProvisioning.submitting') : t('optimization.skillOptimization.generateCandidate')}
        </Button>
      </form>
      {result && ('error' in result ? <RequestError error={result.error} /> :
        <p role="status" className="break-all text-sm">{t('optimization.skillOptimization.candidateCreated') + ' '}{result.value.id}</p>)}
    </section>
  );
}

export function SkillOptimizationWorkspace({ projectId, name, version, initialSessionId, workbenchSessionId }: {
  projectId: string; name: string; version: number; initialSessionId?: string; workbenchSessionId?: string;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const [recordsRevision, refreshRecords] = useState(0);
  const [pointsRevision, refreshPoints] = useState(0);
  const [collapsed, setCollapsed] = useState(false);
  const [focus, setFocus] = useState<'chat' | 'preview'>();
  const [active, setActive] = useState<'points' | 'chat' | 'preview'>('chat');
  const [recordView, setRecordView] = useState<{ id?: string }>();
  const recordsOpen = !!recordView;
  const [reviewRequest, requestReview] = useState(0);
  const sourceState = useInsightRead(useCallback((signal: AbortSignal) =>
    workspaceReader.source(projectId, name, version, initialSessionId, workbenchSessionId, signal),
  [projectId, name, version, initialSessionId, workbenchSessionId]));
  const source = sourceState?.data;
  const readPoints = useCallback(async (signal: AbortSignal, repairPlan?: OptimizationPlan) =>
    source ? workspaceReader.points(projectId, name, version, source, signal, repairPlan) : [],
  [projectId, name, version, source, pointsRevision]);
  const headings = {
    points: t('optimization.skillOptimization.optimizationPoints'),
    chat: t('optimization.skillOptimizationSessions.optimizationSession'),
    preview: t('evaluation.benchmarkResultView.preview'),
  };
  function zoom(pane: 'chat' | 'preview') {
    const expanded = focus === pane;
    const label = t(expanded ? 'optimization.workspace.restore' : 'optimization.workspace.expand', { pane: headings[pane] });
    return <button type="button" className="skopt-icon skopt-zoom" aria-label={label} title={label}
      onClick={() => { setActive(pane); setFocus(expanded ? undefined : pane); }}>
      {expanded ? <Minimize2 /> : <Maximize2 />}
    </button>;
  }
  useEffect(() => {
    const openLinkedRecord = () => { if (window.location.hash) setRecordView({}); };
    openLinkedRecord();
    window.addEventListener('hashchange', openLinkedRecord);
    return () => window.removeEventListener('hashchange', openLinkedRecord);
  }, []);

  const skill = source?.kind === 'published' ? source.skill : undefined;
  const chooseVersion = (version: number) => router.push(`/skill-opt/${encodeURIComponent(name)}/${version}` +
    (workbenchSessionId ? '?' + new URLSearchParams({ workbenchSessionId }) : ''));
  const breadcrumb = <span className="skopt-crumb">
    <Link className="crumb-link" href="/skill-opt">{t('nav.skillOpt')}</Link>
    <span className="sep" aria-hidden>/</span>
    <span className="crumb-name">{name}</span>
    <span className="sep" aria-hidden>/</span>
    {skill?.versions.some(item => item.version === version) ? <select className="crumb-version" aria-label={t('common.version')}
      value={version} onChange={event => chooseVersion(Number(event.target.value))}>
      {skill.versions.map(item => <option key={item.version} value={item.version}>v{item.version}
        {item.version === skill.activeVersion ? ' (' + t('skill.versions.current') + ')' : ''}
      </option>)}
    </select> : <span>v{version}{version === 0 && ' · ' + t('skillWorkbench.workbenchStaticQuality.unpublishedSnapshot')}</span>}
  </span>;

  const back = t('optimization.skillGenerator.backToWorkbench');
  const fold = t(collapsed ? 'optimization.workspace.showPoints' : 'optimization.workspace.hidePoints');
  const backLink = <Link href={workbenchSessionId ? '/skill-workbench?' + new URLSearchParams({ sessionId: workbenchSessionId }) : '/skills'}
    aria-label={back} title={back}><ArrowLeft size={15} /><span>{back}</span></Link>;
  if (!source) return <>
    <WorkspaceTopBar title={breadcrumb} titleClassName="min-w-0 flex-1" actions={<div className="skopt-actions">{backLink}</div>} />
    <div className="p-4"><InsightReadState state={sourceState} loading={t('optimization.skillOptimization.loadingVersion')} /></div>
  </>;
  const snapshotId = source.kind === 'snapshot' ? source.workbenchSessionId : undefined;
  return <SkillOptimizationSessions projectId={projectId} name={name} version={version} initialSessionId={source.sessionId}
    onResolved={() => refreshPoints(value => value + 1)}
    workspace={{
      zoom: zoom('chat'),
      readPoints,
      showChat: () => setActive('chat'),
      reviewCandidate: id => setRecordView({ id }),
      showChanges: () => { setFocus(undefined); setActive('preview'); requestReview(value => value + 1); },
      render: ({ actions, conversation, quote, session, draft, selectDraft, issues }) => <>
        <WorkspaceTopBar title={breadcrumb} titleClassName="min-w-0 flex-1" actions={<div className="skopt-actions">
          {backLink}
          {actions}
        </div>} />
        <nav className="skopt-switch" aria-label={t('nav.skillOpt')}>
          {(['points', 'chat', 'preview'] as const).map(pane => <button key={pane} type="button"
            aria-pressed={active === pane} onClick={() => { setActive(pane); setFocus(undefined); }}>{headings[pane]}</button>)}
        </nav>
        <div className="skopt-root" data-collapsed={collapsed} data-focus={focus} data-active={active}>
          <aside className="skopt-pane skopt-left" aria-label={headings.points}>
            <div className="skopt-bar">
              <h2><ListChecks />{headings.points}{issues?.data && <span className="skopt-count">{issues.data.filter(point => !point.resolvedAt).length}</span>}</h2>
              <button type="button" className="skopt-icon skopt-fold" title={fold} aria-label={fold} aria-expanded={!collapsed}
                onClick={() => setCollapsed(value => !value)}>{collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}</button>
            </div>
            <div className="skopt-scroll">
              {issues !== null && <InsightReadState state={issues} loading={t('optimization.skillOptimization.loadingOptimizationPoints')} />}
              {issues?.data && <OptimizationPoints points={issues.data} quote={quote} />}
            </div>
          </aside>
          <section className="skopt-pane skopt-middle" aria-label={headings.chat}>{conversation}</section>
          <aside className="skopt-pane skopt-right" aria-label={headings.preview}>
            <SkillVersionComparison key={session?.id ?? ''} projectId={projectId} name={name} version={version}
              original={source.files} workbenchSessionId={snapshotId} session={session} draft={draft} selectDraft={selectDraft}
              reviewRequest={reviewRequest} zoom={zoom('preview')} recordsOpen={recordsOpen} openRecords={id => setRecordView({ id })} />
          </aside>
        </div>
        <Dialog open={recordsOpen} onOpenChange={open => { if (!open) setRecordView(undefined); }}>
          <DialogContent className="max-w-4xl overscroll-contain">
            <DialogTitle>{t('skillWorkbench.copilot.optimization')}</DialogTitle>
            {source.kind === 'published' && <details><summary className="mb-3 cursor-pointer text-sm text-primary">{t('optimization.skillOptimization.generateAnOptimizationCandidate')}</summary>
              <CandidateForm projectId={projectId} skill={source.revision} onCreated={() => refreshRecords(value => value + 1)} />
            </details>}
            <SkillCandidateRecords projectId={projectId} name={name} version={version} sessionId={snapshotId} revision={recordsRevision}
              previewVisible={recordsOpen} focusRecordId={recordView?.id} />
          </DialogContent>
        </Dialog>
      </>,
    }} />;
}
