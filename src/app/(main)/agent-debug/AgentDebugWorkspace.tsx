'use client';

import { useEffect, useMemo, useRef, useState, Suspense } from 'react';
import { Loader2, RotateCw, Square } from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useRouter, useSearchParams } from 'next/navigation';
import { AppTopBar } from '@/components/shell/AppTopBar';
import { PageContainer } from '@/components/shell/PageContainer';
import { useAuth } from '@/lib/auth/auth-context';
import { useLocale } from '@/lib/client/locale-context';
import { apiFetch } from '@/lib/client/api';
import { isEarlyExcluded, publishedFindings, reusableTraceRunId, type Artifacts, type CandidateProgress, type ModeNames, type RunActivity, type RunStatus } from '@/lib/diagnosis/presentation';

import { TracePicker } from './TracePicker';
import { TracePortrait } from './TracePortrait';
import { CandidateAnalysis } from './CandidateAnalysis';
import { RootCauseReport } from './RootCauseReport';
import activityStyles from './Activity.module.css';

interface Run { runId: string; executionId: string; createdAt: string; status: RunStatus; anchors: number[]; evaluation?: { experimentId: string; caseId: string }; startedAt?: number; finishedAt?: number; phaseStartedAt?: number; activity?: { phase: number; message: string }; ready: string[]; error?: string; auditTraceTaskId?: string; candidateProgress?: CandidateProgress[] }
const api = '/api/agent-debug/runs';

const tabs = ['轨迹画像', '异常分析', '根因报告'];
const stages = ['轨迹画像', '异常分析', '根因诊断'];
const statuses: Record<RunStatus, string> = { queued: '排队中', running: '诊断中', stopping: '正在终止', stopped: '已终止', failed: '诊断失败', done: '已完成' };
const field = 'rounded-md border border-card-border bg-card px-3 py-2';
const card = 'rounded-xl border border-card-border bg-card p-5';
const detailCard = 'rounded-[9px] border border-card-border bg-card p-5';
const detailBack = 'inline-flex items-center rounded-md border border-border bg-card px-2.5 align-top text-[11px] leading-[18px] text-foreground-secondary hover:bg-background-secondary focus-visible:outline-2 focus-visible:outline-primary';
const detailArtifacts = ['trajectory', 'profile', 'scan', 'review', 'output', 'validation'] as const;
const link = 'text-primary hover:underline';
async function json<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await apiFetch(url, { cache: 'no-store', ...options });
  const value = await res.json();
  if (!res.ok) throw Object.assign(new Error(value.error || '读取失败'), { code: value.code });
  return value;
}

export function AgentDebugWorkspace() {
  const { user } = useAuth();
  const { t } = useLocale();
  return <><AppTopBar title={t("nav.agentDebug")} showDefaultActions={false} />
    {user && <Suspense fallback={<PageContainer>正在加载诊断…</PageContainer>}><Workspace key={user} /></Suspense>}
  </>;
}

function Workspace() {
  const params = useSearchParams();
  const id = params.get('runId');
  const execution = params.get('executionId') ?? '';
  const taskId = params.get('taskId') ?? '';
  const agent = params.get('agent') ?? '';
  const subagents = params.get('scope') === 'subagent';
  const [names, setNames] = useState<ModeNames>({});
  const [catalogError, setCatalogError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    json<ModeNames>(api + '?modeNames=1', { signal: controller.signal })
      .then(setNames).catch(() => { if (!controller.signal.aborted) setCatalogError(true); });
    return () => controller.abort();
  }, []);
  return <PageContainer className="space-y-4 text-sm">
    {catalogError && <p role="status">暂时无法读取故障模式名称，刷新页面可重试。</p>}
    <div><Link href="/agent-debug" className={id || execution || taskId ? detailBack : link}>← 返回轨迹清单</Link></div>
    {id ? <RunDetail key={id} id={id} names={names} /> :
      execution || taskId ? <TraceRunEntry key={JSON.stringify([execution, taskId])} executionId={execution} taskId={taskId} names={names} /> :
        <RunForm key={JSON.stringify([agent, subagents])} agent={agent} subagents={subagents} />}
  </PageContainer>;
}

function TraceRunEntry({ executionId, taskId, names }: { executionId: string; taskId: string; names: ModeNames }) {
  const router = useRouter();
  const [selected, setSelected] = useState<string>();
  const [error, setError] = useState<string>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    async function load() {
      const id = executionId || (await json<{ executionId: string }>(api + '?' + new URLSearchParams({ taskId }), options)).executionId;
      const history = await json<Run[]>(api + '?' + new URLSearchParams({ executionId: id }), options);
      if (controller.signal.aborted) return;
      const runId = reusableTraceRunId(history);
      if (runId) router.replace('/agent-debug?' + new URLSearchParams({ runId, executionId: id }));
      else setSelected(id);
    }
    void load().catch((error: Error) => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [executionId, taskId, router, retry]);

  if (selected) return <RunDetail names={names} selectedTrace={{ executionId: selected, label: taskId || selected }} />;
  if (error) return <div role="alert" className={card + ' flex flex-wrap items-center gap-3'}>
    <span className="text-warning">{error}</span>
    <Button type="button" size="sm" variant="outline" onClick={() => { setError(undefined); setRetry(attempt => attempt + 1); }}>重新读取</Button>
  </div>;
  return <p role="status">正在打开当前轨迹的诊断…</p>;
}

function useStartRun() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string }>();
  const [pendingStart, setPendingStart] = useState<{ executionId: string; rerun: boolean }>();
  const submitting = useRef(false);
  const retry = useRef<{ executionId: string; id: string } | null>(null);
  function requestStart(execution: string, rerun = false) {
    const executionId = execution.trim();
    if (executionId && !submitting.current) setPendingStart({ executionId, rerun });
  }
  async function start() {
    if (!pendingStart || submitting.current) return;
    const { executionId } = pendingStart;
    submitting.current = true;
    setBusy(true); setError(undefined);
    try {
      if (retry.current?.executionId !== executionId && crypto.randomUUID) retry.current = { executionId, id: crypto.randomUUID() };
      const result = await json<Run>(api, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ runId: retry.current?.id, executionId }) });
      retry.current = null;
      router.push('/agent-debug?' + new URLSearchParams({ runId: result.runId, executionId: result.executionId }));
    } catch (e) {
      setError(e as Error & { code?: string });
      submitting.current = false;
      setBusy(false);
    }
  }
  const confirmation = <ConfirmDialog open={!!pendingStart}
    onOpenChange={open => { if (!open) setPendingStart(undefined); }}
    title={pendingStart?.rerun ? '确认重新分析？' : '确认开启分析？'}
    description={pendingStart?.rerun ? '将对这条轨迹创建一次新的诊断，原有报告仍可查看。' : '将对所选轨迹启动一次全轨诊断。'}
    confirmText={pendingStart?.rerun ? '确认重新分析' : '确认开启分析'} onConfirm={start} />;
  return { requestStart, busy, error, confirmation };
}

function StartRunError({ error }: { error: { message: string; code?: string } }) {
  return <p className="text-warning" role="alert">
    {error.message}{error.code === 'DIAGNOSIS_MODEL_REQUIRED' && <> <Link href="/modelconfig/registry" className={link}>打开模型注册</Link></>}
  </p>;
}

function RunForm({ agent, subagents }: { agent: string; subagents: boolean }) {
  const [execution, setExecution] = useState('');
  const { requestStart, busy, error, confirmation } = useStartRun();
  return <div className={card + ' mt-4 space-y-4'}>
    <h2 className="font-semibold">新建诊断</h2>
    <TracePicker agent={agent} subagents={subagents} value={execution} onSelect={setExecution} />
    <form className="flex flex-wrap items-end gap-3 border-t border-card-border pt-4" onSubmit={e => { e.preventDefault(); requestStart(execution); }}>
      <label className="grid min-w-0 flex-1 basis-56 gap-1">执行轨迹<Input className="focus-visible:ring-2 focus-visible:ring-ring" name="executionId" autoComplete="off" placeholder="选择轨迹或输入 executionId" value={execution} required disabled={busy}
        onChange={e => setExecution(e.target.value)} /></label>
      <Button type="submit" aria-haspopup="dialog" disabled={busy || !execution.trim()}>{busy ? '正在创建…' : '开始诊断'}</Button>
    </form>
    {confirmation}
    {error && <StartRunError error={error} />}
  </div>;
}

function LiveActivity({ message, startedAt, finishedAt, active, onOpen }: {
  message: string; startedAt?: number; finishedAt?: number; active: boolean;
  onOpen: (event: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  const elapsed = startedAt === undefined ? undefined :
    Math.max(0, Math.floor(((finishedAt ?? now) - startedAt) / 1000));
  return <button type="button" aria-haspopup="dialog" onClick={onOpen} title={message}
    className="mx-auto mt-1 flex max-w-full min-w-0 items-center justify-center gap-1 rounded-sm text-xs text-foreground-secondary hover:text-primary focus-visible:outline-2 focus-visible:outline-primary">
    {active && <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full border-2 border-primary border-r-transparent motion-safe:animate-spin" />}
    <span aria-live="polite" className="min-w-0 truncate">
      <span key={message} className={activityStyles.activityChange}>
        <span className={active ? activityStyles.activityWave : undefined}>{message}</span>
      </span>
    </span>
    {elapsed !== undefined && <span className="shrink-0 font-mono tabular-nums">{' '}({elapsed}s)</span>}
  </button>;
}

function ActivityHistory({ url, initialPhase, running, failure, onClose, restoreFocus }: {
  url: string; initialPhase: number; running: boolean; failure?: { stage: number; message: string };
  onClose: () => void; restoreFocus: () => void;
}) {
  const [phase, setPhase] = useState(String(initialPhase));
  const [events, setEvents] = useState<RunActivity[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const result = await json<RunActivity[]>(url + '&activity=1', { signal: controller.signal });
        if (!controller.signal.aborted) { setEvents(result); setError(''); }
      } catch (error) {
        if (!controller.signal.aborted) setError((error as Error).message);
      }
      if (running && !controller.signal.aborted) timer = setTimeout(load, 2000);
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [url, running]);
  const visible = events?.filter(event => phase === 'all' || event.phase === Number(phase));
  const stageFailure = failure && (phase === 'all' || phase === String(failure.stage)) ? failure.message : undefined;
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="max-w-2xl" onCloseAutoFocus={event => { event.preventDefault(); restoreFocus(); }}>
      <DialogHeader>
        <DialogTitle>执行历史</DialogTitle>
        <DialogDescription>按时间查看模型的动作和输出摘要。</DialogDescription>
      </DialogHeader>
      <select aria-label="执行历史阶段" className={field + ' w-fit max-w-full'} value={phase} onChange={event => setPhase(event.target.value)}>
        <option value="all">全部阶段</option>
        {stages.map((stage, index) => <option value={index} key={stage}>{stage}</option>)}
      </select>
      {stageFailure && <p role="alert" className="whitespace-pre-wrap text-sm text-warning">{stageFailure}</p>}
      {error ? (error !== stageFailure && <p role="alert" className="text-sm text-warning">{error}</p>) :
        !visible ? <p role="status">正在读取执行历史…</p> :
        visible.length ? <ol className="max-h-[60vh] space-y-2 overflow-y-auto">
          {visible.map((event, index) => <li key={event.at + ':' + index} className="rounded-lg bg-background-secondary p-3">
            <span className="font-mono text-xs text-foreground-secondary">{new Date(event.at).toLocaleTimeString()} · {stages[event.phase]}</span>
            <p className="mt-1 text-sm [overflow-wrap:anywhere]">{event.message}</p>
          </li>)}
        </ol> : <p className="text-sm text-foreground-secondary">该阶段没有已记录的活动。</p>}
    </DialogContent>
  </Dialog>;
}

function RunDetail({ id, names, selectedTrace }: { names: ModeNames } & (
  { id: string; selectedTrace?: never } | { id?: never; selectedTrace: { executionId: string; label: string } }
)) {
  const { requestStart, busy: startPending, error: startError, confirmation } = useStartRun();
  const [run, setRun] = useState<Run>();
  const [data, setData] = useState<Artifacts>({});
  const [error, setError] = useState('');
  const [tab, setTab] = useState(0);
  const [reportFinding, setReportFinding] = useState<number>();
  const [target, setTarget] = useState<{ id: string }>();
  const [portraitStep, setPortraitStep] = useState<number>();
  const [stopError, setStopError] = useState('');
  const [stopPending, setStopPending] = useState(false);
  const [historyPhase, setHistoryPhase] = useState<number>();
  const historyTrigger = useRef<HTMLButtonElement | null>(null);
  const url = id ? api + '?runId=' + encodeURIComponent(id) : '';
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    const loaded = new Set<string>();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const options = { signal: controller.signal };
        const current = await json<Run>(url, options);
        const results = await Promise.allSettled(detailArtifacts
          .filter(key => current.ready.includes(key) && !loaded.has(key))
          .map(async key => [key, await json(url + '&artifact=' + key, options)] as const));
        if (controller.signal.aborted) return;
        const additions = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
        additions.forEach(([key]) => loaded.add(key));
        if (additions.length) setData(prev => ({ ...prev, ...Object.fromEntries(additions) }));
        setRun(previous => previous && (previous.status === 'stopping' || previous.status === 'stopped')
          && (current.status === 'queued' || current.status === 'running') ? previous : current);
        const artifactError = results.find(result => result.status === 'rejected');
        setError(artifactError ? '部分诊断结果暂时无法读取，正在重试。' : '');
        if (!artifactError && (current.status === 'done' || current.status === 'failed' || current.status === 'stopped')) return;
      } catch (e) { if (!controller.signal.aborted) setError((e as Error).message); }
      if (!controller.signal.aborted) timer = setTimeout(poll, 2000);
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [url]);
  async function stop() {
    if (stopPending) return;
    setStopPending(true);
    setStopError('');
    try {
      const result = await json<Run>(url + '&action=stop', { method: 'POST' });
      setRun(previous => previous?.status === 'stopped' || previous?.status === 'done' || previous?.status === 'failed' ? previous : result);
    } catch (error) {
      setStopError((error as Error).message);
    } finally {
      setStopPending(false);
    }
  }
  const findings = useMemo(() => publishedFindings(data.output), [data.output]);
  const events = data.trajectory?.events ?? [];
  function changeTab(next: number) {
    setPortraitStep(undefined);
    setTab(next);
  }
  function showPortraitStep(step: number) {
    setTab(0);
    setPortraitStep(step);
  }
  useEffect(() => {
    if (target) document.getElementById(target.id)?.scrollIntoView({ block: 'center' });
  }, [target]);
  function showFinding(index: number) {
    changeTab(2);
    setReportFinding(index);
    setTarget({ id: 'finding-' + index });
  }
  const hasReviewableCandidates = data.scan?.some(candidate => !isEarlyExcluded(candidate));
  const rootCauseSkipped = hasReviewableCandidates === false;
  const phase = hasReviewableCandidates ? 2 : data.profile ? 1 : 0;
  const completed = [!!data.profile, !!data.scan, !!data.output && !rootCauseSkipped];
  const isExecuting = run?.status === 'running' || run?.status === 'stopping';
  const canStop = run && (run.status === 'queued' || isExecuting);
  const stopping = stopPending || run?.status === 'stopping';
  const canRestart = run && !canStop && !run.evaluation && !run.anchors.length;
  const startExecutionId = selectedTrace?.executionId ?? (canRestart ? run.executionId : undefined);
  const runFailure = run?.error || error;
  return <div className="min-w-0 space-y-4">
    <section aria-labelledby="agent-debug-stages" className="rounded-[9px] border border-card-border bg-card">
      <header className="flex min-h-11 items-center justify-between gap-2 border-b border-border px-3 py-1.5 sm:px-5">
        <h2 id="agent-debug-stages" className="text-sm font-medium">诊断阶段</h2>
        {canStop ? <Button type="button" size="sm" variant="outline" disabled={stopping}
          onClick={() => void stop()} className="shrink-0 text-xs text-error hover:text-error">
          {stopping ? <Loader2 aria-hidden="true" className="size-3.5 motion-safe:animate-spin" /> : <Square aria-hidden="true" className="size-3.5" />}
          {stopping ? '正在终止…' : '终止诊断'}
        </Button> : startExecutionId && <Button type="button" size="sm" variant={id ? 'ghost' : 'default'}
          className={id ? 'shrink-0 text-xs text-foreground-secondary' : 'shrink-0 text-xs'}
          aria-haspopup="dialog" disabled={startPending} onClick={() => requestStart(startExecutionId, !!id)}>
          {startPending ? <Loader2 aria-hidden="true" className="size-3.5 motion-safe:animate-spin" /> :
            id && <RotateCw aria-hidden="true" className="size-3.5" />}
          {startPending ? '正在开启…' : id ? '重新分析' : '开启分析'}
        </Button>}
      </header>
      <nav aria-label="诊断步骤" className="px-3 py-4 sm:px-5">
        <ol className="mx-auto grid max-w-4xl grid-cols-3">{stages.map((name, i) => {
          const done = completed[i];
          const skipped = i === 2 && rootCauseSkipped;
          const current = i === phase && (run?.status === 'running' || run?.status === 'stopping');
          const stopped = i === phase && run?.status === 'stopped';
          const failed = i === phase && (run?.status === 'failed' || (!run && Boolean(error)));
          const queued = i === phase && run?.status === 'queued';
          const stageStatus = skipped ? '已跳过' : done ? '已完成' : failed && !run ? '读取失败' : i === phase && run ? statuses[run.status] : '待执行';
          const marker = done ? 'border-success bg-success-subtle text-success' :
            (failed || stopped) ? 'border-warning bg-warning-subtle text-warning' :
            current ? 'border-primary bg-primary-subtle text-primary' :
            'border-card-border bg-card text-foreground-secondary';
          const statusClass = 'mt-1 inline-block rounded-full px-2 py-0.5 text-[11px] leading-4 ring-1 ring-inset ' +
            (done ? 'bg-success-subtle text-[var(--tag-green-fg)] ring-success-border' : current ? 'bg-primary-subtle text-primary ring-primary-border' :
              (failed || stopped) ? 'bg-warning-subtle text-[var(--tag-amber-fg)] ring-warning-border' : 'bg-background-secondary text-foreground-secondary ring-border');
          function openHistory(event: React.MouseEvent<HTMLButtonElement>) {
            historyTrigger.current = event.currentTarget;
            setHistoryPhase(i);
          }
          return <li key={name} className="relative min-w-0 px-0.5 sm:px-2">
            {i < stages.length - 1 && <span aria-hidden="true" className="absolute left-1/2 top-3.5 h-px w-full bg-border" />}
            <button type="button" aria-current={current ? 'step' : undefined} aria-pressed={tab === i} disabled={skipped} onClick={() => changeTab(i)}
              className="relative flex w-full flex-col items-center rounded-md pb-1 text-center focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-default">
              <span aria-hidden="true" className={'grid size-7 place-items-center rounded-full border text-xs font-semibold ' + marker}>
                {skipped ? '–' : done ? '✓' : i + 1}
              </span>
              <span className={'mt-2 text-xs font-medium sm:text-sm ' + (tab === i ? 'text-primary' : 'text-foreground')}>{name}</span>
            </button>
            <div className="text-center">
              {done || failed || queued || current || stopped ? <button type="button" aria-haspopup="dialog" className={statusClass + ' hover:underline'} onClick={openHistory}>{stageStatus}</button> :
                <span className={statusClass}>{stageStatus}</span>}
            </div>
            {run && (current || stopped) && <LiveActivity
              message={run.status === 'stopping' ? '等待执行服务确认终止…' :
                run.activity?.phase === i ? run.activity.message : stopped ? (run.startedAt === undefined ? '尚未开始执行' : '本阶段未完成') : '等待模型输出…'}
              startedAt={stopped && run.startedAt === undefined ? undefined : run.phaseStartedAt ?? Date.parse(run.createdAt)}
              finishedAt={run.finishedAt} active={current} onOpen={openHistory} />}
          </li>;
        })}</ol>
        {historyPhase !== undefined && <ActivityHistory url={url} initialPhase={historyPhase} running={isExecuting}
          failure={runFailure ? { stage: phase, message: runFailure } : undefined}
          onClose={() => setHistoryPhase(undefined)} restoreFocus={() => historyTrigger.current?.focus()} />}
      </nav>
      {confirmation}
      {stopError && canStop && <p role="alert" className="border-t border-border px-3 py-3 text-warning sm:px-5">{stopError}</p>}
      {startError && <div className="border-t border-border px-3 py-3 sm:px-5"><StartRunError error={startError} /></div>}
    </section>
    <section className="min-w-0 space-y-4">
      <div className={detailCard}>
        <div role="tablist" aria-label="诊断详情" className="mb-5 flex flex-wrap gap-2 border-b border-border pb-3"
          onKeyDown={event => {
            let next: number;
            switch (event.key) {
              case 'ArrowRight': next = (tab + 1) % tabs.length; break;
              case 'ArrowLeft': next = (tab - 1 + tabs.length) % tabs.length; break;
              case 'Home': next = 0; break;
              case 'End': next = tabs.length - 1; break;
              default: return;
            }
            event.preventDefault();
            changeTab(next);
            document.getElementById('agent-debug-detail-tab-' + next)?.focus();
          }}>
          {tabs.map((name, index) => <Button type="button" size="sm" variant="ghost" className={tab === index ? 'ai-tab on rounded-none' : 'ai-tab rounded-none'}
            style={tab === index ? undefined : { color: 'var(--foreground-secondary)' }}
            key={name} id={'agent-debug-detail-tab-' + index} role="tab" aria-selected={tab === index} aria-controls="agent-debug-detail-panel"
            tabIndex={tab === index ? 0 : -1} onClick={() => changeTab(index)}>{name}</Button>)}
        </div>
        <div id="agent-debug-detail-panel" role="tabpanel" aria-labelledby={'agent-debug-detail-tab-' + tab} tabIndex={0}>
          {selectedTrace ? <div className="space-y-2">
            <p className="break-all font-medium">{selectedTrace.label}</p>
            <p className="text-foreground-secondary">尚未分析。开启分析后可查看{tabs[tab]}。</p>
          </div> : <>
            {tab === 0 && <TracePortrait key={url} url={url} events={events} focusStep={portraitStep}
              trajectoryReady={!!data.trajectory} profileReady={!!data.profile} />}
            {tab === 1 && <CandidateAnalysis data={data} status={run?.status} progress={run?.candidateProgress} findings={findings} names={names}
              onStep={showPortraitStep} onFinding={showFinding} />}
            {tab === 2 && (data.output ? <RootCauseReport findings={findings} trajectory={data.trajectory} names={names}
              selected={reportFinding} onSelect={setReportFinding} onStep={showPortraitStep} skipped={rootCauseSkipped}
              developmentNodes={data.validation?.developmentNodes} /> :
              <p role="status" className="rounded-lg border border-card-border p-4 text-foreground-secondary">
                {run?.status === 'done' ? '诊断已完成，但根因报告不可读。' :
                  run?.status === 'stopped' ? '本次诊断已终止，未发布根因报告。' :
                  run?.status === 'failed' ? '本次诊断失败，未发布根因报告。' :
                  rootCauseSkipped ? '未发现疑似故障，正在校验空报告。' :
                  data.scan ? '正在核查根因，报告将在校验完成后发布。' : '等待异常分析完成。'}
              </p>)}
          </>}
        </div>
      </div>
    </section>
  </div>;
}
