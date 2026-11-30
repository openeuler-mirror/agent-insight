'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { PageContainer, PageHeader } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';
import { Button } from '@/components/ui/button';
import { createGoalPlusClient, type GoalPlusDetail as GoalDetail, type GoalPlusTraceLink } from '@/lib/api/goal-plus';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createGoalPlusClient();
const refreshIntervalMs = 5_000;
const tabs = (translate: Translate) => ([
  { key: 'overview', label: translate('observation.goal-plus-workspace.overview') }, { key: 'candidates', label: translate('observation.goal-plus-workspace.candidate-channels') },
  { key: 'trace', label: translate('observation.goal-plus-workspace.native-traces') }, { key: 'quality', label: translate('observation.goal-plus-workspace.data-quality') },
] as const);
const completeLabels = (translate: Translate): Record<string, string> => ({ complete: translate('observation.goal-plus-workspace.complete'), collecting: translate('observation.goal-plus-workspace.collecting'), partial: translate('observation.goal-plus-workspace.partially-missing'), unsupported: translate('observation.goal-plus-workspace.not-supported') });

function useGoalPlusResource<T>(read: (signal: AbortSignal) => Promise<T>) {
  const [resource, setResource] = useState<{ data?: T; error?: unknown }>({});
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let busy = false;
    let blocked = false;
    setResource({});
    async function load() {
      if (busy || blocked) return;
      busy = true;
      try {
        const data = await read(controller.signal);
        if (!controller.signal.aborted) setResource({ data });
      } catch (error) {
        if (controller.signal.aborted) return;
        blocked = error instanceof ApiRequestError && error.status >= 400 && error.status < 500 && error.status !== 429;
        setResource(previous => ({ ...previous, error }));
      } finally {
        busy = false;
      }
    }
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    void load();
    const timer = window.setInterval(refreshWhenVisible, refreshIntervalMs);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [read, refresh]);
  return { ...resource, refresh: () => setRefresh(value => value + 1) };
}

function GoalPlusShell({ projectId, title, description, back, children }: {
  projectId: string; title: string; description?: string; back?: boolean; children: ReactNode;
}) {
  const { t: translate } = useI18n();
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <WorkspaceNavigation active="/goal-plus" projectId={projectId} />
      <main className="min-w-0 flex-1">
        <PageContainer>
          <PageHeader title={title} description={description} actions={back && (
            <Link href="/goal-plus" className="text-sm text-primary hover:underline">{translate('observation.goal-plus-workspace.back-to-overview')}</Link>
          )} />
          {children}
        </PageContainer>
      </main>
    </div>
  );
}

function ReadStatus({ fetching, error, retry }: { fetching: boolean; error?: unknown; retry(): void }) {
  const { t: translate } = useI18n();
  if (error !== undefined) {
    return <div role="alert" className="space-y-2 break-words text-sm text-error">
      {error instanceof ApiRequestError && error.details.code === 'ROUTE_NOT_FOUND' && <p>{translate('observation.goal-plus-workspace.the-goal-plus-api-is-unavailable')}</p>}
      <p>{errorMessage(error)}</p>
      {error instanceof ApiRequestError && error.status === 401
        ? <Link href="/login" className="text-primary hover:underline">{translate('observation.goal-plus-workspace.connect-to-project')}</Link>
        : <Button size="sm" variant="outline" onClick={retry}>{translate('observation.goal-plus-workspace.reload')}</Button>}
    </div>;
  }
  return fetching ? <p role="status" className="text-sm text-foreground-muted">{translate('observation.goal-plus-workspace.reading-goal-plus-data')}</p> : null;
}

function Metric({ name, value }: { name: string; value: string | number }) {
  return <div className="rounded-md border border-border bg-background-secondary p-3">
    <dt className="text-sm text-foreground-muted">{name}</dt>
    <dd className="mt-1 text-lg font-semibold">{value}</dd>
  </div>;
}

export function GoalPlusList({ projectId }: { projectId: string }) {
  const { t: translate, localeTag } = useI18n();
  const [sourceId, setSourceId] = useState('');
  const read = useCallback(async (signal: AbortSignal) => {
    const [sources, goals] = await Promise.all([api.sources(projectId, signal), api.goals(projectId, sourceId, signal)]);
    return { sources, goals };
  }, [projectId, sourceId]);
  const { data, error, refresh } = useGoalPlusResource(read);

  return <GoalPlusShell projectId={projectId} title={translate('observation.goal-plus-workspace.goal-plus-observability')} description={translate('observation.goal-plus-workspace.view-orchestration-runs-and-their-native-agent-traces')}>
    <div className="space-y-4">
      {data && <>
        <label className="flex flex-wrap items-center gap-2 text-sm">{translate('observation.goal-plus-workspace.data-sources')}
          <select value={sourceId} className="rounded-md border border-input bg-background p-2" onChange={event => setSourceId(event.target.value)}>
            <option value="">{translate('observation.goal-plus-workspace.all-sources')}</option>
            {data.sources.map(source => <option key={source.sourceId} value={source.sourceId}>{source.label || source.sourceId}</option>)}
          </select>
        </label>
        <dl className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          <Metric name={translate('observation.goal-plus-workspace.objective')} value={data.goals.length} />
          <Metric name={translate('observation.goal-plus-workspace.ongoing')} value={data.goals.filter(goal => !['complete', 'blocked', 'abandoned'].includes(goal.status)).length} />
          <Metric name={translate('observation.goal-plus-workspace.needs-attention')} value={data.goals.filter(goal => ['partial', 'unsupported'].includes(goal.completeness.status)).length} />
          <Metric name={translate('observation.goal-plus-workspace.linked-trace')} value={data.goals.reduce((sum, goal) => sum + goal.completeness.linkedNativeExecutions, 0)} />
        </dl>
        {data.goals.length ? <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full text-left text-sm">
            <thead className="bg-background-secondary">
              <tr>{[translate('observation.goal-plus-workspace.objective'), translate('observation.goal-plus-workspace.phase'), translate('observation.goal-plus-workspace.run-candidate'), translate('observation.goal-plus-workspace.completeness'), 'Trace', translate('observation.goal-plus-workspace.recent-observations')].map(name => <th key={name} className="p-3">{name}</th>)}</tr>
            </thead>
            <tbody>
              {data.goals.map(goal => <tr key={JSON.stringify([goal.source.sourceId, goal.goalPlusId])} className="border-t border-border">
                <td className="p-3">
                  <Link className="break-all font-medium text-primary hover:underline"
                    href={`/goal-plus/${encodeURIComponent(goal.goalPlusId)}?${new URLSearchParams({ sourceId: goal.source.sourceId })}`}>
                    {goal.boundedGoal || goal.goalPlusId}
                  </Link>
                  <p className="text-xs text-foreground-muted">{goal.source.label || goal.source.sourceId} · {goal.goalPlusId}</p>
                </td>
                <td className="p-3">{goal.phase} · {goal.status}</td>
                <td className="p-3">{goal.runs.length} / {goal.runs.reduce((sum, run) => sum + run.candidateCount, 0)}</td>
                <td className="p-3">{completeLabels(translate)[goal.completeness.status] ?? goal.completeness.status}</td>
                <td className="p-3">{goal.completeness.linkedNativeExecutions} / {goal.completeness.expectedNativeExecutions}</td>
                <td className="whitespace-nowrap p-3">{new Date(goal.observedAt).toLocaleString(localeTag)}</td>
              </tr>)}
            </tbody>
          </table>
        </div> : <p className="text-sm text-foreground-muted">{translate('observation.goal-plus-workspace.no-goal-plus-snapshots-yet')}</p>}
      </>}
      <ReadStatus fetching={!data} error={error} retry={refresh} />
    </div>
  </GoalPlusShell>;
}

function TraceLinks({ links }: { links: GoalPlusTraceLink[] }) {
  const { t: translate } = useI18n();
  return <section className="space-y-3">
    {!links.length && <p className="text-sm text-foreground-muted">{translate('observation.goal-plus-workspace.no-native-traces-linked-yet')}</p>}
    <ul className="divide-y divide-border rounded-md border border-border empty:hidden">
      {links.map(({ execution, role, linkState, linkMethod }) => <li key={JSON.stringify([execution.id, role])} className="p-3 text-sm">
        <div className="flex flex-wrap justify-between gap-2">
          <div className="min-w-0">
            <p className="font-medium">{role}</p>
            <p className="break-all text-foreground-muted">{execution.agentName || execution.subagentName || execution.framework || execution.id}</p>
            {execution.taskId && <p className="break-all text-xs text-foreground-muted">{execution.taskId}</p>}
          </div>
          <span className="text-foreground-muted">{linkState} · {linkMethod}</span>
        </div>
        {execution.traceId && <Link href={`/trace/${encodeURIComponent(execution.traceId)}`} className="text-primary hover:underline">{translate('observation.goal-plus-workspace.view-original-trace')}</Link>}
      </li>)}
    </ul>
  </section>;
}

function RunTraceLinks({ projectId, runId, sourceId }: { projectId: string; runId: string; sourceId: string }) {
  const read = useCallback((signal: AbortSignal) => api.runTrace(projectId, runId, sourceId, signal), [projectId, runId, sourceId]);
  const { data, error, refresh } = useGoalPlusResource(read);
  return <div className="pt-2">
    <ReadStatus fetching={!data} error={error} retry={refresh} />
    {data && <TraceLinks links={data.executions} />}
  </div>;
}

function Overview({ goal, projectId, sourceId }: { goal: GoalDetail; projectId: string; sourceId: string }) {
  const { t: translate } = useI18n();
  const [selectedRun, setSelectedRun] = useState<string>();

  const quality = goal.completeness;
  return <div className="space-y-4">
    <dl className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
      <Metric name={translate('observation.goal-plus-workspace.native-execution')} value={`${quality.linkedNativeExecutions} / ${quality.expectedNativeExecutions}`} />
      <Metric name={translate('observation.goal-plus-workspace.iteration-results')} value={`${quality.observedIterations} / ${quality.expectedIterations}`} />
      <Metric name={translate('observation.goal-plus-workspace.work-item')} value={goal.workItems.length} />
      <Metric name={translate('observation.goal-plus-workspace.final-checks')} value={goal.finalChecks.length} />
    </dl>
    <section className="space-y-2 rounded-md border border-border p-4">
      <h2 className="font-medium">{translate('observation.goal-plus-workspace.tasks-and-dependencies')}</h2>
      {!goal.workItems.length && <p className="text-sm text-foreground-muted">{translate('observation.goal-plus-workspace.no-work-item-is-available')}</p>}
      <ul className="divide-y divide-border">
        {goal.workItems.map((item, index) => <li key={item.workItemId ?? item.id ?? index} className="space-y-1 py-2 text-sm">
          <p>{item.title || item.objective || item.route || item.workItemId || item.id}</p>
          <p className="text-foreground-muted">{item.status ?? 'pending'}{" "}{translate('observation.goal-plus-workspace.dependencies')}{" "}{item.dependsOn?.join('、') || '—'}</p>
        </li>)}
      </ul>
    </section>
    <section className="space-y-2 rounded-md border border-border p-4">
      <h2 className="font-medium">{translate('observation.goal-plus-workspace.search-runs')}</h2>
      {!goal.runs.length && <p className="text-sm text-foreground-muted">{translate('observation.goal-plus-workspace.no-execution-records-yet')}</p>}
      <ul className="divide-y divide-border">
        {goal.runs.map(run => <li key={run.runId} className="space-y-1 break-all py-2 text-sm">
          <p>{run.runId} · {run.state}</p>
          <p className="text-foreground-muted">{run.strategy ?? '—'} · {run.metricName ?? '—'} {run.metricDirection}{" "}{translate('observation.goal-plus-workspace.highest-score')}{" "}{run.bestScore ?? '—'}</p>
          <Button size="sm" variant="outline" aria-expanded={selectedRun === run.runId}
            onClick={() => setSelectedRun(current => current === run.runId ? undefined : run.runId)}>{translate('observation.goal-plus-workspace.view-traces-for-this-run')}</Button>
          {selectedRun === run.runId && <RunTraceLinks projectId={projectId} runId={run.runId} sourceId={sourceId} />}
        </li>)}
      </ul>
    </section>
  </div>;
}

function Candidates({ goal }: { goal: GoalDetail }) {
  const { t: translate } = useI18n();
  return <div className="space-y-3">
    {!goal.runs.some(run => run.candidates.length) && <p className="text-sm text-foreground-muted">{translate('observation.goal-plus-workspace.there-are-no-candidate-paths')}</p>}
    {goal.runs.filter(run => run.candidates.length > 0).map(run => <section key={run.runId} className="space-y-2 rounded-md border border-border p-4">
      <h2 className="break-all font-medium">{run.runId} · {run.state}</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        {run.candidates.map(candidate => <article key={candidate.candidateId} className="rounded-md border border-border bg-background-secondary p-3 text-sm">
          <h3 className="break-all font-medium">{candidate.candidateId} · {candidate.status}</h3>
          <p className="text-foreground-muted">{candidate.selectedModel ?? '—'}{" "}{translate('observation.goal-plus-workspace.highest-score')}{" "}{candidate.bestScore ?? '—'}</p>
          <ul className="mt-2 divide-y divide-border">
            {candidate.iterations.map(iteration => <li key={iteration.id} className="flex justify-between gap-2 py-2">
              <span>#{iteration.iteration} · {iteration.disposition ?? translate('observation.goal-plus-workspace.pending-result')}</span><span>{iteration.score ?? '—'}</span>
            </li>)}
          </ul>
        </article>)}
      </div>
    </section>)}
  </div>;
}

function Quality({ goal }: { goal: GoalDetail }) {
  const { t: translate } = useI18n();
  const quality = goal.completeness;
  return <div className="space-y-3">
    <dl className="grid gap-2 sm:grid-cols-3">
      <Metric name={translate('observation.goal-plus-workspace.completeness')} value={completeLabels(translate)[quality.status] ?? quality.status} />
      <Metric name={translate('observation.goal-plus-workspace.time-fidelity')} value={quality.timingFidelity} />
      <Metric name={translate('observation.goal-plus-workspace.content-fidelity')} value={quality.contentFidelity} />
    </dl>
    <h2 className="text-sm font-medium">{translate('observation.goal-plus-workspace.missing-item')}</h2>
    {quality.missingCategories.length
      ? <ul className="list-inside list-disc text-sm">{quality.missingCategories.map(item => <li key={item}>{item}</li>)}</ul>
      : <p className="text-sm text-foreground-muted">{translate('observation.goal-plus-workspace.no-missing-entries-were-found')}</p>}
  </div>;
}

export function GoalPlusDetail({ projectId, goalId, sourceId }: { projectId: string; goalId: string; sourceId?: string }) {
  const { t: translate } = useI18n();
  return <GoalPlusShell projectId={projectId} title={translate('observation.goal-plus-workspace.goal-plus-run-details')} back>
    {sourceId
      ? <GoalPlusRunView key={JSON.stringify([projectId, goalId, sourceId])} projectId={projectId} goalId={goalId} sourceId={sourceId} />
      : <p role="alert" className="text-sm text-error">{translate('observation.goal-plus-workspace.source-id-is-required-select-a-run-from')}</p>}
  </GoalPlusShell>;
}

function GoalPlusRunView({ projectId, goalId, sourceId }: { projectId: string; goalId: string; sourceId: string }) {
  const { t: translate } = useI18n();
  const [tab, setTab] = useState<ReturnType<typeof tabs>[number]['key']>('overview');
  const read = useCallback((signal: AbortSignal) => api.detail(projectId, goalId, sourceId, signal), [projectId, goalId, sourceId]);
  const { data: goal, error, refresh } = useGoalPlusResource(read);
  const traceLinks = useMemo(() => {
    if (!goal) return [];
    const all = [...goal.links, ...goal.runs.flatMap(run => [
      ...run.links, ...run.candidates.flatMap(candidate => candidate.links), ...run.agentSessions.flatMap(session => session.links),
    ])];
    return [...new Map(all.filter(link => link.linkState !== 'superseded')
      .map(link => [JSON.stringify([link.execution.id, link.role]), link])).values()];
  }, [goal]);

  return <div className="space-y-4">
    <ReadStatus fetching={!goal} error={error} retry={refresh} />
    {goal && <>
      <section className="rounded-md border border-border bg-background-secondary p-4">
        <h2 className="break-words font-medium">{goal.boundedGoal || goal.goalPlusId}</h2>
        <p className="break-all text-sm text-foreground-muted">
          {goal.goalPlusId} · r{goal.currentRevision} · {goal.phase} · {goal.status} · {completeLabels(translate)[goal.completeness.status] ?? goal.completeness.status}
        </p>
      </section>
      <nav aria-label={translate('observation.goal-plus-workspace.goal-plus-details')} className="flex flex-wrap gap-2">
        {tabs(translate).map(item => <Button key={item.key} size="sm" variant={tab === item.key ? 'default' : 'outline'}
          aria-pressed={tab === item.key} onClick={() => setTab(item.key)}>{item.label}</Button>)}
      </nav>
      {tab === 'overview' && <Overview goal={goal} projectId={projectId} sourceId={sourceId} />}
      {tab === 'candidates' && <Candidates goal={goal} />}
      {tab === 'trace' && <TraceLinks links={traceLinks} />}
      {tab === 'quality' && <Quality goal={goal} />}
    </>}
  </div>;
}
