'use client';

import { requestUuid } from '@/lib/client/request-uuid';
import { FlaskConical, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { EmptyState } from '@/components/feedback/EmptyState';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceTopBar } from '@/components/shell/WorkspaceShell';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/provider';
import { createBenchmarkClient, type PreparationReference } from '@/lib/api/benchmark';
import { createEvaluationClient, type Experiment } from '@/lib/api/evaluation';
import { createExperimentManagementApi } from '@/lib/api/experiment-management';
import { ApiRequestError, errorMessage } from '@/lib/errors/api-request';
import type { ExperimentAgent } from '@/lib/api/evaluation-requests';
import { benchmarkAgentDisplayName, isEnterpriseExperimentTarget } from '@/lib/experiment-agent-choices';
import { ExperimentRenameButton } from './ExperimentRenameButton';
import { PendingExperimentCancellations } from './PendingExperimentCancellations';
import { useEvaluationMutation } from './useEvaluationMutation';
import { useExperimentAgentCatalog } from './useExperimentAgentCatalog';

const api = createEvaluationClient();
const management = createExperimentManagementApi();
const benchmark = createBenchmarkClient();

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
  const tone = state === 'failed' ? 'red' : state === 'completed' && !listSummary?.partial ? 'green' :
    state === 'running' || listSummary?.partial || listSummary?.cancellationPending ? 'amber' : undefined;
  return <span style={{ fontSize: 11, padding: '2px 8px', borderRadius: 10, fontWeight: 500, whiteSpace: 'nowrap',
    background: tone ? `var(--tag-${tone}-bg)` : 'var(--background-secondary)',
    color: tone ? `var(--tag-${tone}-fg)` : 'var(--foreground-secondary)' }}>
    {t(listSummary?.cancellationPending ? 'evaluation.harborReport.stopping' :
      listSummary?.partial ? 'evaluation.experimentList.partial' : 'evaluation.experimentWorkspace.' + statusLabels[state])}
  </span>;
}

function ExperimentRow({ projectId, item, agentCatalog, onChanged }: {
  projectId: string; item: Experiment; agentCatalog: readonly ExperimentAgent[]; onChanged: () => void;
}) {
  const router = useRouter();
  const { t, localeTag } = useI18n();
  const operation = useEvaluationMutation();
  const [preparing, setPreparing] = useState('');
  const preparationKey = useRef<string>(undefined);
  const { plan, listSummary } = item;
  const id = encodeURIComponent(item.id);
  const path = '/experiments/' + id;
  const selectionAgent = plan.mode === 'score_only' ? plan.watch?.agentName ?? plan.comparison?.agentName : undefined;
  const agent = plan.mode === 'benchmark' && isEnterpriseExperimentTarget(plan)
    ? benchmarkAgentDisplayName(plan, agentCatalog, t('evaluation.experimentList.jiuwenEnterprise'))
    : selectionAgent ?? listSummary?.agentName ?? (plan.mode === 'benchmark' ? plan.agent : plan.mode === 'device_execute_then_score'
    ? plan.deviceSelection.agent : plan.mode === 'execute_then_score' ? plan.executionTarget : undefined);
  const caseCount = listSummary?.caseCount ?? (plan.mode === 'benchmark' ? plan.caseIds.length : plan.mode === 'score_only' ? plan.evidence.length : undefined);
  const evaluatorCount = plan.mode === 'benchmark' ? 1 + (plan.additionalEvaluators?.length ?? 0) : plan.evaluators.length;
  const active = ['running', 'queued'].includes(item.state);
  const overall = listSummary?.overallScore;

  function copy() {
    void operation.run('copy', async (signal, key) => {
      let preparation: PreparationReference | undefined;
      try {
        if (plan.mode === 'benchmark') {
          preparationKey.current ??= requestUuid();
          let current = await benchmark.prepareReuse(projectId, item.id, preparationKey.current, signal);
          while (current.state === 'checking' || current.state === 'preparing') {
            setPreparing(current.message);
            await new Promise(resolve => setTimeout(resolve, 1500));
            signal.throwIfAborted();
            current = await benchmark.preparation(projectId, current.taskId, signal);
          }
          if (current.state === 'ready') preparation = current;
          else if (current.state !== 'skipped') {
            preparationKey.current = undefined;
            throw new Error([current.message, ...current.issues.map(issue => issue.code),
              'EXPERIMENT_ENVIRONMENT_NOT_READY'].filter(Boolean).join(' · '));
          }
        }
        const created = await management.copyExperiment(projectId, item.id, key, signal, preparation);
        preparationKey.current = undefined;
        if (!signal.aborted) router.push('/experiments/' + encodeURIComponent(created.id));
      } finally {
        if (!signal.aborted) setPreparing('');
      }
    });
  }

  return <tr className="cursor-pointer transition-colors hover:bg-background-secondary" onClick={() => router.push(path)}>
    <td style={{ ...cell, fontWeight: 500 }}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        <Link href={path} onClick={event => event.stopPropagation()} className="hover:text-primary hover:underline">{item.name}</Link>
        <ExperimentRenameButton experimentId={item.id} projectId={projectId} name={item.name} disabled={operation.busy}
          onRenamed={() => onChanged()} />
      </span>
    </td>
    <td style={{ ...cell, color: 'var(--foreground-secondary)' }}>{agent ?? '—'}</td>
    <td style={cell}><span className="whitespace-nowrap rounded-full bg-primary-subtle px-2 py-0.5 text-[11px] font-medium text-primary">
      {plan.mode === 'benchmark' ? 'Benchmark' : t('evaluation.experimentList.single')}
    </span></td>
    <td style={numberCell}>{caseCount ?? '—'}</td>
    <td style={numberCell}>{evaluatorCount}</td>
    <td style={{ ...numberCell, fontWeight: 700, color: typeof overall === 'number' ? 'var(--primary)' : 'var(--foreground-muted)' }}>
      {typeof overall === 'number' ? overall.toLocaleString(localeTag, { maximumFractionDigits: 1 }) : '—'}
    </td>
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
        <button type="button" disabled={operation.busy}
          className="text-primary hover:underline disabled:opacity-50" onClick={copy}>{t('evaluation.experimentList.sameConfiguration')}</button>
        {operation.busy ? <span className="text-foreground-muted">{t('evaluation.experimentList.reuseConfiguration')}</span>
          : <Link href={'/experiments/new?reuseFrom=' + id} className="text-primary hover:underline">{t('evaluation.experimentList.reuseConfiguration')}</Link>}
        <button type="button" disabled={operation.busy} className="text-error hover:underline disabled:opacity-50" onClick={() => {
          if (window.confirm(t(active ? 'evaluation.experimentManagement.deleteThisExperimentRunningTasksWill' : 'evaluation.experimentList.confirmDelete'))) {
            void operation.run('delete', async signal => {
              await management.deleteExperiment(projectId, item.id, signal);
              if (!signal.aborted) onChanged();
            });
          }
        }}>{t(active ? 'evaluation.experimentList.stopAndDelete' : 'common.delete')}</button>
      </div>
      {preparing && <p role="status" className="mt-2 max-w-sm whitespace-normal text-foreground-muted">{preparing}</p>}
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
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState(0);
  const agentCatalog = useExperimentAgentCatalog(projectId, items?.some(({ plan }) =>
    plan.mode === 'benchmark' && isEnterpriseExperimentTarget(plan)) ?? false);
  useEffect(() => {
    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polling = false;
    async function load() {
      try {
        const offset = (page - 1) * pageSize;
        const payload = await api.listExperiments(projectId, request.signal, { offset, limit: pageSize });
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
  }, [projectId, revision, pageSize, page]);

  function refresh() { setRevision(value => value + 1); }
  function showPage(next: number) { if (page !== next) { setItems(undefined); setPage(next); } }
  const create = <Button asChild size="sm"><Link href="/experiments/new"><Plus className="size-3.5" />{t('evaluation.experimentList.new')}</Link></Button>;
  const lastPage = Math.max(1, Math.ceil(total / pageSize));

  return <>
    <WorkspaceTopBar title={t('nav.experiments')} actions={create} />
    <PageContainer>
        <PendingExperimentCancellations projectId={projectId} revision={revision} />
        {error && <p role="alert" className="mb-3 flex shrink-0 items-center gap-2 break-words text-sm text-error">{error}
          <Button variant="outline" size="sm" onClick={refresh}>{t('evaluation.experimentWorkspace.refresh')}</Button>
        </p>}
        <div className="min-w-0 shrink-0 overflow-x-auto rounded-[10px] border border-card-border bg-card">
          {!items && !error && <p role="status" className="p-8 text-center text-xs text-foreground-muted">{t('evaluation.experimentWorkspace.loadingExperiments')}</p>}
          {items && !total && <EmptyState icon={FlaskConical} title={t('evaluation.experimentWorkspace.noExperimentsYet')}
            description={t('evaluation.experimentList.emptyDescription')} action={create} />}
          {items && total > 0 && <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>
              <th scope="col" style={heading}>{t('nav.experiments')}</th>
              <th scope="col" style={heading}>{t('evaluation.experimentList.agent')}</th>
              <th scope="col" style={heading}>{t('evaluation.experimentList.type')}</th>
              <th scope="col" style={{ ...heading, textAlign: 'right' }}>{t('evaluation.experimentWorkspace.case')}</th>
              <th scope="col" style={{ ...heading, textAlign: 'right' }}>{t('evaluation.experimentWorkspace.evaluators')}</th>
              <th scope="col" style={{ ...heading, textAlign: 'right' }}>{t('evaluation.experimentList.overallScore')}</th>
              <th scope="col" style={heading}>{t('evaluation.experimentWorkspace.status')}</th>
              <th scope="col" style={heading}>{t('evaluation.experimentList.created')}</th>
              <th scope="col" style={heading}>{t('common.action')}</th>
            </tr></thead>
            <tbody>{items.map(item => <ExperimentRow
              key={item.id} item={item} projectId={projectId} agentCatalog={agentCatalog} onChanged={refresh} />)}</tbody>
          </table>}
        </div>
      {total > 0 && <div className="mt-3 flex shrink-0 flex-wrap items-center justify-end gap-3 text-xs text-foreground-muted">
        <span>{t('evaluation.experimentList.total', { total })}</span>
        <label className="inline-flex items-center gap-1.5">{t('evaluation.experimentList.pageSize')}
          <select className="rounded-md border border-border bg-card px-1.5 py-0.5 text-foreground" value={pageSize}
            onChange={event => { setItems(undefined); setPageSize(Number(event.target.value)); setPage(1); }}>
            {[20, 50, 100].map(size => <option key={size} value={size}>{size}</option>)}
          </select>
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
