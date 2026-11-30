'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import { SkillBenchmarkGeneration } from './SkillBenchmarkGeneration';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PageHeader } from '@/components/shell/PageContainer';
import { InsightReadState, useInsightRead } from '@/components/evaluation/InsightReadState';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import type { OptimizationSkill, SkillVersionFiles } from '@/lib/api/optimization';
import { createSkillLibraryClient, type SkillLog } from '@/lib/api/skill-library';
import { SkillEnterpriseSync, SkillImport, SkillVersionActions } from './SkillLibraryActions';
import { SkillFilePreview, SkillFlowPanel } from './SkillVersionInspection';

const api = createSkillLibraryClient();
type Result<T> = { value: T } | { error: unknown };
type Page<T> = { items: T[]; nextCursor?: string };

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

function usePages<T>(read: (signal: AbortSignal, cursor?: string) => Promise<Page<T>>, keyOf: (item: T) => string) {
  const [result, setResult] = useState<Result<Page<T>>>();
  const [loading, setLoading] = useState(false);
  const [pageError, setPageError] = useState<{ details: unknown }>();
  const nextRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    read(controller.signal).then(
      value => { if (!controller.signal.aborted) setResult({ value }); },
      error => { if (!controller.signal.aborted) setResult({ error }); },
    );
    return () => {
      controller.abort();
      nextRequest.current?.abort();
    };
  }, [read]);

  async function loadMore() {
    if (!result || 'error' in result || !result.value.nextCursor || nextRequest.current) return;
    const controller = new AbortController();
    nextRequest.current = controller;
    setLoading(true);
    setPageError(undefined);
    const { items, nextCursor } = result.value;
    try {
      const page = await read(controller.signal, nextCursor);
      const existing = new Set(items.map(keyOf));
      if (!controller.signal.aborted) {
        setResult({ value: { items: [...items, ...page.items.filter(item => !existing.has(keyOf(item)))], nextCursor: page.nextCursor } });
      }
    } catch (error) {
      if (!controller.signal.aborted) setPageError({ details: error });
    } finally {
      nextRequest.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  const page = result && 'value' in result ? result.value : undefined;
  return { result, page, loading, pageError, loadMore };
}

function skillUrl(name: string, version?: number) {
  const query = new URLSearchParams({ name });
  if (version !== undefined) query.set('version', String(version));
  return `/skill-detail?${query}`;
}

export function SkillLibraryCatalog({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const [revision, refresh] = useState(0);
  const [filters, setFilters] = useState<{ search: string; category: string; source: 'all' | 'uploaded' | 'generated' }>({
    search: '', category: '', source: 'all',
  });
  const read = useCallback((signal: AbortSignal, cursor?: string) => api.listSkills(projectId, signal, cursor, filters),
    [projectId, revision, filters]);
  const { result, page, loading, pageError, loadMore } = usePages(read, item => item.name);
  const entries = page?.items;

  return <>
    <PageHeader title={t('nav.catalog')} />
    <SkillImport projectId={projectId} onUploaded={(name, version) => router.push(skillUrl(name, version))} />
    <SkillEnterpriseSync projectId={projectId} onSynchronized={() => refresh(value => value + 1)} />
    <form className="flex flex-wrap items-end gap-2 text-sm" onSubmit={event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const source = form.get('source') === 'uploaded' ? 'uploaded' : form.get('source') === 'generated' ? 'generated' : 'all';
      setFilters({ search: String(form.get('search') ?? '').trim(), category: String(form.get('category') ?? '').trim(), source });
    }}>
      <label>{t('skills.skillLibrary.nameOrDescription')}<Input name="search" maxLength={100} /></label>
      <label>{t('dashboard.groupBy')}<Input name="category" maxLength={80} /></label>
      <label>{t('quality.problems.source')}<select className="block rounded-md border border-border bg-background p-2 text-sm" name="source">
        <option value="all">{t('common.all')}</option><option value="uploaded">{t('skills.skillLibrary.uploaded')}</option><option value="generated">{t('skills.skillLibrary.generatedByPlatform')}</option>
      </select></label>
      <Button type="submit" size="sm" variant="outline">{t('skills.skillLibrary.findSkills')}</Button>
    </form>
    {!result && <p role="status" className="text-sm text-foreground-muted">{t('skills.skillLibrary.loadingSkills')}</p>}
    {result && 'error' in result && <RequestError error={result.error} />}
    {page && (
      <div className="space-y-4">
        {!entries?.length ? (
          <p className="text-sm text-foreground-muted">{t('skills.skillLibrary.noMatchingSkills')}</p>
        ) : (
          <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {entries.map(item => <li key={item.name} className="space-y-2 rounded-md border border-border bg-background-secondary p-4">
              <h2 className="break-words font-medium"><Link href={skillUrl(item.name)} className="text-primary hover:underline">{item.name}</Link></h2>
              {item.description && <p className="break-words text-sm text-foreground-muted">{item.description}</p>}
              <p className="text-xs text-foreground-muted">{item.category ? `${item.category} · ` : ''}{' ' + t('skills.skillLibrary.currentVersionV')}{item.activeVersion} · {item.versions.length}{' ' + t('skills.skillLibrary.versions')}</p>
            </li>)}
          </ul>
        )}
        {page.nextCursor && <Button variant="outline" onClick={loadMore} disabled={loading}>{loading ? t('optimization.skillOptimization.loading') : t('optimization.skillOptimization.loadMore')}</Button>}
        {pageError && <RequestError error={pageError.details} />}
      </div>
    )}
  </>;
}

function VersionContents({ projectId, skill, version, reload, versionRemoved }: {
  projectId: string; skill: OptimizationSkill; version: number; reload: () => void; versionRemoved: () => void;
}) {
  const { t } = useI18n();
  const router = useRouter();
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
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold">{t('skills.skillLibrary.versionFiles')}</h2>
        <Button asChild variant="outline"><Link href={`/skill-opt/${encodeURIComponent(name)}/${version}`}>{t('optimization.skillOptimization.openOptimizationWorkspace')}</Link></Button>
      </div>
      {summary?.changeLog && <p className="text-sm text-foreground-muted">{summary.changeLog}</p>}
      {!result ? <p role="status" className="text-sm text-foreground-muted">{t('skills.skillLibrary.loadingVersionFiles')}</p> :
        'error' in result ? <RequestError error={result.error} /> : (
          <div className="space-y-4">
            <SkillVersionActions projectId={projectId} skill={skill} version={version} content={result.value.content}
              onChanged={reload} onVersionCreated={nextVersion => router.push(skillUrl(name, nextVersion))}
              onSkillRemoved={() => router.replace('/skills')} onVersionRemoved={versionRemoved} />
            <SkillFilePreview projectId={projectId} name={name} version={version} files={result.value.files} content={result.value.content} />
            <SkillFlowPanel projectId={projectId} name={name} version={version} />
            {skill.canManage && <SkillBenchmarkGeneration projectId={projectId} name={name} version={version} />}
          </div>
        )}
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

function SkillRuns({ projectId, name, version }: { projectId: string; name: string; version?: number }) {
  const { t } = useI18n();
  const [currentOnly, setCurrentOnly] = useState(false);
  const filter = currentOnly ? version : undefined;
  return <section className="space-y-3">
    <div className="flex items-center justify-between gap-2">
      <h2 className="font-semibold">{t('skills.skillLibrary.relatedRunsAndEvaluations')}</h2>
      {version !== undefined && <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={currentOnly} onChange={event => setCurrentOnly(event.target.checked)} />{t('skills.skillLibrary.onlyV')}{version}
      </label>}
    </div>
    <SkillRunList key={filter ?? 'all'} projectId={projectId} name={name} version={filter} />
  </section>;
}

const runStatuses = (t: Translate) => ({ success: t('skill.successCount'), failed: t('tracePage.statusFailed'), pending: t('optimization.skillHistory.evaluating'), unknown: t('skills.skillLibrary.unknown') });

function SkillRunList({ projectId, name, version }: { projectId: string; name: string; version?: number }) {
  const { localeTag, t } = useI18n();
  const read = useCallback((signal: AbortSignal, cursor?: string) => api.listLogs(projectId, name, signal, cursor, version), [projectId, name, version]);
  const { result, page, loading, pageError, loadMore } = usePages(read, item => item.id);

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

function SkillVersionUsage({ projectId, name, version }: { projectId: string; name: string; version: number }) {
  const { localeTag, t } = useI18n();
  const read = useCallback((signal: AbortSignal) => api.listVersionStatistics(projectId, name, signal), [projectId, name]);
  const result = useInsightRead(read);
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

export function SkillLibraryDetail({ projectId, name, version }: { projectId: string; name: string; version?: number }) {
  const { t } = useI18n();
  const router = useRouter();
  const [result, setResult] = useState<Result<OptimizationSkill>>();
  const [revision, reload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api.getSkill(projectId, name, controller.signal).then(
      value => { if (!controller.signal.aborted) setResult({ value }); },
      error => { if (!controller.signal.aborted) setResult({ error }); },
    );
    return () => controller.abort();
  }, [projectId, name, revision]);

  const skill = result && 'value' in result ? result.value : undefined;
  const selected = version ?? skill?.activeVersion;
  return <>
    <PageHeader title={name} description={skill?.description}
      actions={<Button asChild variant="outline"><Link href="/skills">{t('skills.skillLibrary.backToSkillManagement')}</Link></Button>} />
    {!result && <p role="status" className="text-sm text-foreground-muted">{t('skills.skillLibrary.loadingSkills')}</p>}
    {result && 'error' in result && <RequestError error={result.error} />}
    {skill && selected !== undefined && (
      <div className="space-y-6">
        <nav aria-label={t('skills.skillLibrary.viewSkillVersions')} className="flex flex-wrap gap-2 text-sm">
          {skill.versions.map(item => (
            <Link key={item.version} href={skillUrl(name, item.version)} aria-current={item.version === selected ? 'page' : undefined}
              className="rounded-md border border-border px-3 py-1.5 hover:border-primary aria-[current=page]:border-primary aria-[current=page]:text-primary">
              v{item.version}{item.version === skill.activeVersion ? t('skills.skillLibrary.currentVersion') : ''}
            </Link>
          ))}
        </nav>
        <VersionContents key={selected} projectId={projectId} skill={skill} version={selected} reload={() => reload(value => value + 1)}
          versionRemoved={() => {
            if (version === undefined) reload(value => value + 1);
            else router.replace(skillUrl(name));
          }} />
        <SkillVersionUsage projectId={projectId} name={name} version={selected} />
        <SkillRuns projectId={projectId} name={name} version={selected} />
      </div>
    )}
  </>;
}
