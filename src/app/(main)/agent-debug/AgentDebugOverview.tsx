'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { X } from 'lucide-react';
import { TraceListPagination, TraceListStat, TraceListStats, TraceListTable } from '@/components/diagnosis/AgentDebugTraceList';
import { AppTopBar } from '@/components/shell/AppTopBar';
import { PageContainer, PageToolbar } from '@/components/shell/PageContainer';
import { Term } from '@/components/text/Term';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { useAuth } from '@/lib/auth/auth-context';
import { apiFetch } from '@/lib/client/api';
import { useLocale } from '@/lib/client/locale-context';
import { latestRunsByTrace, modeLabel, type ModeNames, type RunSummary } from '@/lib/diagnosis/presentation';

const resultLabels = {
  found: ['检出故障', 'Fault found', 'error'], clear: ['未确认故障', 'No confirmed fault', 'success'],
  active: ['进行中', 'In progress', 'running'], failed: ['诊断失败', 'Diagnosis failed', 'error'],
  stopped: ['已终止', 'Stopped', 'cancelled'], unavailable: ['报告不可读', 'Report unavailable', 'warning'],
} as const;

function resultOf(run: RunSummary) {
  if (run.status === 'failed' || run.status === 'stopped') return run.status;
  if (run.status !== 'done') return 'active';
  if (run.findingCount === null) return 'unavailable';
  return run.findingCount > 0 ? 'found' : 'clear';
}

function runHref(run: RunSummary) {
  return '/agent-debug?' + new URLSearchParams({ runId: run.runId, executionId: run.executionId });
}

export function AgentDebugOverview() {
  const { user } = useAuth();
  const { t } = useLocale();
  return <>
    <AppTopBar title={<Term id="agent-debug" label={t('nav.agentDebug')} />} showDefaultActions={false} />
    {user && <Overview key={user} />}
  </>;
}

function Overview() {
  const { t, locale } = useLocale();
  const zh = locale === 'zh';
  const router = useRouter();
  const [runs, setRuns] = useState<RunSummary[]>();
  const [names, setNames] = useState<ModeNames>({});
  const [loadError, setLoadError] = useState(false);
  const [agent, setAgent] = useState('all');
  const [status, setStatus] = useState('all');
  const [time, setTime] = useState('all');
  const [platform, setPlatform] = useState('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [loadedAt, setLoadedAt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal, cache: 'no-store' } as const;
    async function load(query: string) {
      const response = await apiFetch('/api/agent-debug/runs?' + query, options);
      if (!response.ok) throw new Error('无法读取诊断记录');
      return response.json();
    }
    void load('list=1').then((data: RunSummary[]) => {
      if (!controller.signal.aborted) {
        setRuns(data);
        setLoadedAt(Date.now());
      }
    }).catch(() => { if (!controller.signal.aborted) setLoadError(true); });
    void load('modeNames=1').then((data: ModeNames) => {
      if (!controller.signal.aborted) setNames(data);
    }).catch(() => {});
    return () => controller.abort();
  }, []);

  const traces = latestRunsByTrace(runs ?? []);
  const agents = [...new Set(traces.flatMap(run => run.trace?.agent ? [run.trace.agent] : []))].sort();
  const platforms = [...new Set(traces.flatMap(run => run.trace?.platform ? [run.trace.platform] : []))].sort();
  const matching = traces.filter(run => (agent === 'all' || run.trace?.agent === agent) &&
    (platform === 'all' || run.trace?.platform === platform) && (status === 'all' || resultOf(run) === status) &&
    (time === 'all' || Date.parse(run.trace?.timestamp ?? run.createdAt) >= loadedAt - Number(time) * 3_600_000));
  const modes = new Map<string, number>();
  for (const run of matching) for (const mode of run.modes) modes.set(mode, (modes.get(mode) ?? 0) + 1);
  const topMode = [...modes].sort((a, b) => b[1] - a[1])[0];
  const totalPages = Math.max(1, Math.ceil(matching.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const rows = matching.slice((currentPage - 1) * pageSize, currentPage * pageSize).map(run => {
    const [zhStatus, enStatus, kind] = resultLabels[resultOf(run)];
    const href = runHref(run);
    return { key: run.executionId, traceId: run.executionId, agent: run.trace?.agent, task: run.title,
      timestamp: run.trace?.timestamp ?? run.createdAt, faults: run.modes.map(mode => modeLabel(mode, names)),
      status: { kind, label: zh ? zhStatus : enStatus }, href, onSelect: () => router.push(href) };
  });

  return <PageContainer>
    <TraceListStats>
      <TraceListStat label={zh ? '诊断轨迹' : 'Diagnosed traces'} value={runs ? String(matching.length) : '—'}
        sub={runs ? (zh ? `共 ${traces.length}` : `of ${traces.length}`) : undefined} />
      <TraceListStat label={zh ? '故障模式' : 'Fault modes'} value={runs ? String(modes.size) : '—'} />
      <TraceListStat label={zh ? '主要模式' : 'Top mode'} value={topMode ? modeLabel(topMode[0], names) : '—'}
        sub={topMode ? String(topMode[1]) : undefined} truncate />
      <TraceListStat label={zh ? '检出故障' : 'Faults found'} value={runs ? String(matching.filter(run => resultOf(run) === 'found').length) : '—'} accent="error" />
    </TraceListStats>
    <PageToolbar className="border border-border bg-background-secondary rounded-md p-2 mb-3">
      {agents.length > 0 && <Select label="Agent" value={agent} active={agent !== 'all'}
        options={[{ value: 'all', label: t('common.all') }, ...agents.map(value => ({ value, label: value }))]}
        onChange={value => { setAgent(value); setPage(1); }} />}
      <Select label={zh ? '诊断结果' : 'Diagnosis result'} value={status} active={status !== 'all'}
        options={[{ value: 'all', label: t('common.all') }, ...Object.entries(resultLabels).map(([value, labels]) => ({ value, label: zh ? labels[0] : labels[1] }))]}
        onChange={value => { setStatus(value); setPage(1); }} />
      <Select label={zh ? '时间' : 'Time'} value={time} active={time !== 'all'}
        options={[{ value: 'all', label: t('common.allTime') }, { value: '168', label: t('nav.last7Days') },
          { value: '24', label: t('topbar.last24h') }, { value: '1', label: t('nav.last1Hour') }]}
        onChange={value => { setTime(value); setPage(1); }} />
      {platforms.length > 1 && <Select label={zh ? '平台' : 'Platform'} value={platform} active={platform !== 'all'}
        options={[{ value: 'all', label: t('common.all') }, ...platforms.map(value => ({ value, label: value }))]}
        onChange={value => { setPlatform(value); setPage(1); }} />}
      {[agent, status, time, platform].some(value => value !== 'all') &&
        <Button variant="ghost" size="sm" className="ml-auto text-xs text-foreground-muted h-7" onClick={() => {
          setAgent('all'); setStatus('all'); setTime('all'); setPlatform('all'); setPage(1);
        }}><X className="size-3" />{zh ? '重置' : 'Reset'}</Button>}
    </PageToolbar>
    <div className="mb-[9px] flex justify-between">
      <h1 className="ai-section-title">{zh ? '诊断轨迹清单' : 'Diagnosed traces'}
        {runs && <span className="ml-2 font-normal text-foreground-muted">{matching.length}</span>}
      </h1>
      <span className="ai-section-hint">{zh ? '每条轨迹显示最近一次故障诊断' : 'Latest diagnosis per trace'}</span>
    </div>
    {loadError ? <p role="alert" className="ai-card p-4 text-warning">
      {zh ? '轨迹清单无法加载。' : 'The trace list is unavailable.'}
    </p> : <TraceListTable rows={rows} loading={!runs} locale={locale} statusLabel={zh ? '诊断结果' : 'Result'}
      emptyLabel={zh ? '暂无符合条件的故障诊断轨迹。' : 'No matching diagnosis traces.'} />}
    {matching.length > 0 && <TraceListPagination page={currentPage} totalPages={totalPages} pageSize={pageSize}
      total={matching.length} onPage={setPage} onPageSize={value => { setPageSize(value); setPage(1); }} locale={locale} />}
  </PageContainer>;
}
