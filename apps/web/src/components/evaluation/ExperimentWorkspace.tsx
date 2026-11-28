'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { PageContainer, PageHeader } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';
import { Button } from '@/components/ui/button';
import { createEvaluationClient } from '@/lib/api/evaluation';
import type { Experiment, ExperimentJob, ExperimentReport, ExperimentResult } from '@/lib/api/evaluation';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { ExperimentForm } from './ExperimentForm';

const api = createEvaluationClient();
const stateLabel: Record<Experiment['state'], string> = {
  draft: '草稿',
  queued: '待执行',
  running: '运行中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};
const modeLabel = { score_only: '已有 Trace 评分', execute_then_score: '执行后评分' };

function active(state: ExperimentJob['state']) {
  return state === 'queued' || state === 'running';
}

function ExperimentList({ projectId }: { projectId: string }) {
  const [items, setItems] = useState<Experiment[]>();
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    setError('');
    api.listExperiments(projectId, request.signal).then(page => {
      if (!request.signal.aborted) setItems(page.items);
    }).catch(failure => { if (!request.signal.aborted) setError(errorMessage(failure)); });
    return () => request.abort();
  }, [projectId, refresh]);

  return (
    <>
      <PageHeader title="实验" actions={<Button asChild><Link href="/experiments/new">创建实验</Link></Button>} />
      {error && <p role="alert" className="mb-3 break-words text-sm text-error">{error}</p>}
      {!error && !items && <p role="status" className="text-sm text-foreground-muted">正在加载实验…</p>}
      {!error && items?.length === 0 && <p className="rounded-md border border-border p-5 text-sm text-foreground-muted">暂无实验。</p>}
      {items && items.length > 0 && (
        <div className="overflow-auto rounded-md border border-border">
          <table className="w-full whitespace-nowrap text-left text-sm">
            <thead className="bg-background-secondary text-foreground-muted">
              <tr><th className="p-3">名称</th><th className="p-3">运行模式</th><th className="p-3">状态</th></tr>
            </thead>
            <tbody>
              {items.map(item => (
                <tr key={item.id} className="border-t border-border">
                  <td className="p-3"><Link className="font-medium text-primary hover:underline"
                    href={`/experiments/${encodeURIComponent(item.id)}`}>{item.name}</Link></td>
                  <td className="p-3">{modeLabel[item.plan.mode]}</td>
                  <td className="p-3">{stateLabel[item.state]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Button className="mt-4 self-start" variant="outline" size="sm" onClick={() => setRefresh(previous => previous + 1)}>刷新</Button>
    </>
  );
}

function ExperimentResults({ items }: { items: ExperimentResult[] }) {
  if (!items.length) return <p className="text-sm text-foreground-muted">暂无评分结果。</p>;
  return (
    <div className="overflow-auto rounded-md border border-border">
      <table className="w-full text-left text-sm">
        <thead className="bg-background-secondary text-foreground-muted">
          <tr><th className="p-3">用例</th><th className="p-3">评估器</th><th className="p-3">结果</th></tr>
        </thead>
        <tbody>
          {items.map(item => (
            <tr className="border-t border-border" key={JSON.stringify([item.caseId, item.evaluator.key, item.evaluator.version])}>
              <td className="p-3 font-mono text-xs">{item.caseId}</td>
              <td className="p-3">{item.evaluator.key} · {item.evaluator.version}</td>
              <td className="p-3">
                {item.status === 'scored'
                  ? <><span className="font-semibold">{item.score}</span> <span className="text-foreground-muted">（{item.minimum}–{item.maximum}）</span></>
                  : <span>未评分：{item.reason}</span>}
                {item.evidence && (
                  <details className="mt-1 text-xs">
                    <summary className="cursor-pointer text-foreground-muted">评分依据</summary>
                    <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all">{JSON.stringify(item.evidence, null, 2)}</pre>
                  </details>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ExperimentDetail({ projectId, id }: { projectId: string; id: string }) {
  const [report, setReport] = useState<ExperimentReport>();
  const [readError, setReadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const startKey = useRef<string>(undefined);
  const pending = useRef<AbortController>(undefined);
  useEffect(() => () => pending.current?.abort(), []);

  useEffect(() => {
    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polling = false;
    async function load() {
      try {
        const data = await api.getExperimentReport(projectId, id, request.signal);
        if (request.signal.aborted) return;
        setReadError('');
        setReport(data);
        polling = !!data.job && active(data.job.state);
        if (polling) timer = setTimeout(() => void load(), 1000);
      } catch (failure) {
        if (request.signal.aborted) return;
        setReadError(errorMessage(failure));
        if (polling && (!(failure instanceof ApiRequestError) || failure.details.retryable)) {
          timer = setTimeout(() => void load(), 3000);
        }
      }
    }
    void load();
    return () => {
      request.abort();
      clearTimeout(timer);
    };
  }, [projectId, id, refresh]);

  async function submit(action: 'start' | 'cancel') {
    if (pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setActionError('');
    setSubmitting(true);
    try {
      if (action === 'start') {
        startKey.current ??= crypto.randomUUID();
        await api.startExperiment(projectId, id, startKey.current, request.signal);
      } else {
        const result = await api.cancelExperiment(projectId, id, request.signal);
        if (!request.signal.aborted) setReport(result);
      }
    } catch (failure) {
      if (!request.signal.aborted) setActionError(errorMessage(failure));
    } finally {
      pending.current = undefined;
      if (!request.signal.aborted) {
        setRefresh(previous => previous + 1);
        setSubmitting(false);
      }
    }
  }

  const back = <Link href="/experiments" className="mb-3 self-start text-sm text-primary hover:underline">返回实验列表</Link>;
  const refreshButton = <Button variant="outline" size="sm" onClick={() => setRefresh(previous => previous + 1)}>刷新</Button>;
  if (!report) return <>
    {back}
    {readError ? <><p role="alert" className="mb-3 break-words text-sm text-error">{readError}</p>{refreshButton}</>
      : <p role="status" className="text-sm text-foreground-muted">正在加载实验…</p>}
  </>;
  const { experiment, job, results } = report;
  return (
    <>
      {back}
      <PageHeader title={experiment.name} description={modeLabel[experiment.plan.mode]} actions={<>
        {refreshButton}
        {experiment.state === 'draft' && <Button disabled={submitting} onClick={() => void submit('start')}>启动实验</Button>}
        {job && active(job.state) && <Button variant="outline" disabled={submitting} onClick={() => void submit('cancel')}>取消运行</Button>}
      </>} />
      <div className="mb-5 space-y-2 rounded-md border border-border p-4 text-sm">
        <p role="status">{stateLabel[job?.state ?? experiment.state]}
          {job && <span className="text-foreground-muted"> · 已处理 {job.completedCases} / {job.totalCases} 个用例</span>}</p>
        <p className="text-foreground-muted">评测集 <Link className="text-primary hover:underline"
          href={`/dataset/${encodeURIComponent(experiment.plan.dataset.id)}?revision=${encodeURIComponent(experiment.plan.dataset.revision)}`}>
          v{experiment.plan.dataset.revision}</Link></p>
        {experiment.plan.mode === 'execute_then_score' &&
          <p className="text-foreground-muted">执行目标 {experiment.plan.executionTarget}</p>}
        {job && <p className="break-words text-foreground-muted">运行编号 <span className="font-mono text-xs">{job.id}</span></p>}
        {job?.errorId && <p role="alert" className="break-words text-error">实验失败 · {job.errorCode ?? 'EXPERIMENT_FAILED'} · 错误编号 {job.errorId}</p>}
      </div>
      {readError && <p role="alert" className="mb-3 break-words text-sm text-error">{readError}</p>}
      {actionError && <p role="alert" className="mb-3 break-words text-sm text-error">{actionError}</p>}
      <h2 className="mb-2 text-base font-semibold">评分结果</h2>
      <ExperimentResults items={results} />
    </>
  );
}

export function ExperimentWorkspace(props: { projectId: string } & ({ mode: 'list' | 'new' } | { mode: 'detail'; id: string })) {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <WorkspaceNavigation active="/experiments" projectId={props.projectId} />
      <main className="min-w-0 flex-1">
        <PageContainer>
          {props.mode === 'list' && <ExperimentList projectId={props.projectId} />}
          {props.mode === 'new' && <><PageHeader title="创建实验" /><ExperimentForm projectId={props.projectId} /></>}
          {props.mode === 'detail' && <ExperimentDetail key={props.id} projectId={props.projectId} id={props.id} />}
        </PageContainer>
      </main>
    </div>
  );
}
