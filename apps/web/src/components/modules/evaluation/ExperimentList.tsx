'use client';

import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import { ArrowLeftRight, ChevronRight, Search, Ellipsis, FlaskConical, Pin, Plus, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Fragment, useEffect, useId, useState, type CSSProperties } from 'react';
import { EmptyState } from '@/components/shared/feedback/EmptyState';
import { PageContainer } from '@/components/shared/layout/PageContainer';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import { createEvaluationClient, type Experiment } from '@/lib/api/modules/evaluation/evaluation';
import { createExperimentManagementApi } from '@/lib/api/modules/evaluation/experiment-management';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import type { ExperimentAgent } from '@/lib/api/modules/evaluation/evaluation-requests';
import { benchmarkAgentDisplayName, isEnterpriseExperimentTarget } from '@/lib/modules/evaluation/experiment-agent-choices';
import { evaluationPublicText } from '@/lib/shared/evaluation-public-text';
import { ExperimentRenameButton } from './ExperimentRenameButton';
import { scoreText } from './ExperimentReportPresentation';
import { PendingExperimentCancellations } from './PendingExperimentCancellations';
import { useEvaluationMutation } from './useEvaluationMutation';
import { useExperimentAgentCatalog } from './useExperimentAgentCatalog';
import { experimentSkillLabel } from '@/lib/modules/evaluation/experiment-comparison';
import { useSameConfigExperiment } from './useSameConfigExperiment';

import { useExperimentGroups } from './useExperimentGroups';
import { ExperimentComparison } from './ExperimentComparison';
import { useExperimentComparison } from './useExperimentComparison';
import { ExperimentCapture } from './ExperimentCapture';
import { TraceBackflowNotice } from './TraceDatasetBackflow';
import type { BackflowResult } from '@/lib/api/modules/evaluation/dataset-backflow';

const k = 'evaluation.compare.';
const api = createEvaluationClient();
const management = createExperimentManagementApi();

const heading: CSSProperties = {
  textAlign: 'left', padding: '8px 12px', fontSize: 11, fontWeight: 600,
  color: 'var(--foreground-muted)', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap',
};
const cell: CSSProperties = {
  padding: '9px 12px', fontSize: 12, color: 'var(--foreground)',
  borderBottom: '1px solid var(--border)', verticalAlign: 'middle',
};
const numberCell: CSSProperties = { ...cell, textAlign: 'right', fontVariantNumeric: 'tabular-nums' };
const statusLabels = { draft: 'draft', queued: 'queued', running: 'running', completed: 'completed', failed: 'failed', cancelled: 'canceled' } as const;

function StatusChip({ experiment }: { experiment: Experiment }) {
  const { t } = useI18n();
  const { state, listSummary } = experiment;
  const tone = listSummary?.partial || listSummary?.cancellationPending || state === 'running' ? 'amber' :
    state === 'failed' ? 'red' : state === 'completed' ? 'green' : undefined;
  return <span style={{ fontSize: 11, padding: '2px 8px', borderRadius: 10, fontWeight: 500, whiteSpace: 'nowrap',
    background: tone ? `var(--tag-${tone}-bg)` : 'var(--background-secondary)',
    color: tone ? `var(--tag-${tone}-fg)` : 'var(--foreground-secondary)' }}>
    {t(listSummary?.cancellationPending ? 'evaluation.harborReport.stopping' :
      listSummary?.partial ? 'evaluation.experimentList.partial' : 'evaluation.experimentWorkspace.' + statusLabels[state])}
  </span>;
}

function isReliabilityExperiment({ plan }: Experiment) {
  return plan.mode === 'benchmark' && Boolean(plan.reliability);
}

function ExperimentScoreCell({ item }: { item: Experiment }) {
  const { t, localeTag } = useI18n();
  const score = item.listSummary?.overallScore;
  const reliability = isReliabilityExperiment(item);
  return <td style={numberCell} className="whitespace-nowrap">
    {reliability && <span className="mr-2 text-[11px] text-foreground-secondary">{t('evaluation.reliability.overallReliability')}</span>}
    <strong className={score == null ? 'text-foreground-muted' : 'text-primary'}>
      {score == null ? '—' : reliability ? score.toFixed(1) + '%' : scoreText(score, localeTag)}
    </strong>
  </td>;
}

function ExperimentRow({ projectId, item, agentCatalog, onChanged, selection, capture, nested }: {
  nested?: boolean;
  selection: ReturnType<typeof useExperimentComparison>; capture(): void;
  projectId: string; item: Experiment; agentCatalog: readonly ExperimentAgent[]; onChanged: () => void;
}) {
  const router = useRouter();
  const menuId = useId();
  const selected = selection.ids.includes(item.id);
  const baseline = selection.ids[0] === item.id;
  const issue = selection.issues.get(item.id);
  const kind = item.plan.mode === 'score_only' ? 'traceType' : 'datasetType';
  const { t, localeTag } = useI18n();
  const operation = useEvaluationMutation();
  const sameConfig = useSameConfigExperiment(projectId, item.id, operation.run);
  const { plan, listSummary } = item;
  const canCopy = plan.mode !== 'score_only' || !plan.comparison;
  const id = encodeURIComponent(item.id);
  const path = '/experiments/' + id;
  const selectionAgent = plan.mode === 'score_only' ? plan.watch ? ('allAgents' in plan.watch ? t('evaluation.flow.allAgents') : plan.watch.agentName)
      : plan.comparison?.agentName ?? plan.sourceAgent?.agentName : undefined;
  const agent = plan.mode === 'benchmark' && isEnterpriseExperimentTarget(plan)
    ? benchmarkAgentDisplayName(plan, agentCatalog, t('evaluation.experimentList.jiuwenEnterprise'))
    : plan.mode === 'device_execute_then_score' && isEnterpriseExperimentTarget(plan.deviceSelection)
    ? evaluationPublicText(benchmarkAgentDisplayName({ ...plan.deviceSelection, agentLabel: plan.agentLabel }, agentCatalog, t('evaluation.experimentList.jiuwenEnterprise')))
    : selectionAgent ?? listSummary?.agentName ?? (plan.mode === 'benchmark' ? plan.agent : plan.mode === 'device_execute_then_score'
    ? plan.deviceSelection.agent : plan.mode === 'execute_then_score' ? plan.executionTarget : undefined);
  const caseCount = listSummary?.caseCount ?? (plan.mode === 'benchmark' ? plan.caseIds.length : plan.mode === 'score_only' ? plan.evidence.length : undefined);
  const evaluatorCount = plan.mode === 'benchmark' ? 1 + (plan.additionalEvaluators?.length ?? 0) : plan.evaluators.length;
  const team = plan.mode === 'device_execute_then_score' && plan.collaboration?.assetRef;
  const active = ['running', 'queued'].includes(item.state);

  return <tr className={'cursor-pointer transition-colors ' + (selected ? 'bg-primary-subtle' : 'hover:bg-background-secondary')} onClick={() => router.push(path)}>
    <td style={{ ...cell, width: 32 }} onClick={event => event.stopPropagation()}>
      <input type="checkbox" checked={selected} disabled={Boolean(issue)} title={issue || item.name}
        className="size-3.5 cursor-pointer accent-primary disabled:cursor-not-allowed"
        aria-label={t(k + 'choose', { name: item.name })} onChange={() => selection.toggle(item.id)} />
    </td>
    <td style={{ ...cell, fontWeight: 500 }}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        <Link href={path} onClick={event => event.stopPropagation()} className={'break-words hover:text-primary hover:underline ' + (nested ? 'pl-4' : '')}>{item.name}</Link>
        <ExperimentRenameButton experimentId={item.id} projectId={projectId} name={item.name} disabled={operation.busy}
          onRenamed={() => onChanged()} />
      </span>
      {item.skill && <div className={'mt-1 text-[11px] font-normal text-foreground-secondary ' + (nested ? 'pl-4' : '')}>
        {experimentSkillLabel(item, t('evaluation.flow.disabledSkill'))}
        {item.skill.model && ' · ' + item.skill.model}
        {nested && !item.optimization && <span className="ml-1 text-primary">{t(k + 'original')}</span>}
      </div>}
    </td>
    <td style={{ ...cell, color: 'var(--foreground-secondary)' }}>{item.skill?.preset === 'trigger' ? t('evaluation.flow.triggerMetric') : agent ?? '—'}
      {team && <div className="mt-1 break-all text-xs text-foreground-muted">
        {t(team.kind === 'swarm_skill' ? 'team.skill' : 'team.group')} · {team.name} · {team.version || t('team.unknown')}
      </div>}</td>
    <td style={cell}><span className="whitespace-nowrap rounded-full bg-primary-subtle px-2 py-0.5 text-[11px] font-medium text-primary">
      {team ? t('team.cluster') : t(k + kind)}
    </span>
    {selected ? <div className="mt-1 text-[11px] text-primary">
      {baseline ? <span className="flex items-center gap-1"><Pin size={11} />{t(k + 'base')}</span>
        : <button type="button" onClick={event => { event.stopPropagation(); selection.setBase(item.id); }} className="hover:underline">{t(k + 'set')}</button>}
    </div> : issue && <p title={selection.entries.get(item.id)?.error} className="mt-1 text-[11px] text-foreground-muted">{issue}</p>}
    </td>
    <td style={numberCell}>{caseCount ?? '—'}</td>
    <td style={numberCell}>{evaluatorCount}</td>
    <ExperimentScoreCell item={item} />
    <td style={cell}>
      <span className="inline-flex items-center gap-1.5">
        <StatusChip experiment={item} />
        {listSummary?.watchMode === true && <span title={t('evaluation.experimentParity.watchMessage')}
          className="inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium"
          style={{ background: 'var(--tag-green-bg)', color: 'var(--tag-green-fg)' }}>
          <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
          {t('evaluation.experimentParity.watching')}
        </span>}
      </span>
    </td>
    <td style={{ ...cell, color: 'var(--foreground-muted)', whiteSpace: 'nowrap' }}><time dateTime={item.createdAt}>
      {new Date(item.createdAt).toLocaleString(localeTag, { hour12: false })}
    </time></td>
    <td style={{ ...cell, whiteSpace: 'nowrap' }} onClick={event => event.stopPropagation()}>
      <div className="flex items-center gap-2">
        <button type="button" disabled={operation.busy} title={sameConfig.title}
          className="text-primary hover:underline disabled:opacity-50" onClick={() => sameConfig.start(plan.mode === 'benchmark')}>
          {sameConfig.label ?? t('evaluation.experimentList.sameConfiguration')}
        </button>
        {canCopy && (operation.busy ? <span className="text-foreground-muted">{t('evaluation.experimentList.reuseConfiguration')}</span>
          : <Link href={'/experiments/new?reuseFrom=' + id} className="text-primary hover:underline">{t('evaluation.experimentList.reuseConfiguration')}</Link>)}
        <button type="button" popoverTarget={menuId} aria-label={t(k + 'more') + ' · ' + item.name}
          className="rounded p-1 hover:bg-background-tertiary" onClick={event => {
            const box = event.currentTarget.getBoundingClientRect();
            const el = document.getElementById(menuId);
            if (el) {
              el.style.left = Math.max(8, box.right - 174) + 'px';
              el.style.top = (box.bottom + 114 > window.innerHeight ? box.top - 100 : box.bottom + 4) + 'px';
            }
          }}><Ellipsis size={16} /></button>
        <div popover="auto" id={menuId} className="fixed inset-auto m-0 w-[174px] rounded-lg border border-border bg-card p-1 text-xs text-foreground shadow-md [&>button]:block [&>button]:w-full [&>button]:rounded [&>button]:px-3 [&>button]:py-2 [&>button]:text-left [&>button:hover]:bg-background-secondary"
          onClick={event => event.currentTarget.hidePopover()}>
          {plan.mode === 'score_only' && plan.evidence.length > 0 && <button type="button" onClick={capture}>{t(k + 'capture')}</button>}
          <button type="button" disabled={operation.busy} className="text-error hover:underline disabled:opacity-50" onClick={() => {
          if (window.confirm(t(active ? 'evaluation.experimentManagement.deleteThisExperimentRunningTasksWill' : 'evaluation.experimentList.confirmDelete'))) {
            void operation.run('delete', async signal => {
              await management.deleteExperiment(projectId, item.id, signal);
              if (!signal.aborted) onChanged();
            });
          }
        }}>{t(active ? 'evaluation.experimentList.stopAndDelete' : 'common.delete')}</button>
        </div>
      </div>
      {sameConfig.notice && <p role="status" className="mt-2 max-w-sm whitespace-normal text-foreground-muted">{sameConfig.notice}</p>}
      {operation.error && <p role="alert" className="mt-2 max-w-sm whitespace-normal break-words text-error">{operation.error}</p>}
    </td>
  </tr>;
}

export function ExperimentList({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const [items, setItems] = useState<Experiment[]>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [capture, setCapture] = useState<Experiment>();
  const [saved, setSaved] = useState<BackflowResult>();
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('');
  const groups = useExperimentGroups(projectId, items);
  const selection = useExperimentComparison(projectId, groups.visible, revision);
  useEffect(() => {
    const timer = setTimeout(() => { setQuery(search.trim()); setPage(1); }, 250);
    return () => clearTimeout(timer);
  }, [search]);
  const [total, setTotal] = useState(0);
  const agentCatalog = useExperimentAgentCatalog(projectId, items?.some(({ plan }) =>
    (plan.mode === 'benchmark' && isEnterpriseExperimentTarget(plan)) ||
    (plan.mode === 'device_execute_then_score' && isEnterpriseExperimentTarget(plan.deviceSelection))) ?? false);
  useEffect(() => {
    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polling = false;
    async function load() {
      try {
        const offset = (page - 1) * pageSize;
        const payload = await api.listExperiments(projectId, request.signal, { offset, limit: pageSize, group: 'task', search: query, kind });
        if (request.signal.aborted) return;
        const next = payload.total === undefined ? [...payload.items]
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)).slice(offset, offset + pageSize)
          : payload.items;
        const totalItems = payload.total ?? payload.items.length;
        setTotal(totalItems);
        const lastPage = Math.max(1, Math.ceil(totalItems / pageSize));
        if (page > lastPage) {
          setItems(undefined);
          setPage(lastPage);
          return;
        }
        setItems(next);
        setError('');
        polling = next.some(item => item.listSummary?.watchMode === true || item.listSummary?.cancellationPending ||
          ['draft', 'running', 'queued'].includes(item.state));
        if (polling) timer = setTimeout(() => void load(), 5000);
      } catch (failure) {
        if (request.signal.aborted) return;
        setError(errorMessage(failure));
        if (polling && (!(failure instanceof ApiRequestError) || failure.details.retryable)) {
          timer = setTimeout(() => void load(), 5000);
        }
      }
    }
    void load();
    return () => { request.abort(); clearTimeout(timer); };
  }, [projectId, revision, pageSize, page, query, kind]);

  function refresh() { setRevision(value => value + 1); }
  function showPage(next: number) { if (page !== next) { setItems(undefined); setPage(next); } }
  const create = <Button asChild size="sm"><Link href="/experiments/new"><Plus className="size-3.5" />{t('evaluation.experimentList.new')}</Link></Button>;
  const lastPage = Math.max(1, Math.ceil(total / pageSize));

  function renderRow(item: Experiment, nested = false) {
    return <ExperimentRow key={item.id} item={item} projectId={projectId} agentCatalog={agentCatalog}
      nested={nested} selection={selection} capture={() => setCapture(item)} onChanged={refresh} />;
  }
  if (selection.show) return <ExperimentComparison projectId={projectId} selection={selection} retry={refresh} />;
  const { ids, entries, hint } = selection;
  const hasReliability = groups.visible?.some(isReliabilityExperiment);
  const runName = (id: string) => entries.get(id)?.data?.experiment.name || items?.find(item => item.id === id)?.name || id;
  return <>
    <WorkspaceTopBar title={t('nav.experiments')} actions={create} />
    <PageContainer>
        <div className="mb-4 flex shrink-0 flex-wrap items-center gap-2 text-xs">
          <label className="relative block w-72 max-w-full">
            <Search size={14} aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-foreground-muted" />
            <input type="search" className="block h-8 w-full pl-8!" value={search}
              maxLength={128} aria-label={t(k + 'searchRuns')} placeholder={t(k + 'searchRuns')}
              onChange={event => setSearch(event.target.value)} />
          </label>
          <ChoiceSelect className="h-8 w-36 text-xs" value={kind} label={t(k + 'filter')}
            onValueChange={nextValue => { setKind(nextValue); setPage(1); }}>
            <option value="">{t(k + 'allTypes')}</option>
            <option value="dataset">{t(k + 'datasetType')}</option>
            <option value="trace">{t(k + 'traceType')}</option>
          </ChoiceSelect>
          {ids.length > 0 && <>
            <span className="text-foreground-muted">{t(k + 'selected', { count: ids.length })}</span>
            <button type="button" onClick={selection.clear} className="text-primary hover:underline">{t(k + 'clear')}</button>
          </>}
          <Button size="sm" className="ml-auto" disabled={!selection.ready} onClick={selection.begin}>
            <ArrowLeftRight size={14} />{t(k + 'action')}</Button>
          {ids.length > 0 && <>
            <div className="flex w-full flex-wrap items-center gap-2">
              <label className="flex max-w-full items-center gap-2 font-medium">
                <Pin className="text-primary" size={15} />{t(k + 'baseline')}
                <ChoiceSelect label={t(k + 'baseline')} className="h-8 w-64 max-w-full border-primary-border bg-primary-subtle text-xs text-primary"
                  value={ids[0]} onValueChange={selection.setBase}>
                  {ids.map(id => <option key={id} value={id}>{runName(id)}</option>)}
                </ChoiceSelect>
              </label>
              {ids.map((id, index) => <button key={id} className={'flex max-w-60 items-center gap-1 rounded-md px-2 py-1.5 hover:text-error ' +
                (index ? 'bg-background-secondary' : '')} aria-label={t(k + 'remove', { name: runName(id) })} onClick={() => selection.toggle(id)}>
                {index > 0 && <span className="truncate">{runName(id)}</span>}<X size={12} className="shrink-0" />
              </button>)}
            </div>
            <p className="w-full text-foreground-muted">{hint || t(k + 'checking')}</p>
          </>}
          {selection.error && <p role="alert" className="text-error">{selection.error}
            <button type="button" className="ml-2 underline" onClick={refresh}>{t('evaluation.experimentWorkspace.refresh')}</button></p>}
          {selection.loaded && ids.length > 0 && selection.table.reason && <p role="status">{t(k + selection.table.reason)}</p>}
        </div>
        {capture && <ExperimentCapture projectId={projectId} experiment={capture} onClose={() => setCapture(undefined)}
          onSaved={value => { setCapture(undefined); setSaved(value); }} />}
        {saved && <TraceBackflowNotice result={saved} onDismiss={() => setSaved(undefined)} />}
        <PendingExperimentCancellations projectId={projectId} revision={revision} />
        {error && <p role="alert" className="mb-3 flex shrink-0 items-center gap-2 break-words text-sm text-error">{error}
          <Button variant="outline" size="sm" onClick={refresh}>{t('evaluation.experimentWorkspace.refresh')}</Button>
        </p>}
        <div className="min-w-0 shrink-0 overflow-x-auto rounded-[10px] border border-card-border bg-card">
          {!items && !error && <p role="status" className="p-8 text-center text-xs text-foreground-muted">{t('evaluation.experimentWorkspace.loadingExperiments')}</p>}
          {items && !total && (query || kind) && <p className="p-8 text-center text-sm text-foreground-muted">
            {t(k + 'noMatches')} <button type="button" className="text-primary hover:underline" onClick={() => {
              setSearch(''); setQuery(''); setKind(''); setPage(1);
            }}>{t(k + 'resetFilters')}</button>
          </p>}
          {items && !total && !query && !kind && <EmptyState icon={FlaskConical} title={t('evaluation.experimentWorkspace.noExperimentsYet')}
            description={t('evaluation.experimentList.emptyDescription')} action={create} />}
          {items && total > 0 && <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>
              <th scope="col" style={heading}><span className="sr-only">{t(k + 'pick')}</span></th>
              <th scope="col" style={{ ...heading, minWidth: hasReliability ? 210 : undefined }}>{t('nav.experiments')}</th>
              <th scope="col" style={heading}>{t('evaluation.experimentList.agent')}</th>
              <th scope="col" style={heading}>{t('evaluation.experimentList.type')}</th>
              <th scope="col" style={{ ...heading, textAlign: 'right' }}>{t('evaluation.experimentWorkspace.case')}</th>
              <th scope="col" style={{ ...heading, textAlign: 'right' }}>{t('evaluation.experimentWorkspace.evaluators')}</th>
              <th scope="col" style={{ ...heading, textAlign: 'right' }}>{t(hasReliability
                ? 'evaluation.experimentList.results' : 'evaluation.experimentList.overallScore')}</th>
              <th scope="col" style={heading}>{t('evaluation.experimentWorkspace.status')}</th>
              <th scope="col" style={heading}>{t('evaluation.experimentList.created')}</th>
              <th scope="col" style={heading}>{t('common.action')}</th>
            </tr></thead>
            <tbody>{items.map(item => {
              const task = item.optimization;
              if (!task) return renderRow(item);
              const expanded = groups.open.includes(task.taskId);
              const group = groups.groups.get(task.taskId);
              return <Fragment key={task.taskId}>
                <tr className="bg-background-secondary">
                  <td colSpan={6} style={cell}>
                    <button type="button" className="flex flex-wrap items-center gap-2 text-left hover:text-primary"
                      aria-expanded={expanded} onClick={() => groups.toggle(task.taskId)}>
                      <ChevronRight size={15} className={expanded ? 'rotate-90' : ''} />
                      <strong>{item.skill?.name} · v{item.skill?.version}</strong>
                      <span title={task.taskId}>{t(k + 'task', { id: task.taskId.slice(-8) })}</span>
                      <span className="text-foreground-muted">{t(k + 'round', { round: task.round, count: task.maxRounds })}</span>
                    </button>
                  </td>
                  <ExperimentScoreCell item={item} />
                  <td style={cell}><StatusChip experiment={item} /></td>
                  <td colSpan={2} style={cell} className="text-right">
                    {item.skill && <Link className="text-primary hover:underline" href={'/skill-opt/' + encodeURIComponent(item.skill.name)
                      + '/' + item.skill.version + '?task=' + encodeURIComponent(task.taskId)}>{t(k + 'taskDetails')}</Link>}
                  </td>
                </tr>
                {expanded && <>
                  {(!group || group.error || group.missingSource) && <tr><td colSpan={10} style={cell}>
                    {group?.error || t(group?.missingSource ? k + 'missingSource' : 'common.loading')}
                    {group && <button type="button" onClick={refresh} className="ml-2 text-primary">{t('evaluation.experimentWorkspace.refresh')}</button>}
                  </td></tr>}
                  {group?.rounds.map(row => renderRow(row, true))}
                </>}
              </Fragment>;
            })}</tbody>
          </table>}
        </div>
      {total > 0 && <div className="mt-3 flex shrink-0 flex-wrap items-center justify-end gap-3 text-xs text-foreground-muted">
        <span>{t('evaluation.experimentList.total', { total })}</span>
        <label className="inline-flex items-center gap-1.5">{t('evaluation.experimentList.pageSize')}
          <ChoiceSelect label={t('evaluation.experimentList.pageSize')} className="h-7 w-20 text-xs" value={pageSize}
            onValueChange={nextValue => { setItems(undefined); setPageSize(Number(nextValue)); setPage(1); }}>
            {[10, 20, 50, 100].map(size => <option key={size} value={size}>{size}</option>)}
          </ChoiceSelect>
        </label>
        <Button type="button" size="sm" variant="outline" className="border-border" disabled={page <= 1} onClick={() => showPage(page - 1)}>
          {t('evaluation.benchmarkResultView.previousPage')}
        </Button>
        <span>{page} / {lastPage}</span>
        <Button type="button" size="sm" variant="outline" className="border-border" disabled={page >= lastPage} onClick={() => showPage(page + 1)}>
          {t('evaluation.benchmarkResultView.nextPage')}
        </Button>
      </div>}
    </PageContainer>
  </>;
}
