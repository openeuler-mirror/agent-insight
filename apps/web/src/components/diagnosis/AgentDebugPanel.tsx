'use client';

import { safeUUID } from '@/lib/safe-uuid';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BrainCircuit, CheckCircle2, Clock, FileText, MessageSquare, Sparkles, Zap } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { createAgentDebugApi, type DebugResult, type SkillsResult } from '@/lib/api/agent-debug';
import { createAnalysisMatchApi, type AnalysisMatch, type AnalysisMode } from '@/lib/api/analysis-match';
import { ApiRequestError, errorMessage } from '@/lib/errors/api-request';
import { useI18n } from '@/i18n/provider';
import { diagnosisReportHref } from '@/lib/diagnosis-navigation';
import { AgentDebugModuleEvidence, AgentDebugReportContent } from './AgentDebugReportContent';
import { SkillsVerification } from './SkillsVerification';
import { DiagnosisTaskSummary } from './DiagnosisTaskSummary';
import { isActiveDebugTask, preserveTaskProgress } from './debug-report-evidence';

const api = createAgentDebugApi();
const matching = createAnalysisMatchApi();
type Scope = {
  projectId: string;
  executionId: string;
  traceId?: string;
  reportReturnTo?: string;
  locateSpan?: (spanId: string) => boolean;
};
function Feedback({ error }: { error: unknown }) {
  return error === undefined ? null : <p role="alert" className="break-words text-sm text-error">{errorMessage(error)}</p>;
}

function useTask<T extends DebugResult | SkillsResult>(read: (signal: AbortSignal) => Promise<T>) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<unknown>();
  const [waiting, setWaiting] = useState(true);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [lastSyncedAt, setLastSyncedAt] = useState<number>();
  const mutation = useRef<AbortController | null>(null);
  const reader = useRef<AbortController | null>(null);
  useEffect(() => () => mutation.current?.abort(), []);
  useEffect(() => {
    const controller = reader.current = new AbortController();
    setWaiting(true);
    read(controller.signal).then(
      result => {
        if (controller.signal.aborted) return;
        setData(previous => preserveTaskProgress(previous, result));
        setLastSyncedAt(Date.now());
        setError(undefined);
      },
      failure => {
        if (controller.signal.aborted) return;
        if (failure instanceof ApiRequestError && [401, 403, 404].includes(failure.status)) {
          setData(undefined);
          setLastSyncedAt(undefined);
        }
        setError(failure);
      },
    ).finally(() => { if (!controller.signal.aborted) setWaiting(false); });
    return () => controller.abort();
  }, [read, reload]);
  const running = isActiveDebugTask(data?.row?.status);
  const terminalReadError = error instanceof ApiRequestError && error.status < 500 && error.status !== 429;
  useEffect(() => {
    if (!running || waiting || busy || terminalReadError) return;
    const timer = setTimeout(() => setReload(value => value + 1), 3000);
    return () => clearTimeout(timer);
  }, [running, waiting, busy, terminalReadError, reload]);

  function refresh() {
    setError(undefined);
    setReload(value => value + 1);
  }

  async function perform(action: (signal: AbortSignal) => Promise<T | void>) {
    if (mutation.current) return;
    const controller = mutation.current = new AbortController();
    reader.current?.abort();
    setWaiting(false);
    setError(undefined); setBusy(true);
    try {
      const result = await action(controller.signal);
      if (!controller.signal.aborted) {
        if (result) {
          setData(previous => preserveTaskProgress(previous, result));
          setLastSyncedAt(Date.now());
        } else refresh();
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(failure);
        if (failure instanceof ApiRequestError && failure.status === 409) setReload(value => value + 1);
      }
    } finally {
      mutation.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return { data, error, busy, waiting, running, lastSyncedAt, refresh, perform };
}

function EmptyDebugCard({ disabled, start }: { disabled: boolean; start(): void }) {
  const { t } = useI18n();
  return <article className="flex items-start gap-3">
    <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-primary-border bg-primary-subtle text-primary">
      <Sparkles className="size-4" />
    </span>
    <div className="min-w-0 flex-1">
      <section className="max-w-[860px] overflow-hidden rounded-lg border border-border bg-card p-5 shadow-sm">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="mb-2 inline-flex items-center gap-1.5 rounded-full border border-primary-border bg-primary-subtle px-2 py-0.5 text-[10.5px] font-bold tracking-[0.12em] text-primary">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-primary" />
              {t('diagnosis.agent-debug-panel.intro-badge')}
            </div>
            <h3 className="text-lg font-extrabold tracking-tight text-foreground">{t('diagnosis.agent-debug-panel.intro-title')}</h3>
            <p className="mt-1 max-w-[560px] text-[13px] leading-relaxed text-foreground-muted">{t('diagnosis.agent-debug-panel.intro-explanation')}</p>
          </div>
          <ul className="hidden grid-cols-2 gap-1.5 md:grid">
            {([[Clock, 'Memory'], [MessageSquare, 'Reflection'], [CheckCircle2, 'Planning'], [Zap, 'Action']] as const).map(([Icon, name]) =>
              <li key={name} className="flex w-[100px] items-center gap-1.5 rounded-lg border border-border bg-background-secondary px-2 py-1.5 text-foreground">
                <Icon aria-hidden="true" className="size-3" />
                <span className="text-[10.5px] font-bold">{name}</span>
              </li>)}
          </ul>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-4 text-[11.5px] text-foreground-muted">
          {([[Clock, 'intro-progress'], [BrainCircuit, 'intro-phases'], [FileText, 'intro-archive']] as const).map(([Icon, label]) =>
            <span key={label} className="inline-flex items-center gap-1">
              <Icon aria-hidden="true" className="size-3" />{t(`diagnosis.agent-debug-panel.${label}`)}
            </span>)}
        </div>
        <Button className="mt-4" size="sm" disabled={disabled} onClick={start}>
          <Zap aria-hidden="true" className="size-4" />{t('diagnosis.agent-debug-panel.intro-start')}
        </Button>
      </section>
    </div>
  </article>;
}

function DebugDiagnosis({ projectId, executionId, traceId, reportReturnTo, locateSpan, task, startSkills }: Scope & {
  task: ReturnType<typeof useTask<DebugResult>>;
  startSkills(force: boolean): void;
}) {
  const { t: translate } = useI18n();
  const router = useRouter();
  const replay = useRef<{ force: boolean; key: string } | undefined>(undefined);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [starting, setStarting] = useState(false);
  const result = starting ? undefined : task.data;
  const report = result?.report;
  const locked = task.busy || task.waiting || task.running;
  const force = Boolean(task.data?.report || task.data?.row?.status === 'failed');
  async function start() {
    if (replay.current?.force !== force) replay.current = { force, key: safeUUID() };
    const key = replay.current.key;
    startSkills(force);
    setStarting(true);
    try {
      await task.perform(async signal => {
        const response = await api.run(projectId, executionId, force, key, signal);
        replay.current = undefined;
        return response;
      });
    } finally {
      setStarting(false);
    }
  }
  if (result && !result.row && !report && !task.waiting && task.error === undefined) {
    return <EmptyDebugCard disabled={locked} start={start} />;
  }
  return <section className="space-y-3 rounded-md border border-border p-3">
    <h3 className="font-semibold">{translate('diagnosis.agent-debug-panel.agent-debugging-and-diagnosis')}</h3>
    <DiagnosisTaskSummary key={result?.row?.id} result={result}
      readError={task.error} submitting={starting} lastSyncedAt={starting ? undefined : task.lastSyncedAt} />
    <div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={locked} onClick={start}>{force
        ? translate('diagnosis.agent-debug-panel.debug-again') : translate('diagnosis.agent-debug-panel.start-debugging')}</Button>
      <Button size="sm" variant="outline" disabled={task.busy || task.waiting} onClick={task.refresh}>{translate('diagnosis.agent-debug-panel.refresh')}</Button>
      {report && <Button size="sm" variant="outline" disabled={locked} onClick={() => setConfirmDelete(value => !value)}>{translate('diagnosis.agent-debug-panel.delete-report')}</Button>}
      {task.running && <Button size="sm" variant="outline" disabled={task.busy} onClick={() => void task.perform(signal => api.remove(projectId, executionId, signal))}>
        {translate('diagnosis.agent-debug-panel.cancel-diagnosis')}
      </Button>}
    </div>
    {confirmDelete && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
      <p>{translate('diagnosis.agent-debug-panel.delete-the-debug-report-for-this-execution')}</p>
      <Button size="sm" variant="destructive" disabled={locked} onClick={() => void task.perform(async signal => {
        await api.remove(projectId, executionId, signal);
        setConfirmDelete(false);
      })}>{translate('diagnosis.agent-debug-panel.confirm-delete')}</Button>
      <Button size="sm" variant="outline" disabled={task.busy} onClick={() => setConfirmDelete(false)}>{translate('diagnosis.agent-debug-panel.cancel')}</Button>
    </div>}
    {result?.row && <AgentDebugModuleEvidence key={result.row.id} report={report}
      progress={result.progress?.events ?? []} running={task.running} failed={result.row.status === 'failed' || result.row.status === 'skipped'}
      readError={task.error !== undefined} traceId={traceId} locateSpan={locateSpan} />}
    {report && <AgentDebugReportContent key={report.generatedAt} report={report} traceId={traceId} locateSpan={locateSpan} />}
    {report && (report.findings.length > 0 || Boolean(report.detectorFindings?.length)) && <Button size="sm" variant="outline" disabled={locked} onClick={() => void task.perform(async signal => {
      const id = await api.importReport(projectId, executionId, report.generatedAt, signal);
      if (!signal.aborted) router.push(diagnosisReportHref(id, reportReturnTo));
    })}>{translate('diagnosis.agent-debug-panel.use-current-diagnostic-findings-for-skill-optimization')}</Button>}
  </section>;
}

export function AnalysisMatchPanel({ projectId, executionId, refreshAfter, onAligned }: Scope & {
  refreshAfter?: { executionId: string };
  onAligned?: () => void;
}) {
  const { t: translate } = useI18n();
  const [data, setData] = useState<AnalysisMatch>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(true);
  const request = useRef<AbortController | null>(null);
  const manual = useRef(false);
  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
    manual.current = false;
  }, [projectId, executionId]);
  useEffect(() => {
    if (manual.current) return;
    const controller = request.current = new AbortController();
    setBusy(true);
    setError(undefined);
    matching.read(projectId, executionId, controller.signal).then(
      value => { if (!controller.signal.aborted) setData(value); },
      failure => { if (!controller.signal.aborted) setError(failure); },
    ).finally(() => {
      if (!controller.signal.aborted && request.current === controller) { request.current = null; setBusy(false); }
    });
    return () => controller.abort();
  }, [projectId, executionId, refreshAfter]);
  async function run(mode: AnalysisMode) {
    if (request.current) return;
    const active = request.current = new AbortController();
    manual.current = true;
    setError(undefined); setBusy(true);
    try {
      const result = await matching.run(projectId, executionId, mode, active.signal);
      if (!active.signal.aborted) {
        setData(result);
        if (result.analyzed && result.mode === 'compare') onAligned?.();
      }
    } catch (failure) {
      if (!active.signal.aborted) setError(failure);
    } finally {
      if (request.current === active) {
        request.current = null;
        manual.current = false;
        if (!active.signal.aborted) setBusy(false);
      }
    }
  }
  return <section className="space-y-3 rounded-md border border-border p-3 text-sm">
    <h3 className="font-semibold">{translate('diagnosis.agent-debug-panel.process-alignment-analysis')}</h3>
    <div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={busy} onClick={() => void run('compare')}>{translate('diagnosis.agent-debug-panel.compare-against-the-main-skill-workflow')}</Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void run('dynamic')}>{translate('diagnosis.agent-debug-panel.analyze-dynamic-trajectory')}</Button>
    </div>
    {busy && <p role="status">{translate('diagnosis.agent-debug-panel.reading-or-analyzing-execution-process')}</p>}
    <Feedback error={error} />
    {data?.analyzed && <>
      <p>{data.mode === 'compare' ? translate('diagnosis.agent-debug-panel.process-alignment') : translate('diagnosis.agent-debug-panel.dynamic-trajectory')} · {data.interactionCount}{" "}{translate('diagnosis.agent-debug-panel.interactions')}
        {data.usedSkillName && ` · ${data.usedSkillName} v${data.usedSkillVersion ?? '—'}`}
        {data.hasUpdate && translate('diagnosis.agent-debug-panel.execution-record-updated')}</p>
      {data.match?.method === 'exact-normalized-step-label' &&
        <p className="text-xs text-foreground-muted">{translate('diagnosis.agent-debug-panel.alignmentLabelOnly')}</p>}
      {data.match?.method === 'semantic-workflow-alignment' && data.attribution?.truncated === true &&
        <p className="text-xs text-foreground-muted">{translate('diagnosis.agent-debug-panel.alignmentPartialEvidence')}</p>}
      {data.attribution?.state === 'unavailable' &&
        <p role="status" className="text-xs text-warning">{translate('diagnosis.agent-debug-panel.alignmentAttributionUnavailable')}</p>}
      {data.analysisText && <p className="whitespace-pre-wrap break-words">{data.analysisText}</p>}
      {([[translate('diagnosis.agent-debug-panel.expected-workflow'), data.staticMermaid], [translate('diagnosis.agent-debug-panel.actual-trajectory'), data.dynamicMermaid], [translate('diagnosis.agent-debug-panel.extracted-steps'), data.extractedSteps],
        [translate('diagnosis.agent-debug-panel.process-structure'), data.flowJson], [translate('diagnosis.agent-debug-panel.alignment-results'), data.match], [translate('diagnosis.agent-debug-panel.attribution-evidence'), data.attribution]] as const).map(([label, content]) => content
          ? <details key={label}><summary className="cursor-pointer">{label}</summary>
            <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-md border border-border p-2 text-xs">
              {typeof content === 'string' ? content : JSON.stringify(content, null, 2)}</pre></details> : null)}
    </>}
    {data?.analyzed === false && !busy && <p className="text-foreground-muted">{translate('diagnosis.agent-debug-panel.this-execution-has-not-been-analyzed-yet')}</p>}
  </section>;
}

export function AgentDebugPanel(props: Scope) {
  return <ExecutionDiagnosis key={JSON.stringify([props.projectId, props.executionId])} {...props} />;
}

function ExecutionDiagnosis(props: Scope) {
  const { projectId, executionId } = props;
  const readReport = useCallback((signal: AbortSignal) => api.report(projectId, executionId, signal), [projectId, executionId]);
  const readSkills = useCallback((signal: AbortSignal) => api.skills(projectId, executionId, signal), [projectId, executionId]);
  const debug = useTask(readReport);
  const skills = useTask(readSkills);
  const replay = useRef<{ force: boolean; key: string } | undefined>(undefined);

  function startSkills(force: boolean) {
    if (skills.busy || skills.running) return;
    if (!force && skills.data?.row?.status === 'done' && skills.data.skillsAnalysis?.keyActionResults.length) return;
    if (replay.current?.force !== force) replay.current = { force, key: safeUUID() };
    const key = replay.current.key;
    void skills.perform(async signal => {
      const result = await api.runSkills(projectId, executionId, force, key, signal);
      replay.current = undefined;
      return result;
    });
  }

  const showSkills = Boolean(debug.data?.row || debug.data?.report || debug.busy || debug.error ||
    skills.data?.row || skills.busy || skills.error);
  return <div className="space-y-3">
    <DebugDiagnosis {...props} task={debug} startSkills={startSkills} />
    {showSkills && <SkillsVerification result={skills.data} error={skills.error} submitting={skills.busy} start={startSkills} />}
  </div>;
}
