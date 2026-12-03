'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { createAgentDebugApi, type AgentDebugReport, type DebugResult, type SkillsResult } from '@/lib/api/agent-debug';
import { createAnalysisMatchApi, type AnalysisMatch, type AnalysisMode } from '@/lib/api/analysis-match';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createAgentDebugApi();
const matching = createAnalysisMatchApi();
type Scope = { projectId: string; executionId: string; traceId?: string };
const labels = (translate: Translate) => ({ pending: translate('diagnosis.agent-debug-panel.accepted'), running: translate('diagnosis.agent-debug-panel.running'), done: translate('diagnosis.agent-debug-panel.completed'), failed: translate('diagnosis.agent-debug-panel.failed'), skipped: translate('diagnosis.agent-debug-panel.skipped') });
const modules = (translate: Translate): Record<string, string> => ({ memory: translate('diagnosis.agent-debug-panel.memory'), reflection: translate('diagnosis.agent-debug-panel.reflection'), planning: translate('diagnosis.agent-debug-panel.planning'), action: translate('diagnosis.agent-debug-panel.action'), system: translate('diagnosis.agent-debug-panel.system') });
const severity = (translate: Translate): Record<string, string> => ({ low: translate('diagnosis.agent-debug-panel.low'), medium: translate('diagnosis.agent-debug-panel.med'), high: translate('diagnosis.agent-debug-panel.high') });

function Feedback({ error }: { error: unknown }) {
  return error === undefined ? null : <p role="alert" className="break-words text-sm text-error">{errorMessage(error)}</p>;
}

function useTask<T extends DebugResult | SkillsResult>(read: (signal: AbortSignal) => Promise<T>) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<unknown>();
  const [waiting, setWaiting] = useState(true);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const mutation = useRef<AbortController | null>(null);
  useEffect(() => () => mutation.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    setWaiting(true);
    read(controller.signal).then(
      result => { if (!controller.signal.aborted) { setData(result); setError(undefined); } },
      failure => { if (!controller.signal.aborted) setError(failure); },
    ).finally(() => { if (!controller.signal.aborted) setWaiting(false); });
    return () => controller.abort();
  }, [read, reload]);
  const running = data?.row?.status === 'running' || data?.row?.status === 'pending';
  useEffect(() => {
    if (!running || waiting || busy || error !== undefined) return;
    const timer = setTimeout(() => setReload(value => value + 1), 3000);
    return () => clearTimeout(timer);
  }, [running, waiting, busy, error]);

  function refresh() {
    setError(undefined);
    setReload(value => value + 1);
  }

  async function perform(action: (signal: AbortSignal) => Promise<T | void>) {
    if (mutation.current) return;
    const controller = mutation.current = new AbortController();
    setError(undefined); setBusy(true);
    try {
      const result = await action(controller.signal);
      if (!controller.signal.aborted) {
        if (result) setData(result);
        else refresh();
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
  return { data, error, busy, waiting, running, refresh, perform };
}

function TaskState({ result, waiting }: { result?: DebugResult | SkillsResult; waiting: boolean }) {
  const { t: translate } = useI18n();
  const taskError = result?.row?.error;
  return <div className="space-y-2 text-sm">
    <p className="text-foreground-muted" role="status">
      {result?.row ? labels(translate)[result.row.status] : waiting ? translate('diagnosis.agent-debug-panel.loading-tasks') : translate('diagnosis.agent-debug-panel.no-tasks-yet')}
      {result?.cached && translate('diagnosis.agent-debug-panel.using-archived-results')}
      {result?.row?.ranAt && ` · ${new Date(result.row.ranAt).toLocaleString()}`}
    </p>
    {taskError && <p role="alert" className="break-words text-error">
      {taskError.message} · {taskError.code}{" "}{translate('diagnosis.agent-debug-panel.error-id')}{" "}{taskError.error_id}{" "}{translate('diagnosis.agent-debug-panel.request-id')}{" "}{taskError.request_id}
    </p>}
    {result?.progress?.events.length ? <details className="rounded-md border border-border p-2">
      <summary className="cursor-pointer">{translate('diagnosis.agent-debug-panel.diagnosis-progress')}</summary>
      <ol className="mt-2 space-y-1">{result.progress.events.map(event => <li key={event.seq} className="break-words">
        <strong>{event.title}</strong>{event.module && ` · ${modules(translate)[event.module] ?? event.module}`}
        {event.summary && <p className="text-foreground-muted">{event.summary}</p>}
      </li>)}</ol>
    </details> : null}
  </div>;
}

function SpanLink({ traceId, spanId }: Pick<Scope, 'traceId'> & { spanId?: string }) {
  const { t: translate } = useI18n();
  return traceId && spanId ? <Link href={`/trace/${encodeURIComponent(traceId)}?spanId=${encodeURIComponent(spanId)}`}
    className="text-primary hover:underline">{translate('diagnosis.agent-debug-panel.jump-to-span')}</Link> : null;
}

function Report({ report, traceId }: { report: AgentDebugReport; traceId?: string }) {
  const { t: translate } = useI18n();
  return <div className="space-y-3 text-sm">
    <p className="text-foreground-muted">
      {report.modelLabel && `${report.modelLabel} · `}{report.stats.stepCount}{" "}{translate('diagnosis.agent-debug-panel.steps')}{" "}{report.stats.issueCount}{" "}{translate('diagnosis.agent-debug-panel.issues')}
      {' · '}{report.stats.llmCallCount}{" "}{translate('diagnosis.agent-debug-panel.model-calls')}{" "}{report.stats.durationMs}{" "}{translate('diagnosis.agent-debug-panel.milliseconds')}
    </p>
    {report.skippedReason && <p className="break-words">{report.skippedReason}</p>}
    {report.rootCause && <article className="space-y-1 rounded-md border border-border p-3">
      <h4 className="font-medium">{translate('diagnosis.agent-debug-panel.root-cause')}{" "}{modules(translate)[report.rootCause.criticalModule] ?? report.rootCause.criticalModule} · {report.rootCause.criticalErrorType}</h4>
      <p className="whitespace-pre-wrap break-words">{report.rootCause.summary}</p>
      <p className="whitespace-pre-wrap break-words">{report.rootCause.evidence}</p>
      <p className="whitespace-pre-wrap break-words">{report.rootCause.correctionGuidance}</p>
    </article>}
    {[...report.findings, ...(report.detectorFindings ?? [])].map(finding => <article className="space-y-1 rounded-md border border-border p-3" key={finding.id}>
      <h4 className="break-words font-medium">{severity(translate)[finding.severity]} · {finding.summary}</h4>
      <p className="whitespace-pre-wrap break-words">{finding.evidence}</p>
      <p className="whitespace-pre-wrap break-words">{finding.correctionGuidance}</p>
      {finding.confidence != null && <p className="text-foreground-muted">{translate('diagnosis.agent-debug-panel.confidence')}{" "}{finding.confidence}</p>}
      {finding.supplementalEvidence?.map((item, index) => <details key={index} className="mt-2 rounded-md border border-border bg-background-secondary p-2">
        <summary className="cursor-pointer break-words">{translate('diagnosis.agent-debug-panel.additional-evidence')}{" "}{item.summary}</summary>
        <p className="mt-2 whitespace-pre-wrap break-words">{item.mechanism}</p>
        <ul className="list-inside list-disc">{item.facts.map((fact, factIndex) => <li key={factIndex}>{fact}</li>)}</ul>
        <ol className="list-inside list-decimal">{item.faultChain.map((step, stepIndex) => <li key={stepIndex}>{step}</li>)}</ol>
        <ul className="space-y-1 text-foreground-muted">{item.anchors.map((anchor, anchorIndex) => <li key={anchorIndex}>
          {anchor.traceNodeLabel ?? (anchor.traceStepIndex === undefined ? anchor.anchorId : translate('diagnosis.agent-debug-panel.step') + anchor.traceStepIndex)}
          {' '}{anchor.note} <SpanLink traceId={traceId} spanId={anchor.spanId} />
        </li>)}</ul>
        <p className="mt-2 whitespace-pre-wrap break-words">{item.correctionGuidance}</p>
      </details>)}
    </article>)}
    {report.issues.length > 0 && <details className="rounded-md border border-border p-3">
      <summary className="cursor-pointer font-medium">{translate('diagnosis.agent-debug-panel.issues-by-step')}{report.issues.length}）</summary>
      <ol className="mt-2 space-y-2">{report.issues.map(issue => <li key={issue.id} className="space-y-1 break-words">
        <p>{translate('diagnosis.agent-debug-panel.step-2')}{" "}{issue.step} · {modules(translate)[issue.module] ?? issue.module} · {issue.errorType} · {severity(translate)[issue.severity]}</p>
        <p>{issue.evidence}</p><p>{issue.reasoning}</p><SpanLink traceId={traceId} spanId={issue.spanId} />
      </li>)}</ol>
    </details>}
    {!!report.phase1Grid?.length && <details className="rounded-md border border-border p-3">
      <summary className="cursor-pointer font-medium">{translate('diagnosis.agent-debug-panel.step-and-module-verification')}</summary>
      <ul className="mt-2 space-y-2">{report.phase1Grid.map((cell, index) => <li key={index} className="break-words">
        <p>{translate('diagnosis.agent-debug-panel.step-2')}{" "}{cell.step} · {modules(translate)[cell.module] ?? cell.module} · {cell.errorDetected ? cell.errorType : translate('diagnosis.agent-debug-panel.no-anomalies-detected')}</p>
        <p>{cell.evidence} {cell.reasoning}</p><SpanLink traceId={traceId} spanId={cell.spanId} />
      </li>)}</ul>
    </details>}
    {!!report.stepRecords?.length && <details className="rounded-md border border-border p-3">
      <summary className="cursor-pointer font-medium">{translate('diagnosis.agent-debug-panel.step-record')}</summary>
      <ol className="mt-2 space-y-2">{report.stepRecords.map(item => <li key={item.step}>
        <details><summary className="cursor-pointer">{translate('diagnosis.agent-debug-panel.step-2')}{" "}{item.step} · {item.title}</summary>
          <dl className="my-1 whitespace-pre-wrap break-words">
            <dt>{translate('diagnosis.agent-debug-panel.input')}</dt><dd>{item.inputContext}</dd><dt>{translate('diagnosis.agent-debug-panel.output')}</dt><dd>{item.agentOutput}</dd>
            <dt>{translate('diagnosis.agent-debug-panel.environment-response')}</dt><dd>{item.environmentResponse}</dd>
          </dl><SpanLink traceId={traceId} spanId={item.spanId} />
        </details>
      </li>)}</ol>
    </details>}
  </div>;
}

function DebugDiagnosis({ projectId, executionId, traceId }: Scope) {
  const { t: translate } = useI18n();
  const router = useRouter();
  const read = useCallback((signal: AbortSignal) => api.report(projectId, executionId, signal), [projectId, executionId]);
  const task = useTask(read);
  const replay = useRef<{ force: boolean; key: string } | undefined>(undefined);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const report = task.data?.report;
  const locked = task.busy || task.waiting || task.running;
  return <section className="space-y-3 rounded-md border border-border p-3">
    <h3 className="font-semibold">{translate('diagnosis.agent-debug-panel.agent-debugging-and-diagnosis')}</h3>
    <TaskState result={task.data} waiting={task.waiting} />
    <Feedback error={task.error} />
    <div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={locked} onClick={() => {
        const force = Boolean(report || task.data?.row?.status === 'failed');
        if (replay.current?.force !== force) replay.current = { force, key: crypto.randomUUID() };
        const key = replay.current.key;
        void task.perform(async signal => { const result = await api.run(projectId, executionId, force, key, signal); replay.current = undefined; return result; });
      }}>{report || task.data?.row?.status === 'failed' ? translate('diagnosis.agent-debug-panel.debug-again') : translate('diagnosis.agent-debug-panel.start-debugging')}</Button>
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
    {report && <Report report={report} traceId={traceId} />}
    {report && (report.findings.length > 0 || Boolean(report.detectorFindings?.length)) && <Button size="sm" variant="outline" disabled={locked} onClick={() => void task.perform(async signal => {
      const id = await api.importReport(projectId, executionId, report.generatedAt, signal);
      if (!signal.aborted) router.push('/diagnosis-runs/' + encodeURIComponent(id));
    })}>{translate('diagnosis.agent-debug-panel.use-current-diagnostic-findings-for-skill-optimization')}</Button>}
  </section>;
}

function SkillsVerification({ projectId, executionId }: Scope) {
  const { t: translate } = useI18n();
  const read = useCallback((signal: AbortSignal) => api.skills(projectId, executionId, signal), [projectId, executionId]);
  const task = useTask(read);
  const replay = useRef<{ force: boolean; key: string } | undefined>(undefined);
  const analysis = task.data?.skillsAnalysis;
  return <section className="space-y-3 rounded-md border border-border p-3 text-sm">
    <h3 className="font-semibold">{translate('diagnosis.agent-debug-panel.skills-step-check')}</h3>
    <TaskState result={task.data} waiting={task.waiting} />
    <Feedback error={task.error} />
    <Button size="sm" variant="outline" disabled={task.busy || task.waiting || task.running} onClick={() => {
      const force = Boolean(analysis);
      if (replay.current?.force !== force) replay.current = { force, key: crypto.randomUUID() };
      const key = replay.current.key;
      void task.perform(async signal => { const result = await api.runSkills(projectId, executionId, force, key, signal); replay.current = undefined; return result; });
    }}>{analysis ? translate('diagnosis.agent-debug-panel.check-again') : translate('diagnosis.agent-debug-panel.verify-skills')}</Button>
    {analysis?.reasonText && <p className="break-words">{analysis.reasonText}</p>}
    {analysis?.keyActionResults.map(item => <article key={item.actionId} className="space-y-1 rounded-md border border-border p-2">
      <h4 className="font-medium">{item.actionContent} · {({ covered: translate('diagnosis.agent-debug-panel.covered'), partial: translate('diagnosis.agent-debug-panel.partially-completed'), missing: translate('diagnosis.agent-debug-panel.missing'), not_applicable: translate('diagnosis.agent-debug-panel.not-applicable') })[item.coverage]}</h4>
      <p className="whitespace-pre-wrap break-words">{item.traceComparisonAnalysis}</p>
      <p className="whitespace-pre-wrap break-words">{item.skillImprovementSuggestion}</p>
    </article>)}
    {analysis?.skillSuggestions.map((item, index) => <article key={index} className="space-y-1 rounded-md border border-border p-2">
      <h4 className="font-medium">{item.category} · {severity(translate)[item.severity]} · {item.summary}</h4>
      <p className="whitespace-pre-wrap break-words">{item.evidence}</p>
      <p className="whitespace-pre-wrap break-words">{item.improvementSuggestion}</p>
    </article>)}
  </section>;
}

export function AnalysisMatchPanel({ projectId, executionId }: Scope) {
  const { t: translate } = useI18n();
  const [data, setData] = useState<AnalysisMatch>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(true);
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = request.current = new AbortController();
    matching.read(projectId, executionId, controller.signal).then(
      value => { if (!controller.signal.aborted) setData(value); },
      failure => { if (!controller.signal.aborted) setError(failure); },
    ).finally(() => {
      if (!controller.signal.aborted) { request.current = null; setBusy(false); }
    });
    return () => request.current?.abort();
  }, [projectId, executionId]);
  async function run(mode: AnalysisMode) {
    if (request.current) return;
    const active = request.current = new AbortController();
    setError(undefined); setBusy(true);
    try {
      const result = await matching.run(projectId, executionId, mode, active.signal);
      if (!active.signal.aborted) setData(result);
    } catch (failure) {
      if (!active.signal.aborted) setError(failure);
    } finally {
      request.current = null;
      if (!active.signal.aborted) setBusy(false);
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
  return <div className="space-y-3"><DebugDiagnosis {...props} /><SkillsVerification {...props} /><AnalysisMatchPanel {...props} /></div>;
}
