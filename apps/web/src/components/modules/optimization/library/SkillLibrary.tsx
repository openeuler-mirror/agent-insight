'use client';

import { useI18n } from '@/i18n/provider';
import { cn } from '@/lib/shared/utils';
import type { Translate } from '@/i18n/messages';
import { SkillBenchmarkGeneration } from '../../evaluation/SkillBenchmarkGeneration';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ArrowRight, Check, FolderUp, Plus, RefreshCw, Sparkles, X } from 'lucide-react';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { PageHeader } from '@/components/shared/layout/PageContainer';
import { InsightReadState, useInsightRead } from '@/components/shared/feedback/InsightReadState';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import type { OptimizationSkill, SkillVersionFiles } from '@/lib/api/modules/optimization/optimization';
import { createSkillLibraryClient, type EnterpriseSyncResult, type SkillLog } from '@/lib/api/modules/optimization/skill-library';
import { useCursorPages } from '@/lib/shared/client/use-cursor-pages';
import { copyTraceText } from '@/lib/shared/client/trace-copy';
import { formatDurationMs } from '@/lib/shared/trace-duration';
import { SkillEnterpriseSync, SkillEnterpriseSyncReport, SkillImport, SkillVersionActions } from './SkillLibraryActions';
import { SkillFilePreview, SkillFlowPanel, SkillVersionSourcePreview } from './SkillVersionInspection';
import { SkillCatalogCard, skillUrl } from './SkillCatalogCard';
import { SkillCatalogLifecycle } from './SkillCatalogLifecycle';
import { SkillCatalogVersionComparison } from './SkillCatalogVersionComparison';
import { SkillCatalogVersionSwitcher } from './SkillCatalogVersionSwitcher';
import { adjacentSkillVersions, canActivateCatalogVersion, formatSkillVersionDate, skillCatalogVersionLabel } from '../../../../lib/modules/optimization/skill-catalog-versions';

const api = createSkillLibraryClient();
type Result<T> = { value: T } | { error: unknown };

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

export function SkillLibraryCatalog({ projectId }: { projectId: string }) {
  const { t, localeTag } = useI18n();
  const searchParams = useSearchParams();
  const linkedName = searchParams.get('openSkill')?.trim();
  const versionParam = searchParams.get('openVersion');
  const parsedVersion = versionParam && /^\d+$/.test(versionParam) ? Number(versionParam) : undefined;
  const linkedSelection = linkedName && /^[\p{L}\p{N}][\p{L}\p{N}_. -]{0,127}$/u.test(linkedName)
    ? { name: linkedName, version: Number.isSafeInteger(parsedVersion) ? parsedVersion : undefined } : undefined;
  const [method, setMethod] = useState<'upload' | 'generate' | 'sync'>('upload');
  const [createOpen, setCreateOpen] = useState(false);
  const [enterpriseEnabled, setEnterpriseEnabled] = useState(false);
  const [localSelection, setSelection] = useState<{ name: string; version?: number; tab?: DrawerTab }>();
  const selection = linkedSelection ?? localSelection;
  const [uploaded, setUploaded] = useState<{ name: string; version: number }>();
  const [syncReport, setSyncReport] = useState<EnterpriseSyncResult>();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const request = new AbortController();
    void api.enterpriseSyncStatus(projectId, request.signal).then(
      status => { if (!request.signal.aborted) setEnterpriseEnabled(status.enabled); },
      () => {},
    );
    return () => request.abort();
  }, [projectId]);
  const [revision, refresh] = useState(0);
  const [search, setSearch] = useState('');
  const [settledSearch, setSettledSearch] = useState('');
  const [category, setCategory] = useState('');
  const [source, setSource] = useState<'all' | 'uploaded' | 'generated'>('all');
  const filtersApplied = Boolean(settledSearch || category || source !== 'all');
  const [catalogTotal, setCatalogTotal] = useState<{ projectId: string; total?: number }>();
  const total = catalogTotal?.projectId === projectId ? catalogTotal.total : undefined;
  useEffect(() => {
    const timer = window.setTimeout(() => setSettledSearch(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  const read = useCallback(async (signal: AbortSignal, cursor?: string) => {
    const page = await api.listSkills(projectId, signal, cursor, { search: settledSearch, category, source });
    if (!signal.aborted && !filtersApplied && !cursor) setCatalogTotal({ projectId, total: page.total });
    return page;
  }, [projectId, revision, settledSearch, category, source, filtersApplied]);
  useEffect(() => {
    if (!filtersApplied) return;
    const controller = new AbortController();
    void api.listSkills(projectId, controller.signal, undefined, { pageSize: 1 }).then(
      page => { if (!controller.signal.aborted) setCatalogTotal({ projectId, total: page.total }); },
      () => {},
    );
    return () => controller.abort();
  }, [projectId, revision, filtersApplied]);
  const { result, page, loading, pageError, loadMore } = useCursorPages(read, item => item.name);
  const entries = page?.items;
  function closeSelection() {
    setSelection(undefined);
    if (!linkedSelection) return;
    const url = new URL(window.location.href);
    url.searchParams.delete('openSkill');
    url.searchParams.delete('openVersion');
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
  }

  function createSkill() {
    setMethod('upload');
    setUploaded(undefined);
    setCreateOpen(true);
    dialog.current?.showModal();
  }


  return <>
    <WorkspaceTopBar title={t('nav.skillManagement')} actions={
      <Button size="sm" variant="outline" asChild><Link href="/skills">{t('skillWorkbench.skillWorkbench.skillWorkbench')}</Link></Button>
    } />
    <dialog ref={dialog} aria-labelledby="skill-create-dialog-title" aria-describedby="skill-create-dialog-help"
      onClose={() => { if (!dialog.current?.open) setCreateOpen(false); }}
      onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}
      className="m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-[560px] overflow-hidden rounded-lg border border-card-border bg-card p-0 text-foreground shadow-lg backdrop:bg-[var(--overlay-bg)]">
      <div className="flex max-h-[90dvh] flex-col">
        <header className="relative flex shrink-0 flex-col gap-1.5 border-b border-border px-5 py-4">
          <h2 id="skill-create-dialog-title" className="pr-7 text-lg font-semibold leading-none">{t('skills.management.create')}</h2>
          <p id="skill-create-dialog-help" className="text-sm text-foreground-muted">{t('optimization.parity.createSkillHelp')}</p>
          <button type="button" aria-label={t('common.close')} onClick={() => dialog.current?.close()}
            className="absolute right-4 top-4 rounded-sm opacity-70 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <X className="size-4" aria-hidden />
          </button>
        </header>
        <div className="flex flex-col gap-4 overflow-y-auto bg-background-secondary px-5 py-4">
          <div role="radiogroup" aria-label={t('skills.skillLibraryActions.createMethod')} className={cn('grid gap-2', enterpriseEnabled ? 'grid-cols-3' : 'grid-cols-2')}>
            <MethodPickerTile icon={FolderUp} title={t('skills.management.upload')} description={t('skill.uploadDescription')}
              selected={method === 'upload'} onSelect={() => setMethod('upload')} />
            <MethodPickerTile icon={Sparkles} title={t('skills.management.generate')} description={t('optimization.parity.generateSkillHelp')}
              selected={method === 'generate'} onSelect={() => setMethod('generate')} />
            {enterpriseEnabled && <MethodPickerTile icon={RefreshCw} title={t('skills.management.sync')} description={t('optimization.parity.syncSkillHelp')}
              selected={method === 'sync'} onSelect={() => setMethod('sync')} />}
          </div>
          <div className="rounded-lg border border-border bg-card px-4 py-4">
            {createOpen && method === 'upload' && <SkillImport projectId={projectId} onUploaded={(name, version) => {
              dialog.current?.close();
              setUploaded({ name, version });
              refresh(value => value + 1);
            }} />}
            {method === 'generate' && <div className="flex flex-col gap-3">
              <p className="rounded-md border border-primary-border bg-primary-subtle px-3 py-2 text-xs text-foreground-secondary">
                {t('skills.skillLibraryActions.generatorDescription')}
              </p>
              <Button asChild size="lg" className="w-full">
                <Link href="/skill-generator" onNavigate={() => dialog.current?.close()}>
                  <Sparkles className="size-4" aria-hidden />
                  {t('skills.skillLibraryActions.openGenerator')}
                  <ArrowRight className="size-4" aria-hidden />
                </Link>
              </Button>
              <p className="-mt-1 text-center text-[11px] text-foreground-muted">{t('skills.skillLibraryActions.generatorDestination')}</p>
            </div>}
            {createOpen && method === 'sync' && enterpriseEnabled && <SkillEnterpriseSync projectId={projectId} onSynchronized={report => {
              dialog.current?.close();
              setSyncReport(report);
              refresh(value => value + 1);
            }} />}
          </div>
        </div>
      </div>
    </dialog>
    <form className="mb-3 flex flex-wrap items-center gap-3.5 rounded-xl border border-border bg-card px-3.5 py-2.5"
      onSubmit={event => {
        event.preventDefault();
        setSettledSearch(search.trim());
        setCategory(String(new FormData(event.currentTarget).get('category') ?? '').trim());
      }}>
      <div className="min-w-28 shrink-0 border-r border-border pr-2">
        <h2 className="text-sm font-semibold">{t('optimization.skillOptimization.skillList')}</h2>
        <p className="mt-0.5 text-[11px] text-foreground-muted">{t('optimization.parity.manageLocalAndEnterprise')}</p>
      </div>
      <Input name="search" maxLength={100} value={search} onChange={event => setSearch(event.target.value)}
        className="h-8 min-w-36 grow lg:max-w-72" placeholder={t('skills.skillLibrary.nameOrDescription')}
        aria-label={t('skills.skillLibrary.nameOrDescription')} />
      <Input name="category" maxLength={80} placeholder={t('optimization.parity.allCategories')}
        aria-label={t('optimization.parity.allCategories')} className="h-8 w-32" defaultValue={category}
        onBlur={event => setCategory(event.target.value.trim())} />
      <select name="source" value={source} aria-label={t('quality.problems.source')}
        onChange={event => setSource(event.target.value as typeof source)}
        className="h-8 rounded-md border border-border bg-background px-2 text-xs">
        <option value="all">{t('common.all')}</option>
        <option value="uploaded">{t('skills.skillLibrary.uploaded')}</option>
        <option value="generated">{t('skills.skillLibrary.generatedByPlatform')}</option>
      </select>
      {total !== undefined && <span className="text-xs text-foreground-muted">{t('skill.totalSkills')}{' '}
        <strong className="font-mono font-semibold text-foreground">{total.toLocaleString(localeTag)}</strong>
      </span>}
      <Button size="sm" type="button" className="ml-auto" onClick={createSkill}><Plus size={14} aria-hidden />{t('skills.management.create')}</Button>
    </form>
    {uploaded && <p role="status" className="mb-3 text-sm text-success">
      {t('skill.uploadSuccess')}{' '}
      <Link href={skillUrl(uploaded.name, uploaded.version)} prefetch={false} className="underline"
        onNavigate={event => { event.preventDefault(); setSelection(uploaded); }}>{uploaded.name} · v{uploaded.version}</Link>
    </p>}
    {syncReport && <div className="mb-3"><SkillEnterpriseSyncReport report={syncReport} /></div>}
    {!linkedSelection && searchParams.has('openSkillId') && <p role="status" className="mb-3 rounded-md border border-border bg-background-secondary p-3 text-xs text-foreground-secondary">
      {t('skills.skillLibrary.legacySkillLinkUnavailable')}
    </p>}
    {!result && <p role="status" className="py-12 text-center text-xs text-foreground-muted">{t('skills.skillLibrary.loadingSkills')}</p>}
    {result && 'error' in result && <RequestError error={result.error} />}
    {page && <div className="space-y-4">
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,280px),1fr))] gap-3.5">
        {entries?.map(skill => <SkillCatalogCard key={skill.name} projectId={projectId} skill={skill}
          onChanged={() => { setUploaded(undefined); refresh(value => value + 1); }}
          onOpen={(version, tab) => setSelection({ name: skill.name, version, tab })} />)}
        <button type="button" className="flex min-h-40 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-background-secondary px-5 py-8 text-foreground-muted hover:border-primary hover:text-primary" onClick={createSkill}>
          <span className="flex size-10 items-center justify-center rounded-full border border-dashed border-border text-lg" aria-hidden>+</span>
          <span className="text-xs font-medium">{t('skills.management.create')}</span>
          <span className="text-[10px]">{t('optimization.parity.addSkillTile')}</span>
        </button>
        {!entries?.length && <p className="col-span-full py-8 text-center text-xs text-foreground-muted">
          {t(!filtersApplied && total === 0 ? 'skills.skillLibrary.emptyDirectory' : 'skills.skillLibrary.noMatchingSkills')}
        </p>}
      </div>
      {page.nextCursor && <Button variant="outline" onClick={loadMore} disabled={loading}>{loading ? t('optimization.skillOptimization.loading') : t('optimization.skillOptimization.loadMore')}</Button>}
      {pageError && <RequestError error={pageError.details} />}
    </div>}

    {selection && <SkillCatalogDrawer key={JSON.stringify([selection.name, selection.version])} projectId={projectId} selection={selection}
      close={closeSelection} changed={() => refresh(value => value + 1)} removed={() => {
        closeSelection();
        if (uploaded?.name === selection.name) setUploaded(undefined);
        refresh(value => value + 1);
      }} />}
  </>;
}
function MethodPickerTile({ icon: Icon, title, description, selected, onSelect }: {
  icon: typeof FolderUp; title: string; description: string; selected: boolean; onSelect: () => void;
}) {
  return <label
    className={cn('group relative flex flex-col items-start gap-1.5 rounded-lg border p-3 text-left transition-colors',
      'cursor-pointer has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring',
      selected ? 'border-primary bg-primary-subtle ring-1 ring-primary' : 'border-border bg-card hover:border-foreground-muted')}>
    <input type="radio" name="skill-create-method" checked={selected} onChange={onSelect} className="sr-only" />
    <span className="flex w-full items-center justify-between">
      <span className={cn('grid size-8 place-items-center rounded-md transition-colors', selected ? 'bg-primary text-primary-foreground' : 'bg-primary-subtle text-primary')}>
        <Icon className="size-4" aria-hidden />
      </span>
      {selected && <Check className="size-4 text-primary" aria-hidden />}
    </span>
    <span className="text-sm font-semibold text-foreground">{title}</span>
    <span className="text-xs text-foreground-secondary">{description}</span>
  </label>;
}


function VersionContents({ projectId, skill, version, view, reload, versionCreated, versionRemoved, skillRemoved }: {
  projectId: string;
  skill: OptimizationSkill;
  version: number;
  view?: 'files' | 'versions';
  reload: () => void;
  versionCreated: (version: number) => void;
  versionRemoved: () => void;
  skillRemoved: () => void;
}) {
  const { t } = useI18n();
  const [result, setResult] = useState<Result<SkillVersionFiles>>();
  const name = skill.name;
  useEffect(() => {
    const controller = new AbortController();
    api.getVersion(projectId, name, version, controller.signal).then(
      value => { if (!controller.signal.aborted) setResult({ value }); },
      error => { if (!controller.signal.aborted) setResult({ error }); },
    );
    return () => controller.abort();
  }, [projectId, name, version]);

  const summary = skill.versions.find(item => item.version === version);
  const data = result && 'value' in result ? result.value : undefined;
  const actions = data && <SkillVersionActions projectId={projectId} skill={skill} version={version} content={data.content} view={view}
    onChanged={reload} onVersionCreated={versionCreated} onSkillRemoved={skillRemoved} onVersionRemoved={versionRemoved} />;
  const loading = !result && <p role="status" className="text-sm text-foreground-muted">{t('skills.skillLibrary.loadingVersionFiles')}</p>;
  const error = result && 'error' in result && <RequestError error={result.error} />;

  if (view === 'files') return <section className="space-y-3">
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h2 className="font-semibold">{t('skills.skillLibrary.versionFiles')}</h2>
        {data && <p className="text-xs text-foreground-muted">{t('skills.skillLibrary.viewCurrentVersionFiles', {
          version: skillCatalogVersionLabel(summary ?? { version }),
          count: new Set(['SKILL.md', ...data.files]).size,
        })}</p>}
      </div>
      {actions}
    </header>
    {loading}
    {error}
    {data && <SkillVersionSourcePreview projectId={projectId} name={name} version={version} files={data.files} content={data.content} />}
  </section>;

  return (
    <section className="space-y-3">
      {view !== 'versions' && <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold">{t('skills.skillLibrary.versionFiles')}</h2>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline"><Link href={'/skill-history?' + new URLSearchParams({ name })}>{t('web.nav.skillHistory')}</Link></Button>
          <Button asChild variant="outline"><Link href={`/skill-opt/${encodeURIComponent(name)}/${version}`}>{t('optimization.skillOptimization.openOptimizationWorkspace')}</Link></Button>
        </div>
      </div>}
      {summary?.changeLog && <p className="text-sm text-foreground-muted">{summary.changeLog}</p>}
      {loading}
      {error}
      {actions}
      {data && !view && <>
        <SkillFilePreview projectId={projectId} name={name} version={version} files={data.files} content={data.content} />
        <SkillFlowPanel projectId={projectId} name={name} version={version} />
        {skill.canManage && <SkillBenchmarkGeneration projectId={projectId} name={name} version={version} />}
      </>}
    </section>
  );
}

const routingLabels = (t: Translate) => ({ matched: t('skills.skillLibrary.matched'), missed: t('skills.skillLibrary.missed'), unexpected: t('skills.skillLibrary.unexpectedMatch'), not_applicable: t('skills.skillLibrary.noApplicableSamples') });
const outcomeLabels = (t: Translate) => ({ available: t('skills.skillLibrary.evaluated'), pending: t('skills.skillLibrary.awaitingEvaluation'), missing: t('skills.skillLibrary.noEvaluationYet') });

function RunSummary({ items }: { items: SkillLog[] }) {
  const { t } = useI18n();
  const expected = items.filter(item => item.routingStatus === 'matched' || item.routingStatus === 'missed');
  const hits = expected.filter(item => item.routingStatus === 'matched').length;
  const scores = items.flatMap(item => item.outcomeStatus === 'available' && item.score !== undefined ? [item.score] : []);
  return (
    <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-3">
      <div className="rounded-md border border-border p-3"><dt>{t('skills.skillLibrary.loadedRuns')}</dt><dd className="font-medium">{items.length}</dd></div>
      <div className="rounded-md border border-border p-3"><dt>{t('skills.skillLibrary.recallMatches')}</dt><dd className="font-medium">{expected.length ? `${hits} / ${expected.length}` : '—'}</dd></div>
      <div className="rounded-md border border-border p-3">
        <dt>{t('skills.skillLibrary.averageExecutionScore')}</dt><dd className="font-medium">{scores.length ? (scores.reduce((sum, score) => sum + score, 0) / scores.length).toFixed(2) : '—'}</dd>
      </div>
    </dl>
  );
}

function SkillRuns({ projectId, name, version }: {
  projectId: string; name: string; version?: number;
}) {
  const { t } = useI18n();
  const [currentOnly, setCurrentOnly] = useState(false);
  const filter = currentOnly ? version : undefined;
  return <section className="space-y-3">
    <div className="flex items-center justify-between gap-2">
      <h2 className="font-semibold">{t('skills.skillLibrary.relatedRunsAndEvaluations')}</h2>
      <div className="flex flex-wrap items-center gap-2">
        {version !== undefined && <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={currentOnly} onChange={event => setCurrentOnly(event.target.checked)} />{t('skills.skillLibrary.onlyV')}{version}
        </label>}
      </div>
    </div>
    <SkillRunList key={filter ?? 'all'} projectId={projectId} name={name} version={filter} />
  </section>;
}

const runStatuses = (t: Translate) => ({ success: t('skill.successCount'), failed: t('tracePage.statusFailed'), pending: t('optimization.skillHistory.evaluating'), unknown: t('skills.skillLibrary.unknown') });

function SkillRunList({ projectId, name, version }: { projectId: string; name: string; version?: number }) {
  const { localeTag, t } = useI18n();
  const read = useCallback((signal: AbortSignal, cursor?: string) => api.listLogs(projectId, name, signal, cursor, version), [projectId, name, version]);
  const { result, page, loading, pageError, loadMore } = useCursorPages(read, item => item.id);

  return (
    <div className="space-y-3">
      {!result && <p role="status" className="text-sm text-foreground-muted">{t('skills.skillLibrary.loadingExecutions')}</p>}
      {result && 'error' in result && <RequestError error={result.error} />}
      {page && <>
        {!page.items.length ? <p className="text-sm text-foreground-muted">{t('skills.skillLibrary.noRelatedExecutions')}</p> :
          <>
            <RunSummary items={page.items} />
            <ul className="divide-y divide-border rounded-md border border-border">
              {page.items.map(item => (
                <li className="space-y-2 break-words px-3 py-3 text-sm" key={item.id}>
                  <details className="space-y-2">
                    <summary className="cursor-pointer">
                      {item.query || item.id}
                      <span className="ml-2 text-foreground-muted">
                        {item.version !== undefined ? `v${item.version} · ` : ''}{routingLabels(t)[item.routingStatus]} · {outcomeLabels(t)[item.outcomeStatus]}
                        {item.outcomeStatus === 'available' && item.score !== undefined ? ` · ${item.score}` : ''}
                        {item.runStatus && ` · ${runStatuses(t)[item.runStatus]}`}
                      </span>
                    </summary>
                    {item.createdAt && <time className="block text-xs text-foreground-muted" dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString(localeTag)}</time>}
                    {(item.agent || item.durationMs !== undefined) &&
                      <p className="text-xs text-foreground-muted">{[item.agent, item.durationMs === undefined ? undefined :
                        item.durationMs.toLocaleString(localeTag) + ' ms'].filter(Boolean).join(' · ')}</p>}
                    {item.result && <p className="whitespace-pre-wrap">{item.result}</p>}
                    {item.reason && <p className="whitespace-pre-wrap text-foreground-muted">{item.reason}</p>}
                    {item.traceId && <Link className="text-primary hover:underline" href={`/trace/${encodeURIComponent(item.traceId)}`}>{t('skills.skillLibrary.viewTrace')}</Link>}
                  </details>
                </li>
              ))}
            </ul>
          </>}
        {page.nextCursor && <Button variant="outline" onClick={loadMore} disabled={loading}>{loading ? t('optimization.skillOptimization.loading') : t('optimization.skillOptimization.loadMore')}</Button>}
        {pageError && <RequestError error={pageError.details} />}
      </>}
    </div>
  );
}

type RunStatusFilter = 'all' | 'success' | 'failed';
const catalogRunPageSize = 200;
const runToggleGroup = 'inline-flex overflow-hidden rounded-lg border border-border';
const runToggleButton = 'border-l border-border bg-card px-3 py-1.5 text-[11px] font-medium text-foreground-secondary first:border-l-0 hover:bg-background-secondary aria-pressed:bg-primary aria-pressed:text-primary-foreground';
const runBadgeTones = {
  success: 'bg-success-subtle text-success',
  failed: 'bg-error-subtle text-error',
  pending: 'bg-primary-subtle text-primary',
  unknown: 'bg-background-secondary text-foreground-muted',
} as const;
const runStatusFilters = [
  ['all', 'common.all'], ['success', 'tracePage.statusSuccess'], ['failed', 'tracePage.statusFailed'],
] as const;

type CatalogRunTotal = { version: number; count?: number };

function SkillCatalogRuns({ projectId, name, version, onTotalChange }: {
  projectId: string; name: string; version: number; onTotalChange: (total: CatalogRunTotal) => void;
}) {
  const { t } = useI18n();
  const [currentOnly, setCurrentOnly] = useState(true);
  const [status, setStatus] = useState<RunStatusFilter>('all');
  const [agent, setAgent] = useState('');
  const requestedVersion = currentOnly ? version : undefined;
  const reportTotal = useCallback((count?: number) => onTotalChange({ version, count }), [onTotalChange, version]);
  return <section className="space-y-3">
    <div className="flex flex-wrap items-end justify-between gap-2">
      <div>
        <h2 className="text-xs font-semibold">{t('skills.skillLibrary.drawerRuns')} <span className="font-mono text-[11px] font-medium text-foreground-muted">v{version}</span></h2>
        <p className="mt-0.5 text-[11px] text-foreground-muted">{currentOnly
          ? t('skills.skillLibrary.runsCurrentDescription', { version })
          : t('skills.skillLibrary.runsAllDescription')}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className={runToggleGroup} role="group" aria-label={t('skills.skillLibrary.runScope')}>
          {([[true, 'skills.skillLibrary.runCurrentOnly'], [false, 'skills.skillLibrary.runAllVersions']] as const).map(([current, label]) =>
            <button key={label} type="button" className={runToggleButton}
              aria-pressed={currentOnly === current} onClick={() => setCurrentOnly(current)}>{t(label)}</button>)}
        </div>
        <Button size="sm" variant="outline" asChild><Link href={'/skill-history?' + new URLSearchParams({ name })}>{t('web.nav.skillHistory')}</Link></Button>
      </div>
    </div>
    <SkillCatalogRunTable key={requestedVersion ?? 'all'} projectId={projectId} name={name} version={requestedVersion}
      status={status} setStatus={setStatus} agent={agent} setAgent={setAgent} onTotalChange={reportTotal} />
  </section>;
}

function SkillRunEvidence({ item }: { item: SkillLog }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return <details className="mt-1 space-y-1 break-words" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer text-primary">{t('skills.skillLibrary.runEvidence')}</summary>
    {open && <>
      {item.query && <p className="whitespace-pre-wrap">{item.query}</p>}
      <p className="text-foreground-muted">{routingLabels(t)[item.routingStatus]} · {outcomeLabels(t)[item.outcomeStatus]}
        {item.outcomeStatus === 'available' && item.score !== undefined ? ' · ' + item.score : ''}</p>
      {item.result && <p className="whitespace-pre-wrap">{item.result}</p>}
      {item.reason && <p className="whitespace-pre-wrap text-foreground-muted">{item.reason}</p>}
      {item.traceId && <Link className="text-primary hover:underline" href={'/trace/' + encodeURIComponent(item.traceId)}>{t('skills.skillLibrary.viewTrace')}</Link>}
    </>}
  </details>;
}

function SkillCatalogRunTable({ projectId, name, version, status, setStatus, agent, setAgent, onTotalChange }: {
  projectId: string; name: string; version?: number; status: RunStatusFilter; setStatus: (value: RunStatusFilter) => void;
  agent: string; setAgent: (value: string) => void; onTotalChange: (count?: number) => void;
}) {
  const { t, localeTag } = useI18n();
  const read = useCallback((signal: AbortSignal, cursor?: string) =>
    api.listLogs(projectId, name, signal, cursor, version, catalogRunPageSize), [projectId, name, version]);
  const { result, page, loading, pageError, loadMore } = useCursorPages(read, item => item.id);
  const total = typeof page?.total === 'number' && Number.isSafeInteger(page.total) && page.total >= 0
    ? page.total : page && !page.nextCursor ? page.items.length : undefined;
  useEffect(() => { onTotalChange(total); }, [total, onTotalChange]);
  if (!result) return <p role="status" className="text-sm text-foreground-muted">{t('skills.skillLibrary.loadingExecutions')}</p>;
  if ('error' in result) return <RequestError error={result.error} />;
  const items = result.value.items;
  const agents = [...new Set(items.flatMap(item => item.agent ? [item.agent] : []))].sort((a, b) => a.localeCompare(b, localeTag));
  const selectedAgent = agents.includes(agent) ? agent : '';
  const shown = items.filter(item => (status === 'all' || item.runStatus === status) && (!selectedAgent || item.agent === selectedAgent));
  const knownStatus = !items.length || items.some(item => item.runStatus && item.runStatus !== 'unknown');
  const durations = items.flatMap(item => typeof item.durationMs === 'number' && Number.isFinite(item.durationMs) && item.durationMs >= 0 ? [item.durationMs] : []);
  const summaries = [
    ['skills.skillLibrary.runCalls', items.length.toLocaleString(localeTag), ''],
    ['tracePage.statusSuccess', knownStatus ? items.filter(item => item.runStatus === 'success').length.toLocaleString(localeTag) : '—', 'text-success'],
    ['tracePage.statusFailed', knownStatus ? items.filter(item => item.runStatus === 'failed').length.toLocaleString(localeTag) : '—', 'text-error'],
    ['metrics.avgLatency', formatDurationMs(durations.length ? durations.reduce((sum, value) => sum + value, 0) / durations.length : null, localeTag), ''],
  ];
  const statuses = runStatuses(t);
  const columns = ['skills.skillLibrary.runStartedAt', 'tracePage.columnAgent', 'common.version',
    'tracePage.columnStatus', 'tracePage.metricDuration', 'tracePage.columnTraceId'];
  return <div className="space-y-3">
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {summaries.map(([label, value, tone]) => <div key={label} className="rounded-lg border border-border bg-card p-3.5">
        <dt className="text-[10px] uppercase tracking-wide text-foreground-muted">{t(label)}</dt>
        <dd className={cn('mt-1.5 font-mono text-[22px] leading-none font-bold tabular-nums', tone)}>{value}</dd>
      </div>)}
    </dl>
    <div className="flex flex-wrap items-center gap-2.5">
      <div className={runToggleGroup} role="group" aria-label={t('tracePage.columnStatus')}>
        {runStatusFilters.map(([value, label]) => <button key={value} type="button" className={runToggleButton}
          aria-pressed={status === value} onClick={() => setStatus(value)}>{t(label)}</button>)}
      </div>
      <select aria-label={t('tracePage.filterAgent')} value={selectedAgent} onChange={event => setAgent(event.target.value)}
        className="h-8 rounded-md border border-border bg-background px-2 text-sm">
        <option value="">{t('tracePage.filterAgentAll')} ({agents.length})</option>
        {agents.map(value => <option key={value}>{value}</option>)}
      </select>
      <span className="ml-auto text-xs text-foreground-muted">{t('skills.skillLibrary.runShown', { count: shown.length })}</span>
    </div>
    <div className="overflow-x-auto rounded-md border border-border">
      <table className="w-full min-w-[540px] text-left text-xs">
        <thead className="bg-background-secondary text-foreground-muted"><tr>
          {columns.map(label => <th key={label} scope="col" className="px-3 py-2">{t(label)}</th>)}
        </tr></thead>
        <tbody>
          {shown.map(item => <tr key={item.id} className="border-t border-border align-top">
            <td className="whitespace-nowrap px-3 py-2">{item.createdAt ? new Date(item.createdAt).toLocaleString(localeTag) : '—'}</td>
            <td className="px-3 py-2">{item.agent || '—'}</td>
            <td className="px-3 py-2">{item.version === undefined ? '—' : 'v' + item.version}</td>
            <td className="whitespace-nowrap px-3 py-2">
              <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px]', runBadgeTones[item.runStatus ?? 'unknown'])}>
                <span className="size-1.5 rounded-full bg-current" aria-hidden />
                {item.runStatus === 'pending' ? t('tracePage.statusRunning') : statuses[item.runStatus ?? 'unknown']}
              </span>
            </td>
            <td className={cn('whitespace-nowrap px-3 py-2 font-mono', item.runStatus === 'failed' && 'text-warning')}>{formatDurationMs(item.durationMs, localeTag)}</td>
            <td className="px-3 py-2">
              {item.traceId ? <button type="button" className="max-w-40 cursor-copy truncate font-mono" title={item.traceId}
                onClick={() => { if (item.traceId) void copyTraceText(item.traceId).catch(() => {}); }}>{item.traceId}</button> : '—'}
              <SkillRunEvidence item={item} />
            </td>
          </tr>)}
          {!shown.length && <tr><td colSpan={columns.length} className="px-3 py-8 text-center text-foreground-muted">
            {items.length ? t('skills.skillLibrary.noMatchingRuns') : version === undefined
              ? t('skills.skillLibrary.noRelatedExecutions') : t('skills.skillLibrary.noVersionRuns', { version })}
          </td></tr>}
        </tbody>
      </table>
    </div>
    {total !== undefined && total > items.length && <p className="text-center text-[11px] text-foreground-muted">
      {t('skills.skillLibrary.recentRunPage', { loaded: items.length.toLocaleString(localeTag), total: total.toLocaleString(localeTag) })}
    </p>}
    {page?.nextCursor && <Button variant="outline" onClick={loadMore} disabled={loading}>
      {loading ? t('optimization.skillOptimization.loading') : t('optimization.skillOptimization.loadMore')}
    </Button>}
    {pageError && <RequestError error={pageError.details} />}
  </div>;
}

function useSkillVersionStatistics(projectId: string, name: string, enabled: boolean, revision?: string) {
  const read = useCallback((signal: AbortSignal) => api.listVersionStatistics(projectId, name, signal), [projectId, name]);
  const key = revision === undefined ? undefined : JSON.stringify([projectId, name, revision]);
  return useInsightRead(read, enabled, key);
}

function SkillVersionUsage({ version, result }: { version: number; result: ReturnType<typeof useSkillVersionStatistics> }) {
  const { localeTag, t } = useI18n();
  const item = result?.data?.versions.find(row => row.version === version);
  return <section className="space-y-2 rounded-md border border-border p-4 text-sm">
    <h2 className="font-medium">v{version}{' ' + t('skills.skillLibrary.usage')}</h2>
    <InsightReadState state={result} loading={t('skills.skillLibrary.loadingVersionUsage')} />
    {result?.data && !item && <p className="text-foreground-muted">{t('skills.skillLibrary.thisVersionHasNoUsageStatistics')}</p>}
    {item && <>
      <div className="grid gap-2 sm:grid-cols-4">
        <p>{t('skills.skillLibrary.callsInTheLast7Days') + ' '}{item.usage.calls7d}</p><p>{t('skills.skillLibrary.agents') + ' '}{item.usage.agents}</p>
        <p>{t('skills.skillLibrary.successRate') + ' '}{item.usage.successRate === null ? '—' : `${item.usage.successRate}%`}</p>
        <p>{t('skills.skillLibrary.p95Duration') + ' '}{item.usage.p95Latency === null ? '—' : `${item.usage.p95Latency} ms`}</p>
      </div>
      <p className="text-foreground-muted">{t('skills.skillLibrary.callsInTheLast14Days') + ' '}{item.trend.join(' / ')}</p>
      {item.executions.length > 0 && <details>
        <summary className="cursor-pointer">{t('skills.skillLibrary.recentRuns')}</summary>
        <ul className="divide-y divide-border">
          {item.executions.map(execution => <li key={execution.id} className="space-y-1 break-words py-2">
            <p>{new Date(execution.time).toLocaleString(localeTag)} · {execution.agent || 'Agent'} · {execution.status === 'success' ? t('skill.successCount') : t('tracePage.statusFailed')}</p>
            {execution.input && <p>{execution.input}</p>}{execution.output && <p>{execution.output}</p>}
            {execution.traceId && <Link className="text-primary hover:underline" href={`/trace/${encodeURIComponent(execution.traceId)}`}>{t('skills.skillLibrary.viewTrace')}</Link>}
          </li>)}
        </ul>
      </details>}
    </>}
  </section>;
}

function useSkillDefinition(projectId: string, name: string) {
  const [result, setResult] = useState<Result<OptimizationSkill>>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api.getSkill(projectId, name, controller.signal).then(
      value => { if (!controller.signal.aborted) setResult({ value }); },
      error => { if (!controller.signal.aborted) setResult({ error }); },
    );
    return () => controller.abort();
  }, [projectId, name, revision]);

  return {
    result,
    skill: result && 'value' in result ? result.value : undefined,
    reload: () => setRevision(value => value + 1),
  };
}

function SkillVersionLinks({ skill, selected, id }: {
  skill: OptimizationSkill;
  selected: number;
  id?: string;
}) {
  const { t } = useI18n();
  return <nav id={id} aria-label={t('skills.skillLibrary.viewSkillVersions')} className="flex flex-wrap gap-2 text-sm">
    {skill.versions.map(item => <Link key={item.version} href={skillUrl(skill.name, item.version)} prefetch={false}
      aria-current={item.version === selected ? 'page' : undefined}
      className="rounded-md border border-border px-3 py-1.5 hover:border-primary aria-[current=page]:border-primary aria-[current=page]:text-primary">
      v{item.version}{item.version === skill.activeVersion ? t('skills.skillLibrary.currentVersion') : ''}
    </Link>)}
  </nav>;
}

const drawerTabs = [
  { id: 'overview', label: 'skills.skillLibrary.drawerOverview' },
  { id: 'content', label: 'skills.skillLibrary.drawerContent' },
  { id: 'versions', label: 'skills.skillLibrary.drawerVersions' },
  { id: 'runs', label: 'skills.skillLibrary.drawerRuns' },
] as const;
type DrawerTab = typeof drawerTabs[number]['id'];

function SkillCatalogDrawer({ projectId, selection, close, changed, removed }: {
  projectId: string;
  selection: { name: string; version?: number; tab?: DrawerTab };
  close: () => void;
  changed: () => void;
  removed: () => void;
}) {
  const { t, localeTag } = useI18n();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [tab, setDrawerTab] = useState<DrawerTab>(selection.tab ?? 'overview');
  const [readUsage, setReadUsage] = useState(tab === 'overview' || tab === 'versions');
  const [usageRetry, setUsageRetry] = useState(0);
  const [runsTotal, setRunsTotal] = useState<CatalogRunTotal>();
  const [version, setVersion] = useState(selection.version);
  const [updatingVersion, setUpdatingVersion] = useState(false);
  const [versionError, setVersionError] = useState<{ details: unknown }>();
  const versionRequest = useRef<AbortController | null>(null);
  const { name } = selection;
  const { result, skill, reload } = useSkillDefinition(projectId, name);
  const activeVersion = skill?.activeVersion;
  const selected = version ?? activeVersion;
  const versions = skill?.versions.slice().sort((left, right) => right.version - left.version) ?? [];
  const hasSelectedVersion = versions.some(row => row.version === selected);
  const versionRevision = versions.map(row => row.version + ':' + row.createdAt).join(',');
  const usage = useSkillVersionStatistics(projectId, name, readUsage && hasSelectedVersion, versionRevision + ':' + usageRetry);
  const neighbors = selected === undefined ? { older: undefined, newer: undefined } : adjacentSkillVersions(versions, selected);

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => () => versionRequest.current?.abort(), []);
  useEffect(() => {
    if (activeVersion !== undefined) setVersion(current => current ?? activeVersion);
  }, [activeVersion]);

  const refresh = () => { reload(); changed(); };
  const closeDrawer = () => dialog.current?.close();

  function setTab(next: DrawerTab) {
    setDrawerTab(next);
    if (next === 'overview' || next === 'versions') {
      setReadUsage(true);
      if (usage?.error !== undefined) setUsageRetry(value => value + 1);
    }
  }

  async function updateVersion(kind: 'activate' | 'remove', target: number) {
    if (!skill?.canManage || versionRequest.current || target === skill.activeVersion) return;
    if (kind === 'activate' && !canActivateCatalogVersion(skill, target)) return;
    if (kind === 'remove' && !window.confirm(t('skills.skillLibraryActions.deleteV', { name, version: target }))) return;
    const controller = new AbortController();
    versionRequest.current = controller;
    setUpdatingVersion(true);
    setVersionError(undefined);
    try {
      if (kind === 'activate') await api.activate(projectId, name, target, controller.signal);
      else await api.deleteVersion(projectId, name, target, controller.signal);
      if (controller.signal.aborted) return;
      if (kind === 'remove') setVersion(current => current === target ? skill.activeVersion : current);
      refresh();
    } catch (details) {
      if (!controller.signal.aborted) setVersionError({ details });
    } finally {
      versionRequest.current = null;
      if (!controller.signal.aborted) setUpdatingVersion(false);
    }
  }

  const activate = (target: number) => void updateVersion('activate', target);

  return <dialog ref={dialog} aria-labelledby={id} onClose={close}
    onClick={event => { if (event.target === event.currentTarget) closeDrawer(); }}
    onKeyDown={event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented ||
          (event.target instanceof Element && event.target.closest('input,select,textarea,[contenteditable]'))) return;
      const target = event.key === '[' ? neighbors.older : event.key === ']' ? neighbors.newer : undefined;
      if (target === undefined) return;
      event.preventDefault();
      setVersion(target);
    }}
    className="fixed inset-y-0 right-0 left-auto my-0 mr-0 ml-auto h-dvh max-h-none w-[920px] max-w-full overflow-hidden
      border-l border-border bg-background text-foreground shadow-xl backdrop:bg-black/40">
    <div className="flex h-full min-w-0 flex-col">
      <header className="shrink-0 border-b border-border bg-card px-6 pt-5 pb-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            {skill && <div className="mb-1.5 flex flex-wrap items-center gap-2 text-[11px] text-foreground-muted">
              <span>{t('skills.catalogLifecycle.versionCount', { count: versions.length })}</span>
              <span aria-hidden="true">·</span>
              <span>{t('skills.skillLibrary.skillUpdatedAt', { date: formatSkillVersionDate(skill.updatedAt, localeTag) })}</span>
            </div>}
            <h2 id={id} className="break-words font-mono text-[22px] font-bold tracking-tight">{name}</h2>
            {skill && <p className="mt-1 break-words text-[13px] text-foreground-secondary">
              {skill.description || t('skills.skillLibrary.noSkillDescription')}
            </p>}
          </div>
          <Button type="button" size="icon" variant="ghost" autoFocus aria-label={t('common.close')}
            onClick={closeDrawer}><X size={14} aria-hidden /></Button>
        </div>
      </header>
      {skill && versions.length > 0 && selected !== undefined && <SkillCatalogVersionSwitcher skill={skill} versions={versions}
        selected={selected} {...neighbors} busy={updatingVersion} select={setVersion} activate={activate} />}
      {!result && <p role="status" className="border-b border-border bg-background-secondary px-6 py-3 text-[11px] text-foreground-muted">
        {t('skills.skillLibrary.loadingSkillVersions')}
      </p>}
      <div role="tablist" aria-labelledby={id} className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border bg-card px-6">
        {drawerTabs.map(({ id: tabId, label }, index) => {
          const runCount = runsTotal?.version === selected ? runsTotal?.count : undefined;
          const count = tabId === 'versions' ? skill?.versions.length : tabId === 'runs' ? runCount : undefined;
          return <button key={tabId} type="button" role="tab"
            id={id + '-tab-' + tabId} aria-selected={tab === tabId} aria-controls={id + '-panel'}
            tabIndex={tab === tabId ? 0 : -1} onClick={() => setTab(tabId)}
            onKeyDown={event => {
              const numberOfTabs = drawerTabs.length;
              const positions: Partial<Record<string, number>> = {
                ArrowLeft: (index + numberOfTabs - 1) % numberOfTabs,
                ArrowRight: (index + 1) % numberOfTabs, Home: 0, End: numberOfTabs - 1,
              };
              const target = positions[event.key];
              if (target === undefined) return;
              event.preventDefault();
              const next = drawerTabs[target].id;
              setTab(next);
              document.getElementById(id + '-tab-' + next)?.focus();
            }}
            className="group inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 border-transparent px-3 py-2.5
              text-xs font-medium text-foreground-muted aria-selected:border-primary aria-selected:text-primary">
            {t(label)}{count !== undefined && count > 0 && <span className="rounded bg-background-secondary px-1.5 py-px font-mono
              text-[10px] text-foreground-muted group-aria-selected:bg-primary group-aria-selected:text-primary-foreground">
              {count.toLocaleString(localeTag)}
            </span>}
          </button>;
        })}
        {versions.length > 1 && <span aria-hidden="true" className="ml-auto hidden shrink-0 items-center gap-1.5 text-[10px] text-foreground-muted md:flex">
          <kbd className="rounded border border-border bg-background-secondary px-1.5 font-mono">[</kbd>
          <kbd className="rounded border border-border bg-background-secondary px-1.5 font-mono">]</kbd>
          {t('skills.skillLibrary.versionKeyboardHint')}
        </span>}
      </div>
      <div id={id + '-panel'} role="tabpanel" aria-labelledby={id + '-tab-' + tab}
        className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-6">
        {result && 'error' in result && <RequestError error={result.error} />}
        {versionError && <RequestError error={versionError.details} />}
        {skill && !hasSelectedVersion && <p role="status" className="p-12 text-center text-xs text-foreground-muted">
          {t('skills.skillLibrary.versionUnavailable')}
        </p>}
        {skill && selected !== undefined && hasSelectedVersion && <>
          {tab === 'overview' && <>
            <SkillCatalogLifecycle projectId={projectId} skill={skill} version={selected}
              calls7d={usage?.data?.versions.find(item => item.version === selected)?.usage.calls7d}
              onViewContent={() => setTab('content')} onViewVersions={() => setTab('versions')} />
            <SkillFlowPanel key={'flow-' + selected} projectId={projectId} name={name} version={selected} onViewContent={() => setTab('content')} />
            <SkillVersionUsage version={selected} result={usage} />
            {skill.canManage && <SkillBenchmarkGeneration key={'benchmark-' + selected} projectId={projectId} name={name} version={selected} />}
          </>}
          {tab === 'versions' && <SkillCatalogVersionComparison projectId={projectId} skill={skill} selected={selected} select={setVersion}
            statistics={usage?.data?.versions}
            busy={updatingVersion} activate={activate} remove={target => void updateVersion('remove', target)}>
            <VersionContents key={selected} projectId={projectId} skill={skill} version={selected} view="versions"
              reload={refresh} versionCreated={next => { setVersion(next); refresh(); }}
              versionRemoved={() => { setVersion(skill.activeVersion); refresh(); }} skillRemoved={() => { closeDrawer(); removed(); }} />
          </SkillCatalogVersionComparison>}
          {tab === 'content' && <VersionContents key={selected} projectId={projectId} skill={skill} version={selected} view="files"
            reload={refresh} versionCreated={next => { setVersion(next); refresh(); }}
            versionRemoved={() => { setVersion(skill.activeVersion); refresh(); }} skillRemoved={() => { closeDrawer(); removed(); }} />}
          {tab === 'runs' && <SkillCatalogRuns projectId={projectId} name={name} version={selected} onTotalChange={setRunsTotal} />}
        </>}
      </div>
    </div>
  </dialog>;
}

export function SkillLibraryDetail({ projectId, name, version }: { projectId: string; name: string; version?: number }) {
  const { t } = useI18n();
  const router = useRouter();
  const { result, skill, reload } = useSkillDefinition(projectId, name);
  const selected = version ?? skill?.activeVersion;
  const usage = useSkillVersionStatistics(projectId, name, Boolean(skill && selected !== undefined));
  return <>
    <PageHeader title={name} description={skill?.description}
      actions={<Button asChild variant="outline"><Link href="/config/skills">{t('skills.skillLibrary.backToSkillManagement')}</Link></Button>} />
    {!result && <p role="status" className="text-sm text-foreground-muted">{t('skills.skillLibrary.loadingSkills')}</p>}
    {result && 'error' in result && <RequestError error={result.error} />}
    {skill && selected !== undefined && (
      <div className="space-y-6">
        <SkillVersionLinks skill={skill} selected={selected} id="skill-versions" />
        <VersionContents key={selected} projectId={projectId} skill={skill} version={selected} reload={reload}
          versionCreated={next => router.push(skillUrl(name, next))} skillRemoved={() => router.replace('/config/skills')}
          versionRemoved={() => {
            if (version === undefined) reload();
            else router.replace(skillUrl(name));
          }} />
        <SkillVersionUsage version={selected} result={usage} />
        <SkillRuns projectId={projectId} name={name} version={selected} />
      </div>
    )}
  </>;
}
