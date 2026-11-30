'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { PageHeader } from '@/components/shell/PageContainer';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SkillCandidateRecords } from './SkillCandidateRecords';
import { SkillOptimizationSessions } from './SkillOptimizationSessions';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import {
  createOptimizationClient, type OptimizationPoint, type OptimizationSkill,
  type SkillFile, type SkillRevision, type SkillVersionFiles,
} from '@/lib/api/optimization';

const api = createOptimizationClient();
const selectClassName = 'w-full rounded-md border border-border bg-background px-3 py-2 text-sm';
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
  const { t } = useI18n();
  const paths = ['SKILL.md', ...detail.files.filter(path => path !== 'SKILL.md')];
  const [path, setPath] = useState('SKILL.md');
  const [result, setResult] = useState<{ path: string; response: Load<SkillFile> }>();
  useEffect(() => {
    if (path === 'SKILL.md') return;
    const controller = new AbortController();
    api.getFile(projectId, name, version, path, controller.signal).then(
      value => { if (!controller.signal.aborted) setResult({ path, response: { value } }); },
      error => { if (!controller.signal.aborted) setResult({ path, response: { error } }); },
    );
    return () => controller.abort();
  }, [projectId, name, version, path]);

  const file = result?.path === path ? result.response : undefined;

  return (
    <section className="space-y-3">
      <label className="block max-w-lg text-sm">
        <span className="mb-1 block font-medium">{t('optimization.skillGeneratorFiles.filePreview')}</span>
        <select className={selectClassName} value={path} onChange={event => { setResult(undefined); setPath(event.target.value); }}>
          {paths.map(item => <option key={item} value={item}>{item}</option>)}
        </select>
      </label>
      {path === 'SKILL.md' ? <pre className={textBlockClassName}>{detail.content || t('optimization.skillOptimization.thisFileIsEmpty')}</pre> :
        !file ? <p role="status" className="text-sm text-foreground-muted">{t('optimization.skillGeneratorFiles.loadingFile')}</p> :
        'error' in file ? <RequestError error={file.error} /> :
        file.value.isText ? (
          <div className="space-y-2">
            {file.value.truncated && <p role="status" className="text-sm text-foreground-muted">{t('optimization.skillOptimization.thisFileIsTooLargeToDisplayIn')}</p>}
            <pre className={textBlockClassName}>{file.value.content || t('optimization.skillOptimization.thisFileIsEmpty')}</pre>
          </div>
        ) : <p className="text-sm text-foreground-muted">{t('optimization.skillOptimization.binaryFile')}{file.value.size}{' ' + t('optimization.skillOptimization.bytesPreviewUnavailable')}</p>}
    </section>
  );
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
  const { t } = useI18n();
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
  const selected = skills.find(skill => skill.name === selectedName) ?? skills[0];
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
    <PageHeader title={t('optimization.skillOptimization.skillOptimization')} description={t('optimization.skillOptimization.chooseASkillAndVersionToOpenThe')} />
    {!result && <p role="status" className="text-sm text-foreground-muted">{t('optimization.skillOptimization.loadingSkills')}</p>}
    {result && 'error' in result && <RequestError error={result.error} />}
    {page && (
      <div className="grid gap-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <section className="space-y-3" aria-label={t('optimization.skillOptimization.skillList')}>
          <Input value={query} onChange={event => setQuery(event.target.value)} placeholder={t('optimization.skillOptimization.searchLoadedSkills')} aria-label={t('optimization.skillOptimization.searchLoadedSkills')} />
          {!skills.length && <p className="text-sm text-foreground-muted">{search ? t('optimization.skillOptimization.noLoadedSkillsMatch') : t('optimization.skillOptimization.thisProjectHasNoSkills')}</p>}
          {skills.length > 0 && (
            <ul className="space-y-1">
              {skills.map(skill => <li key={skill.name}>
                <button type="button" aria-pressed={selected?.name === skill.name}
                  onClick={() => setSelectedName(skill.name)}
                  className="block w-full break-all rounded-md border border-border px-3 py-2 text-left text-sm hover:bg-background-secondary aria-pressed:border-primary aria-pressed:bg-primary-subtle">
                  <span className="font-medium">{skill.name}</span>
                  {skill.category && <span className="ml-2 text-xs text-foreground-muted">{skill.category}</span>}
                </button>
              </li>)}
            </ul>
          )}
          {page.nextCursor && <Button variant="outline" disabled={loadingMore} onClick={loadMore}>{loadingMore ? t('optimization.skillOptimization.loading') : t('optimization.skillOptimization.loadMore')}</Button>}
          {nextPageError && <RequestError error={nextPageError.details} />}
        </section>
        {selected && (
          <section className="min-w-0 space-y-4">
            <div>
              <h2 className="break-all font-medium">{selected.name}</h2>
              {selected.description && <p className="mt-1 text-sm text-foreground-muted">{selected.description}</p>}
            </div>
            <label className="block max-w-xs text-sm">
              <span className="mb-1 block font-medium">{t('common.version')}</span>
              <select className={selectClassName} value={version?.version ?? ''} disabled={!selected.versions.length}
                onChange={event => setChosenVersions(current => ({ ...current, [selected.name]: Number(event.target.value) }))}>
                {!version && <option value="">{t('optimization.skillOptimization.selectAVersion')}</option>}
                {selected.versions.map(item => <option key={item.version} value={item.version}>v{item.version}</option>)}
              </select>
            </label>
            {version && <>
              {version.changeLog && <p className="text-sm text-foreground-muted">{version.changeLog}</p>}
              <VersionPreview key={JSON.stringify([selected.name, version.version])} projectId={projectId} name={selected.name} version={version.version} />
              <Button asChild><Link href={`/skill-opt/${encodeURIComponent(selected.name)}/${version.version}`}>{t('optimization.skillOptimization.openOptimizationWorkspace')}</Link></Button>
            </>}
          </section>
        )}
      </div>
    )}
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
    <section className="space-y-3">
      <h2 className="font-semibold">{t('optimization.skillOptimization.optimizationPoints')}</h2>
      {!result ? <p role="status" className="text-sm text-foreground-muted">{t('optimization.skillOptimization.loadingOptimizationPoints')}</p> :
        'error' in result ? <RequestError error={result.error} /> :
        !result.value.length ? <p className="text-sm text-foreground-muted">{t('optimization.skillOptimization.thisVersionHasNoOptimizationPoints')}</p> :
        <ul className="space-y-3">
          {result.value.map(point => <li key={point.id} className="space-y-2 rounded-md border border-border p-4 text-sm">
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
  const [recordsRevision, refreshRecords] = useState(0);
  const [pointsRevision, refreshPoints] = useState(0);
  return <>
    <PageHeader title={`${name} · v${version}`} description={t('optimization.skillOptimization.reviewBaselineFilesAndOptimizationPointsThenGenerate')}
      actions={<Button asChild variant="outline"><Link href="/skill-opt">{t('optimization.skillOptimization.backToSkillList')}</Link></Button>} />
    <div className="grid gap-6 xl:grid-cols-2">
      <div className="min-w-0 space-y-5">
        <VersionPreview projectId={projectId} name={name} version={version}>
          {revision => <CandidateForm projectId={projectId} skill={revision} onCreated={() => refreshRecords(value => value + 1)} />}
        </VersionPreview>
        <SkillCandidateRecords projectId={projectId} name={name} version={version} revision={recordsRevision} />
      </div>
      <div className="min-w-0 space-y-5">
        <OptimizationPoints key={pointsRevision} projectId={projectId} name={name} version={version} />
        <SkillOptimizationSessions projectId={projectId} name={name} version={version} initialSessionId={initialSessionId}
          backToWorkbench={workbenchSessionId} onResolved={() => refreshPoints(value => value + 1)} />
      </div>
    </div>
  </>;
}
