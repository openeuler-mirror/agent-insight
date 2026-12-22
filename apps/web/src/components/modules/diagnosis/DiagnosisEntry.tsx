'use client';
import { diagnosisReportHref } from '@/lib/modules/diagnosis/diagnosis-navigation';
import { useDiagnosisProject, useDiagnosisApi } from '@/lib/modules/diagnosis/project-context';
import { safeUUID } from '@/lib/shared/client/safe-uuid';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';

import { useEffect, useRef, useState, Suspense } from 'react';
import Link from 'next/link';
import { Button } from '@/components/shared/ui/button';
import { ConfirmDialog } from '@/components/modules/diagnosis/confirm-dialog';
import { Input } from '@/components/shared/ui/input';
import { useRouter, useSearchParams } from 'next/navigation';
import { WorkspaceTopBar as AppTopBar } from '@/components/shared/layout/WorkspaceShell';
import { PageContainer } from '@/components/shared/layout/PageContainer';
import { useLocale } from '@/lib/modules/diagnosis/locale';
import { apiFetch } from '@/lib/modules/diagnosis/presentation-client';
import { reusableTraceRunId, type CandidateProgress, type ModeNames, type RunStatus } from '@/lib/modules/diagnosis/presentation';

import { DiagnosisRunDetail } from './workbench/DiagnosisRunDetail';
import { TracePicker } from './TracePicker';
import { useDiagnosisText } from '@/lib/modules/diagnosis/locale';

interface Run { runId: string; executionId: string; createdAt: string; status: RunStatus; anchors: number[]; evaluation?: { experimentId: string; caseId: string }; startedAt?: number; finishedAt?: number; phaseStartedAt?: number; activity?: { phase: number; message: string }; ready: string[]; error?: string; auditTraceTaskId?: string; candidateProgress?: CandidateProgress[] }

const field = 'rounded-md border border-card-border bg-card px-3 py-2';
const card = 'rounded-xl border border-card-border bg-card p-5';
const detailBack = 'inline-flex items-center rounded-md border border-border bg-card px-2.5 align-top text-[11px] leading-[18px] text-foreground-secondary hover:bg-background-secondary focus-visible:outline-2 focus-visible:outline-primary';
const link = 'text-primary hover:underline';
async function json<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await apiFetch(url, { cache: 'no-store', ...options });
  const value = await res.json();
  if (!res.ok) throw Object.assign(new Error([value.message || value.error || '读取失败', value.code, value.error_id, value.request_id].filter(Boolean).join(' · ')), { code: value.code });
  return value;
}

export function DiagnosisEntry() {
  const ui = useDiagnosisText();
  const { t } = useLocale();
  return <><AppTopBar title={ui.label(t('diagnosis.workspace.title'))} />
    <Suspense fallback={<PageContainer>{ui("diagnosis.workbench.c2c0d62f98")}</PageContainer>}><Workspace /></Suspense>
  </>;
}

function Workspace() {
  const ui = useDiagnosisText();
  const params = useSearchParams();
  const id = params.get('runId');
  const execution = params.get('executionId') ?? '';
  const taskId = params.get('taskId') ?? '';
  const agent = params.get('agent') ?? '';
  const subagents = params.get('scope') === 'subagent';
  return <PageContainer className="space-y-4 text-sm">
    <div><Link href="/diagnosis" className={id || execution || taskId ? detailBack : link}>{ui("diagnosis.workbench.12a6637c3c")}</Link></div>
    {id ? <RunDetail key={id} id={id} /> :
      execution || taskId ? <TraceRunEntry key={JSON.stringify([execution, taskId])} executionId={execution} taskId={taskId} /> :
        <RunForm key={JSON.stringify([agent, subagents])} agent={agent} subagents={subagents} />}
  </PageContainer>;
}

function TraceRunEntry({ executionId, taskId }: { executionId: string; taskId: string }) {
  const ui = useDiagnosisText();
  const api = useDiagnosisApi();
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
      if (runId) router.replace(diagnosisReportHref(runId));
      else setSelected(id);
    }
    void load().catch((error: Error) => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [executionId, taskId, router, retry]);

  if (selected) return <RunDetail selectedTrace={{ executionId: selected, label: taskId || selected }} />;
  if (error) return <div role="alert" className={card + ' flex flex-wrap items-center gap-3'}>
    <span className="text-warning">{ui.label(error)}</span>
    <Button type="button" size="sm" variant="outline" onClick={() => { setError(undefined); setRetry(attempt => attempt + 1); }}>{ui("diagnosis.workbench.7784972fc8")}</Button>
  </div>;
  return <p role="status">{ui("diagnosis.workbench.325d3eb653")}</p>;
}

function useStartRun() {
  const projectId = useDiagnosisProject();
  const api = '/v1/projects/' + encodeURIComponent(projectId) + '/diagnosis/runs';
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
      if (retry.current?.executionId !== executionId) retry.current = { executionId, id: safeUUID() };
      const result = await json<{id: string}>(api, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': retry.current.id },
        body: JSON.stringify({ executionId, evidence: [] }) });
      retry.current = null;
      router.push(diagnosisReportHref(result.id));
    } catch (e) {
      setError({message:errorMessage(e),code:e instanceof ApiRequestError?e.details.code:(e as {code?:string})?.code});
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
  const ui = useDiagnosisText();
  return <p className="text-warning" role="alert">
    {ui.label(error.message)}{error.code === 'DIAGNOSIS_MODEL_REQUIRED' && <> <Link href="/modelconfig/registry" className={link}>{ui("diagnosis.workbench.8f23eec538")}</Link></>}
  </p>;
}

function RunForm({ agent, subagents }: { agent: string; subagents: boolean }) {
  const ui = useDiagnosisText();
  const [execution, setExecution] = useState('');
  const { requestStart, busy, error, confirmation } = useStartRun();
  return <div className={card + ' mt-4 space-y-4'}>
    <h2 className="font-semibold">{ui("diagnosis.workbench.e52425e1b3")}</h2>
    <TracePicker agent={agent} subagents={subagents} value={execution} onSelect={setExecution} />
    <form className="flex flex-wrap items-end gap-3 border-t border-card-border pt-4" onSubmit={e => { e.preventDefault(); requestStart(execution); }}>
      <label className="grid min-w-0 flex-1 basis-56 gap-1">{ui("diagnosis.workbench.2e2d00e345")}<Input className="focus-visible:ring-2 focus-visible:ring-ring" name="executionId" autoComplete="off" placeholder={ui("diagnosis.workbench.bff67c0b16")} value={execution} required disabled={busy}
        onChange={e => setExecution(e.target.value)} /></label>
      <Button type="submit" aria-haspopup="dialog" disabled={busy || !execution.trim()}>{ui.label(busy ? ui("diagnosis.workbench.f5fd2680d8") : ui("diagnosis.workbench.5cbf673077"))}</Button>
    </form>
    {ui.label(confirmation)}
    {error && <StartRunError error={error} />}
  </div>;
}

/** Legacy entry props are normalized into the same shared workbench. */
export function RunDetail({id,selectedTrace}:{names?:ModeNames}&({id:string;selectedTrace?:never}|{id?:never;selectedTrace:{executionId:string;label:string}})) {
 const projectId=useDiagnosisProject();
 return <DiagnosisRunDetail projectId={projectId} runId={id} selectedTrace={selectedTrace}/>;
}
