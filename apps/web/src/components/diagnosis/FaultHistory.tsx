'use client';

import Link from 'next/link';
import { X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { FaultExecutionDetail, type FaultExecutionReport } from './FaultExecutionDetail';
import { MenuSelect as Filter } from '@/components/ui/menu-select';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { PageContainer, PageToolbar } from '@/components/shell/PageContainer';
import { WorkspaceTopBar } from '@/components/shell/WorkspaceShell';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/feedback/StatusBadge';
import { createFaultHistoryClient, type DiagnosisConversation, type ObservedExecution } from '@/lib/api/fault-history';
import { ApiRequestError, errorMessage } from '@/lib/errors/api-request';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import { diagnosisFormHref, faultHref, faultPageSizes as pageSizes, faultTimeWindows as windows,
  type FaultFilters, type FaultSelector as Selector } from '@/lib/diagnosis-navigation';

const api = createFaultHistoryClient();
const labels = (translate: Translate): Record<string, string> => ({ user: translate('diagnosis.fault-history.user-agent'), system: translate('diagnosis.fault-history.system-agent'), yes: translate('diagnosis.fault-history.yes'), no: translate('diagnosis.fault-history.no'), all: translate('diagnosis.fault-history.all') });
const options = (translate: Translate, values: string[]) => values.map(value => ({ value, label: labels(translate)[value] ?? value }));
const hasFault = (record: ObservedExecution) => record.anomaly === 'abnormal' || record.traceStatus === 'failed' ||
  !!record.faultType?.trim() || !!record.failures?.length || (record.toolCallErrorCount ?? 0) > 0;
const executionPlatform = (record: ObservedExecution) => record.framework ?? record.platform;
const agentNames = (record: ObservedExecution) => [record.agentName, executionPlatform(record), ...(record.agents ?? [])]
  .filter((name): name is string => Boolean(name));

function recordedFailureTypes(record: ObservedExecution) {
  const types = record.failures?.map(failure => failure.type?.trim()).filter((type): type is string => Boolean(type)) ?? [];
  const faultType = record.faultType?.trim();
  return types.length ? types : faultType ? [faultType] : [];
}

function faultSummary(record: ObservedExecution, t: Translate) {
  const types = recordedFailureTypes(record);
  const faultType = record.faultType?.trim();
  if (faultType && !types.includes(faultType)) types.push(faultType);
  if (!types.length && (record.toolCallErrorCount ?? 0) > 0) types.push(t('diagnosis.fault-history.tool-call-errors'));
  if (!types.length && hasFault(record)) types.push(t('diagnosis.fault-history.execution-anomaly'));
  return types;
}

function ReadError({ error, returnTo, retry }: { error: unknown; returnTo: string; retry?(): void }) {
  const { t: translate } = useI18n();
  return <div role="alert" className="space-y-2 break-words text-sm text-error">
    {error instanceof ApiRequestError && error.details.code === 'ROUTE_NOT_FOUND' && <p>{translate('diagnosis.fault-history.this-query-api-is-unavailable')}</p>}
    <p>{errorMessage(error)}</p>
    {error instanceof ApiRequestError && error.status === 401
      ? <Link href={'/login?' + new URLSearchParams({ returnTo })} className="text-primary hover:underline">{translate('diagnosis.fault-history.connect-to-project')}</Link>
      : retry && <Button variant="outline" size="sm" onClick={retry}>{translate('diagnosis.fault-history.reload')}</Button>}
  </div>;
}

export function FaultHistory({ projectId, selector, initialFilters }: {
  projectId: string; selector?: Selector; initialFilters: FaultFilters;
}) {
  const { t } = useI18n();
  const backHref = faultHref(initialFilters);
  const [listHref, setListHref] = useState(backHref);
  const [listVisited, setListVisited] = useState(!selector);
  useEffect(() => {
    if (!selector) setListVisited(true);
  }, [selector]);
  return <main className="flex min-h-0 min-w-0 flex-1 flex-col">
    <WorkspaceTopBar title={t('nav.fault')} actions={!selector && <>
      <Button size="sm" variant="outline" asChild><Link href={`/diagnosis-runs/debug?${new URLSearchParams({ returnTo: listHref })}`}>{t('diagnosis.fault-history.agent-debugging')}</Link></Button>
      <Button size="sm" variant="outline" asChild><Link href={diagnosisFormHref(undefined, listHref)}>{t('diagnosis.fault-history.start-diagnosis')}</Link></Button>
    </>} />
    <PageContainer>
      {selector && <ExecutionHistory key={JSON.stringify(selector)} projectId={projectId} selector={selector}
        backHref={backHref} executionHref={faultHref(initialFilters, selector)} />}
      {(listVisited || !selector) && <div hidden={Boolean(selector)}>
        <ExecutionList projectId={projectId} initialFilters={initialFilters} onListHref={setListHref} />
      </div>}
    </PageContainer>
  </main>;
}

function StatCard({ label, value, sub, accent, truncate }: {
  label: string; value: string; sub?: string; accent?: boolean; truncate?: boolean;
}) {
  return <div className="ai-stat min-w-0">
    <div className="ai-stat-lbl">{label}</div>
    <div className={`ai-stat-val ${truncate ? 'truncate' : ''}`} style={accent ? { color: 'var(--error)' } : undefined}
      title={truncate ? value : undefined}>{value}</div>
    {sub && <div className="ai-stat-d text-foreground-muted">{sub}</div>}
  </div>;
}

function TableCell({ children, truncate }: { children: ReactNode; truncate?: boolean }) {
  return <td className={`px-3 py-[7px] text-[11.5px] ${truncate ? 'truncate' : ''}`}>{children}</td>;
}

function DiagnosisPagination({ page, total, pageSize, onPage, onPageSize }: {
  page: number; total: number; pageSize: number; onPage(value: number): void; onPageSize(value: number): void;
}) {
  const { t } = useI18n();
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const pages = totalPages <= 7 ? Array.from({ length: totalPages }, (_, index) => index + 1)
    : page <= 3 ? [1, 2, 3, 4, '...', totalPages]
      : page >= totalPages - 2 ? [1, '...', totalPages - 3, totalPages - 2, totalPages - 1, totalPages]
        : [1, '...', page - 1, page, page + 1, '...', totalPages];
  const pageButton = 'ai-btn-s min-w-[30px] px-2 py-0.5 text-[11px] disabled:opacity-40';
  return <div className="mt-3 flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-foreground-muted">
    <span>{t('tracePage.pageSummary', { start: String((page - 1) * pageSize + 1), end: String(Math.min(page * pageSize, total)), total: String(total) })}</span>
    <div className="flex flex-wrap items-center gap-1.5">
      <button type="button" className={pageButton} disabled={page <= 1} onClick={() => onPage(page - 1)}
        aria-label={t('diagnosis.fault-history.previous-page')}>‹</button>
      {pages.map((value, index) => typeof value === 'number'
        ? <button key={value} type="button" className={pageButton} onClick={() => onPage(value)}
          aria-current={value === page ? 'page' : undefined} style={value === page ? {
            background: 'var(--primary-subtle)', color: 'var(--primary)', borderColor: 'var(--primary-subtle-border)',
          } : undefined}>{value}</button>
        : <span key={`ellipsis-${index}`} className="px-0.5">{value}</span>)}
      <button type="button" className={pageButton} disabled={page >= totalPages} onClick={() => onPage(page + 1)}
        aria-label={t('diagnosis.fault-history.next-page')}>›</button>
      <select className="ai-chip ml-2 h-6 py-0.5 text-[11px]" aria-label={t('diagnosis.fault-history.rows-per-page')}
        value={pageSize} onChange={event => onPageSize(Number(event.target.value))}>
        {pageSizes.map(value => <option key={value} value={value}>{t('tracePage.pageSize', { n: String(value) })}</option>)}
      </select>
    </div>
  </div>;
}

function ExecutionList({ projectId, initialFilters, onListHref }: {
  projectId: string; initialFilters: FaultFilters; onListHref(href: string): void;
}) {
  const { t, localeTag } = useI18n();
  const router = useRouter();
  const [records, setRecords] = useState<ObservedExecution[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<unknown>();
  const [refresh, setRefresh] = useState(0);
  const [ownership, setOwnership] = useState(initialFilters.ownership);
  const [agent, setAgent] = useState(initialFilters.agent);
  const [skill, setSkill] = useState(initialFilters.skill);
  const [platform, setPlatform] = useState(initialFilters.platform);
  const [fault, setFault] = useState(initialFilters.anomaly);
  const [range, setRange] = useState(initialFilters.range);
  const [page, setPage] = useState(initialFilters.page);
  const [pageSize, setPageSize] = useState(initialFilters.pageSize);

  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError(undefined);
    api.listAll(projectId, controller.signal).then(
      data => { if (!controller.signal.aborted) setRecords(data); },
      failure => { if (!controller.signal.aborted) setError(failure); },
    ).finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [projectId, refresh]);

  const visible = useMemo(() => {
    const cutoff = range === 'all' ? -Infinity : Date.now() - windows[range];
    return records.filter(item =>
      Date.parse(item.timestamp) >= cutoff &&
      (ownership === 'all' || (item.ownership ?? 'user') === ownership) &&
      (agent === 'all' || agentNames(item).includes(agent)) &&
      (skill === 'all' || item.skills?.includes(skill)) &&
      (platform === 'all' || executionPlatform(item) === platform) &&
      (fault === 'all' || hasFault(item) === (fault === 'yes')),
    ).sort((left, right) => Date.parse(right.timestamp) - Date.parse(left.timestamp));
  }, [records, ownership, agent, skill, platform, fault, range]);
  const names = new Set(records.flatMap(agentNames));
  if (agent !== 'all') names.add(agent);
  const skills = [...new Set(records.flatMap(record => record.skills ?? []))].sort();
  const platforms = [...new Set(records.map(executionPlatform).filter((value): value is string => Boolean(value)))].sort();
  const anomalyCount = visible.filter(hasFault).length;
  const failureCounts = new Map<string, number>();
  for (const record of visible) {
    for (const type of recordedFailureTypes(record)) failureCounts.set(type, (failureCounts.get(type) ?? 0) + 1);
  }
  const ranked = [...failureCounts].sort((left, right) => right[1] - left[1]).slice(0, 6);
  const currentPage = Math.min(page, Math.max(1, Math.ceil(visible.length / pageSize)));
  const pageItems = visible.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const filters = { ownership, agent, skill, platform, anomaly: fault, range, page: busy || error !== undefined ? page : currentPage, pageSize };
  const currentHref = faultHref(filters);

  useEffect(() => { onListHref(currentHref); }, [currentHref, onListHref]);

  function update(setValue: (value: string) => void) {
    return (value: string) => { setValue(value); setPage(1); };
  }

  function reset() {
    setOwnership('all'); setAgent('all'); setSkill('all');
    setPlatform('all'); setFault('all'); setRange('all'); setPage(1);
  }

  return <div>
    <div className="mb-3 grid grid-cols-2 gap-[9px] lg:grid-cols-4">
      <StatCard label={t('diagnosis.fault-history.total-runs')} value={String(visible.length)}
        sub={t('diagnosis.fault-history.of-runs', { total: String(records.length) })} />
      <StatCard label={t('diagnosis.fault-history.anomaly-types-label')} value={String(ranked.length)} />
      <StatCard label={t('diagnosis.fault-history.top-anomaly')} value={ranked[0]?.[0] ?? '—'} sub={ranked[0] && String(ranked[0][1])} truncate />
      <StatCard label={t('diagnosis.fault-history.anomaly-runs')} value={String(anomalyCount)} accent />
    </div>
    <PageToolbar className="rounded-md border border-border bg-background-secondary p-2">
      <Filter title={t('nav.filterAgentOwnership')} value={ownership} active={ownership !== 'all'} choices={options(t, ['all', 'user', 'system'])} change={update(setOwnership)} />
      {names.size > 0 && <Filter title="Agent" value={agent} active={agent !== 'all'} choices={options(t, ['all', ...[...names].sort()])} change={update(setAgent)} />}
      {skills.length > 0 && <Filter title="Skill" value={skill} active={skill !== 'all'} choices={options(t, ['all', ...skills])} change={update(setSkill)} />}
      <Filter title={t('diagnosis.fault-history.execution-anomaly')} value={fault} active={fault !== 'all'} choices={options(t, ['all', 'yes', 'no'])} change={update(setFault)} />
      <Filter title={t('diagnosis.fault-history.timestamp')} value={range} active={range !== 'all'} choices={[
        { value: 'all', label: t('common.allTime') }, { value: '30d', label: t('diagnosis.fault-history.lastThirtyDays') },
        { value: '7d', label: t('nav.last7Days') }, { value: '24h', label: t('topbar.last24h') },
        { value: '3h', label: t('diagnosis.fault-history.lastThreeHours') }, { value: '1h', label: t('nav.last1Hour') },
      ].filter(choice => choice.value === range || (choice.value !== '30d' && choice.value !== '3h'))} change={update(setRange)} />
      {platforms.length > 1 && <Filter title={t('diagnosis.fault-history.platform')} value={platform} active={platform !== 'all'} choices={options(t, ['all', ...platforms])} change={update(setPlatform)} />}
      {[ownership, agent, skill, platform, fault, range].some(value => value !== 'all') &&
        <Button variant="ghost" size="sm" onClick={reset} className="ml-auto h-7 text-xs text-foreground-muted">
          <X className="size-3" aria-hidden="true" />{t('diagnosis.fault-history.reset')}
        </Button>}
    </PageToolbar>
    <div className="mb-[9px] flex flex-wrap items-center justify-between gap-2">
      <span className="ai-section-title">{t('diagnosis.fault-history.fault-events')}<span className="ml-2 font-normal text-foreground-muted">{visible.length}</span></span>
      <span className="ai-section-hint">{t(fault === 'yes' ? 'diagnosis.fault-history.only-anomalies' : 'diagnosis.fault-history.all-matches')}</span>
    </div>
    <div className="ai-card shrink-0 overflow-x-auto">
      {error !== undefined ? <div className="px-[18px] py-10"><ReadError error={error} returnTo={currentHref} retry={() => setRefresh(value => value + 1)} /></div>
        : busy ? <div role="status" className="px-[18px] py-10 text-center text-xs text-foreground-muted">{t('common.loading')}</div>
          : !pageItems.length ? <p className="px-[18px] py-10 text-center text-xs text-foreground-muted">{t('diagnosis.fault-history.no-runs')}</p>
            : <table className="w-full min-w-[820px] table-fixed border-collapse text-left">
              <thead className="bg-background-secondary text-[10.5px] text-foreground-muted">
                <tr>
                  {([['Trace ID', 120], ['Agent', 120], [t('diagnosis.fault-history.anomaly-column'), 110],
                    [t('diagnosis.fault-history.task-content'), undefined], [t('diagnosis.fault-history.summary'), 160],
                    [t('diagnosis.fault-history.executed-at'), 170]] as const).map(([title, width]) =>
                    <th key={title} scope="col" className="whitespace-nowrap border-b border-border px-3 py-[7px] font-medium" style={{ width }}>{title}</th>)}
                </tr>
              </thead>
              <tbody>
                {pageItems.map(record => {
                  const href = faultHref(filters, { executionId: record.executionId });
                  const id = record.taskId || record.traceId || record.executionId;
                  const invalid = hasFault(record);
                  const summary = faultSummary(record, t);
                  const name = record.agentName ?? executionPlatform(record) ?? '—';
                  return <tr key={record.executionId} className="cursor-pointer border-b border-[var(--table-row-border)] transition-colors hover:bg-background-secondary"
                    onClick={() => router.push(href, { scroll: false })}>
                    <TableCell><span title={id} className="font-mono text-[10.5px] text-foreground-muted">{id.slice(0, 14)}</span></TableCell>
                    <TableCell truncate><span title={name}>{name}</span></TableCell>
                    <TableCell><StatusBadge status={invalid ? 'error' : 'success'}
                      label={t(invalid ? 'diagnosis.fault-history.yes' : 'diagnosis.fault-history.no')} /></TableCell>
                    <TableCell truncate><Link href={href} scroll={false} title={record.input} onClick={event => event.stopPropagation()}>
                      {record.input || t('tracePage.noQuery')}
                    </Link></TableCell>
                    <TableCell><div className="flex flex-wrap items-center gap-1">{summary.slice(0, 2).map((type, index) =>
                      <span key={`${type}:${index}`} className="ai-badge ai-badge-r text-[9px]">{type}</span>)}
                      {summary.length > 2 && <span className="text-[9px] text-foreground-muted">+{summary.length - 2}</span>}
                    </div></TableCell>
                    <TableCell><span className="font-mono text-[10px] text-foreground-secondary">{new Date(record.timestamp).toLocaleString(localeTag)}</span></TableCell>
                  </tr>;
                })}
              </tbody>
            </table>}
    </div>
    {!busy && error === undefined && visible.length > 0 && <DiagnosisPagination page={currentPage} total={visible.length}
      pageSize={pageSize} onPage={setPage} onPageSize={value => { setPageSize(value); setPage(1); }} />}
  </div>;
}

export function ExecutionHistory({ projectId, selector, backHref, executionHref, report }: {
  projectId: string; selector: Selector; backHref: string; executionHref: string; report?: FaultExecutionReport;
}) {
  const { t: translate } = useI18n();
  const [record, setRecord] = useState<ObservedExecution>();
  const [history, setHistory] = useState<DiagnosisConversation>();
  const [sessionId, selectSession] = useState<string>();
  const [error, setError] = useState<unknown>();
  const [historyError, setHistoryError] = useState<unknown>();
  const [missing, setMissing] = useState(false);
  const [retryExecution, setRetryExecution] = useState(0);
  const [retryHistory, setRetryHistory] = useState(0);
  const sourceMatches = record && (!report || Boolean(record.traceId && report.traceIds.has(record.traceId)));
  const executionId = sourceMatches ? record.executionId : undefined;

  useEffect(() => {
    const controller = new AbortController();
    setError(undefined);
    setMissing(false);
    api.detail(projectId, selector, controller.signal).then(
      execution => {
        if (controller.signal.aborted) return;
        setRecord(execution);
        setMissing(!execution);
      },
      failure => { if (!controller.signal.aborted) setError(failure); },
    );
    return () => controller.abort();
  }, [projectId, selector, retryExecution]);

  useEffect(() => {
    if (!executionId) return;
    const controller = new AbortController();
    setHistoryError(undefined);
    api.session(projectId, executionId, controller.signal, { includeHistory: true, sessionId }).then(
      conversation => { if (!controller.signal.aborted) setHistory(conversation); },
      failure => { if (!controller.signal.aborted) setHistoryError(failure); },
    );
    return () => controller.abort();
  }, [executionId, projectId, retryHistory, sessionId]);

  if (report && (error !== undefined || missing || (record && !sourceMatches))) return <>
    <Button className="mb-3" variant="outline" size="sm" asChild><Link href={backHref}>{translate('common.back')}</Link></Button>
    {report.render()}
  </>;
  if (error !== undefined || missing) return <div className="space-y-3">
    <Button variant="outline" size="sm" asChild><Link href={backHref}>{translate('common.backToList')}</Link></Button>
    {error !== undefined ? <ReadError error={error} returnTo={executionHref} retry={() => setRetryExecution(value => value + 1)} />
      : <p role="alert" className="text-sm text-error">{translate('diagnosis.fault-history.no-such-execution-record-was-found-web-execution')}</p>}
  </div>;
  if (!record) return <p role="status" className="text-sm text-foreground-muted">{translate('diagnosis.fault-history.loading-execution-records')}</p>;
  const conversation = sessionId && sessionId !== history?.session?.id ? undefined : history;
  const refreshHistory = () => setRetryHistory(value => value + 1);
  return <FaultExecutionDetail key={record.executionId} projectId={projectId} record={record} backHref={backHref} executionHref={executionHref} report={report}
    conversation={conversation} historyError={historyError} refreshHistory={refreshHistory} onSession={id => {
      if (id !== sessionId) selectSession(id);
      else refreshHistory();
    }} />;
}
