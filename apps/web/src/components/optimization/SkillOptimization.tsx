'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { WorkspaceTopBar } from '@/components/shell/WorkspaceShell';
import { SkillWorkspaceTabs } from '@/components/skills/SkillWorkspaceTabs';
import { SkillOptimizationFilePreview } from './SkillOptimizationFilePreview';
import { SkillVersionComparison } from './SkillVersionComparison';
import { InsightReadState, useInsightRead } from '@/components/evaluation/InsightReadState';
import type { OptimizationIteration } from '@/lib/api/skill-optimization-session';
import './skill-optimization-catalog.css';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SkillCandidateRecords } from './SkillCandidateRecords';
import { SkillOptimizationSessions } from './SkillOptimizationSessions';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { createSkillLibraryClient } from '@/lib/api/skill-library';
import {
  createOptimizationClient, type OptimizationPoint, type OptimizationSkill,
  type SkillRevision, type SkillVersionFiles,
} from '@/lib/api/optimization';

const api = createOptimizationClient();
const library = createSkillLibraryClient();
const textBlockClassName = 'max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-background-secondary p-4 text-sm';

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

function VersionPreview({ projectId, name, version, children }: {
  projectId: string;
  name: string;
  version: number;
  children?: (revision: SkillRevision) => React.ReactNode;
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
  return <>
    <SkillFiles projectId={projectId} name={name} version={version} detail={result.value} />
    {children?.(result.value.skill)}
  </>;
}

interface SkillPage {
  items: OptimizationSkill[];
  nextCursor?: string;
}

export function SkillOptimizationCatalog({ projectId }: { projectId: string }) {
  const { t, localeTag } = useI18n();
  const [result, setResult] = useState<Load<SkillPage>>();
  const [nextPageError, setNextPageError] = useState<{ details: unknown }>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [query, setQuery] = useState('');
  const [selectedName, setSelectedName] = useState('');
  const [chosenVersions, setChosenVersions] = useState<Record<string, number>>({});
  const nextPageRequest = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api.listSkills(projectId, controller.signal).then(
      value => { if (!controller.signal.aborted) setResult({ value }); },
      error => { if (!controller.signal.aborted) setResult({ error }); },
    );
    return () => {
      controller.abort();
      nextPageRequest.current?.abort();
    };
  }, [projectId]);

  const page = result && 'value' in result ? result.value : undefined;
  const search = query.trim().toLowerCase();
  const skills = page?.items.filter(skill => [skill.name, skill.description].some(value => value.toLowerCase().includes(search))) ?? [];
  const selected = page?.items.find(skill => skill.name === selectedName) ?? page?.items[0];
  const selectedVersion = selected ? chosenVersions[selected.name] ?? selected.activeVersion : undefined;
  const version = selected?.versions.find(item => item.version === selectedVersion);

  async function loadMore() {
    if (!page?.nextCursor || nextPageRequest.current) return;
    const controller = new AbortController();
    nextPageRequest.current = controller;
    setLoadingMore(true);
    setNextPageError(undefined);
    try {
      const response = await api.listSkills(projectId, controller.signal, page.nextCursor);
      const seen = new Set(page.items.map(skill => skill.name));
      if (!controller.signal.aborted) {
        setResult({ value: { items: [...page.items, ...response.items.filter(skill => !seen.has(skill.name))], nextCursor: response.nextCursor } });
      }
    } catch (error) {
      if (!controller.signal.aborted) setNextPageError({ details: error });
    } finally {
      nextPageRequest.current = null;
      if (!controller.signal.aborted) setLoadingMore(false);
    }
  }

  return <>
    <WorkspaceTopBar title={t('nav.skillOpt')} />
    <SkillWorkspaceTabs />
    <div className="skopt-list-root">
      <div className="skopt-list-toolbar">
        <input className="skopt-search-input" value={query} onChange={event => setQuery(event.target.value)}
          placeholder={t('skills.skillLibrary.nameOrDescription')} aria-label={t('skills.skillLibrary.nameOrDescription')} />
      </div>

      <div className="skopt-list-3col">
        <section className="skopt-col skopt-col-skills" aria-label={t('optimization.skillOptimization.skillList')}>
          <h2 className="skopt-col-head">Skill ({skills.length})</h2>
          <div className="skopt-col-body">
            {!result && <p role="status" className="skopt-list-empty">{t('optimization.skillOptimization.loadingSkills')}</p>}
            {result && 'error' in result && <RequestError error={result.error} />}
            {page && !skills.length && <p className="skopt-list-empty">{search ? t('skills.skillLibrary.noMatchingSkills') : t('optimization.skillOptimization.thisProjectHasNoSkills')}</p>}
            {skills.map(skill => <button type="button" key={skill.name} aria-pressed={selected?.name === skill.name}
              className={`skopt-row ${selected?.name === skill.name ? 'active' : ''}`} onClick={() => setSelectedName(skill.name)}>
              <span className="skopt-row-name block" title={skill.name}>{skill.name}</span>
              <span className="skopt-row-meta">
                {skill.category && <span className="cat">{skill.category}</span>}
                <span className="ver">v{skill.activeVersion}</span>
              </span>
            </button>)}
            {page?.nextCursor && <div className="p-3"><Button variant="outline" size="sm" disabled={loadingMore} onClick={loadMore}>
              {loadingMore ? t('optimization.skillOptimization.loading') : t('optimization.skillOptimization.loadMore')}
            </Button></div>}
            {nextPageError && <RequestError error={nextPageError.details} />}
          </div>
        </section>

        <section className="skopt-col skopt-col-version">
          <h2 className="skopt-col-head">{t('common.version')}</h2>
          <div className="skopt-col-body">
            {!selected ? <p className="skopt-list-empty">{t('optimization.parity.selectSkill')}</p> :
              <div className="skopt-version-picker">
                <select aria-label={t('common.version')} value={version?.version ?? ''} disabled={!selected.versions.length}
                  onChange={event => setChosenVersions(current => ({ ...current, [selected.name]: Number(event.target.value) }))}>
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
              <VersionPreview key={JSON.stringify([selected.name, version.version])} projectId={projectId} name={selected.name} version={version.version} /> :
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

function OptimizationPoints({ projectId, name, version }: { projectId: string; name: string; version: number }) {
  const { t } = useI18n();
  const [result, setResult] = useState<Load<OptimizationPoint[]>>();
  useEffect(() => {
    const controller = new AbortController();
    api.listPoints(projectId, name, version, controller.signal).then(
      response => {
        if (!controller.signal.aborted) {
          setResult({ value: [...response.issues].sort((a, b) => Number(!!a.resolvedAt) - Number(!!b.resolvedAt)) });
        }
      },
      error => { if (!controller.signal.aborted) setResult({ error }); },
    );
    return () => controller.abort();
  }, [projectId, name, version]);

  return (
    <section className="issues space-y-3" aria-label={t('optimization.skillOptimization.optimizationPoints')}>
      <h2 className="text-xs font-semibold uppercase tracking-wide text-foreground-muted">{t('optimization.skillOptimization.optimizationPoints')}
        {result && 'value' in result && ' (' + result.value.filter(item => !item.resolvedAt).length + ')'}
      </h2>
      {!result ? <p role="status" className="text-sm text-foreground-muted">{t('optimization.skillOptimization.loadingOptimizationPoints')}</p> :
        'error' in result ? <RequestError error={result.error} /> :
        !result.value.length ? <p className="text-sm text-foreground-muted">{t('optimization.skillOptimization.thisVersionHasNoOptimizationPoints')}</p> :
        <ul className="space-y-3">
          {result.value.map(point => <li key={point.id} className="issue-row space-y-2 text-sm">
            <p className="font-medium">{point.summary}</p>
            <p className="text-foreground-muted">{point.category}{' ' + t('optimization.skillOptimization.severity') + ' '}{severityLabels(t)[point.severity]}{point.resolvedAt ? t('optimization.skillOptimization.optimized') : ''}</p>
            {point.improvementSuggestion && <p className="whitespace-pre-wrap">{point.improvementSuggestion}</p>}
            {point.evidence && <details><summary>{t('optimization.skillOptimization.viewEvidence')}</summary><pre className={textBlockClassName}>{point.evidence}</pre></details>}
            {point.source && <SourceLink source={point.source} />}
          </li>)}
        </ul>}
    </section>
  );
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
        const random = globalThis.crypto?.getRandomValues(new Uint8Array(16));
        if (!random) throw new Error(t('optimization.skillOptimization.yourBrowserCannotGenerateASubmissionId'));
        const key = Array.from(random, value => value.toString(16).padStart(2, '0')).join('');
        pending.current = { diagnosisId: id, key };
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
  const [preview, setPreview] = useState(true);
  const [available, setAvailable] = useState<Load<OptimizationSkill>>();
  const [drafts, setDrafts] = useState<{ id: string; items: OptimizationIteration[] }>();
  const updateDrafts = useCallback((id: string, items?: OptimizationIteration[]) => {
    setDrafts(current => items ? { id, items } : id === current?.id ? current : undefined);
  }, []);
  const readFiles = useCallback((signal: AbortSignal) => api.getVersion(projectId, name, version, signal, true), [projectId, name, version]);
  const baseline = useInsightRead(readFiles, preview && !!drafts?.items.length);


  useEffect(() => {
    const controller = new AbortController();
    void library.getSkill(projectId, name, controller.signal).then(
      value => { if (!controller.signal.aborted) setAvailable({ value }); },
      error => { if (!controller.signal.aborted) setAvailable({ error }); },
    );
    return () => controller.abort();
  }, [projectId, name]);

  const skill = available && 'value' in available ? available.value : undefined;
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
        {item.version === skill.activeVersion ? ' (' + t('platform.modelConfiguration.current') + ')' : ''}
      </option>)}
    </select> : <span>v{version}</span>}
  </span>;

  return <>
    <WorkspaceTopBar title={breadcrumb} actions={<Button type="button" variant={preview ? 'default' : 'outline'} size="sm"
      aria-pressed={preview} aria-controls="skill-optimization-preview" onClick={() => setPreview(value => !value)}>
      {t('evaluation.benchmarkResultView.preview')}
    </Button>} />
    {available && 'error' in available && <RequestError error={available.error} />}
    <div className="skopt-root">
      <aside className="skopt-left">
        <OptimizationPoints key={pointsRevision} projectId={projectId} name={name} version={version} />
      </aside>
      <section className="skopt-middle">
        <SkillOptimizationSessions projectId={projectId} name={name} version={version} initialSessionId={initialSessionId}
          backToWorkbench={workbenchSessionId} onDraftsChanged={updateDrafts} onResolved={() => refreshPoints(value => value + 1)} />
      </section>
      <aside className="skopt-right" hidden={!preview} id="skill-optimization-preview">
        <div className="header">
          <h2>{t('evaluation.benchmarkResultView.preview')}</h2>
          <button type="button" className="close" aria-label={t('common.close')} onClick={() => setPreview(false)}><X size={16} aria-hidden /></button>
        </div>
        <div className="min-w-0 space-y-4 p-3">
          {!!drafts?.items.length && <>
            {preview && <InsightReadState state={baseline} loading={t('optimization.skillOptimization.loadingVersion')} />}
            {baseline?.data?.fileContents && <SkillVersionComparison key={drafts.id} version={version}
              baseline={baseline.data.fileContents} drafts={drafts.items} />}
          </>}
          <VersionPreview projectId={projectId} name={name} version={version}>
            {revision => <CandidateForm projectId={projectId} skill={revision} onCreated={() => refreshRecords(value => value + 1)} />}
          </VersionPreview>
          <SkillCandidateRecords projectId={projectId} name={name} version={version} revision={recordsRevision} />
        </div>
      </aside>
    </div>
  </>;
}
