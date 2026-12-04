'use client';

import { safeUUID } from '@/lib/safe-uuid';
import Link from 'next/link';
import { StatusBadge } from '@/components/feedback/StatusBadge';
import { ChevronDown } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { createDiagnosisClient, type DiagnosisEvidence, type DiagnosisRun } from '@/lib/api/diagnosis';
import { createCaseDiagnosisApi } from '@/lib/api/case-diagnosis';
import { diagnosisReportHref, faultHref, readFaultFilters, readFaultSelector } from '@/lib/diagnosis-navigation';
import { ApiRequestError, errorMessage } from '@/lib/errors/api-request';
import type { DebugStatus } from '@/lib/api/agent-debug';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import { AgentDebugModuleEvidence, AgentDebugReportContent } from './AgentDebugReportContent';
import { DiagnosisTaskSummary } from './DiagnosisTaskSummary';
import { DiagnosisOptimizationDraft, diagnosisOptimizationHistoryAnchor } from './DiagnosisOptimizationDraft';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceTopBar } from '@/components/shell/WorkspaceShell';
import { ExecutionHistory } from './FaultHistory';

const diagnosis = createDiagnosisClient();
const caseDiagnosis = createCaseDiagnosisApi();
const stateLabels = (translate: Translate): Record<DiagnosisRun['state'], string> => ({
  queued: translate('diagnosis.diagnosis-run-view.waiting-for-execution'), running: translate('diagnosis.diagnosis-run-view.diagnosing'), completed: translate('diagnosis.diagnosis-run-view.completed'), failed: translate('diagnosis.diagnosis-run-view.failed'),
});

const taskStates: Record<DiagnosisRun['state'], DebugStatus> = {
  queued: 'pending', running: 'running', completed: 'done', failed: 'failed',
};

function reportStatus(error: unknown) {
  return error instanceof Error && 'status' in error && typeof error.status === 'number' ? error.status : undefined;
}

function reportUnavailable(error: unknown) {
  const status = reportStatus(error);
  return status === 401 || status === 403 || status === 404;
}

function CaseSnapshot({ snapshot, evidence }: {
  snapshot: NonNullable<DiagnosisRun['caseSnapshot']>;
  evidence?: DiagnosisEvidence[];
}) {
  const { t } = useI18n();
  const archivedCase = {
    id: snapshot.caseId,
    input: snapshot.input,
    actualOutput: snapshot.actualOutput,
    expectedOutput: snapshot.referenceOutput,
  };
  return <section className="rounded-lg border border-border bg-card p-4 text-sm">
    <h2 className="font-medium">{t('diagnosis.diagnosis-run-view.input-source')}</h2>
    {snapshot.traceId && <p className="mt-2 break-all">
      Trace: {snapshot.traceId}{snapshot.traceRevision && <span className="text-foreground-muted"> · {t('diagnosis.diagnosis-run-view.evidence-version')} {snapshot.traceRevision}</span>}
    </p>}
    <p>{t('diagnosis.runParity.frozenEvaluationInputs', { count: snapshot.results.length })}</p>
    <details className="mt-2">
      <summary className="cursor-pointer">{t('diagnosis.runParity.viewScoringEvidence')}</summary>
      <pre className="mt-2 whitespace-pre-wrap break-words text-xs">{JSON.stringify({ case: archivedCase, results: snapshot.results }, null, 2)}</pre>
      {!!evidence?.length && <div className="mt-3"><EvidenceList items={evidence} /></div>}
      {!!snapshot.artifacts?.length && <ul aria-label={t('evaluation.experimentCaseDiagnosis.artifacts')} className="mt-3 space-y-1 text-xs text-foreground-muted">
        {snapshot.artifacts.map(artifact => <li key={artifact.id} className="break-all">{artifact.name} · {artifact.digest}</li>)}
      </ul>}
    </details>
  </section>;
}

function ModuleProgress({ progress }: { progress: NonNullable<DiagnosisRun['progress']> }) {
  const { t, localeTag } = useI18n();
  return <section className="space-y-3 rounded-lg border border-border p-4 text-sm">
    <h2 className="font-medium">{t('diagnosis.runParity.moduleProgress')}</h2>
    <ul className="grid gap-2 sm:grid-cols-2" aria-live="polite">
      {progress.map(step => <li key={step.module} className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1 rounded-md border border-border bg-card px-3 py-2">
        <span className="font-medium">{t('diagnosis.runParity.module.' + step.module)}</span>
        <StatusBadge status={step.state === 'failed' ? 'error' : step.state === 'completed' ? 'success' : 'running'} label={stateLabels(t)[step.state]} />
        {step.updatedAt && <time className="w-full text-xs tabular-nums text-foreground-muted" dateTime={step.updatedAt}>
          {new Date(step.updatedAt).toLocaleTimeString(localeTag)}
        </time>}
      </li>)}
    </ul>
  </section>;
}

function EvidenceList({ items, spanId, locateSpan }: {
  items: DiagnosisEvidence[];
  spanId?: string;
  locateSpan?: (traceId: string, spanId: string) => boolean;
}) {
  const { t: translate } = useI18n();
  return (
    <ul className="space-y-1">
      {items.map(({ artifact, traceId }, index) => (
        <li key={`${artifact.id}@${artifact.revision}:${index}`} className="break-all text-sm">
          {traceId
            ? <Link className="text-primary hover:underline"
              href={`/trace/${encodeURIComponent(traceId)}${spanId ? `?spanId=${encodeURIComponent(spanId)}` : ''}`}
              onClick={event => {
                if (spanId && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && locateSpan?.(traceId, spanId)) event.preventDefault();
              }}>{spanId ? translate('diagnosis.agent-debug-panel.jump-to-span') : `Trace ${traceId}`}</Link>
            : <span>{artifact.id}</span>}
          <span className="text-foreground-muted">{" "}{translate('diagnosis.diagnosis-run-view.evidence-version')}{" "}{artifact.revision}</span>
        </li>
      ))}
    </ul>
  );
}

function ArchivedFindings({ findings, indexed, locateSpan }: {
  findings: NonNullable<DiagnosisRun['findings']>;
  indexed: boolean;
  locateSpan?: (traceId: string, spanId: string) => boolean;
}) {
  const id = useId();
  const [expanded, setExpanded] = useState(() => new Set([0]));
  return <div className="space-y-2">
    {findings.map((finding, index) => {
      const open = expanded.has(index);
      const contentId = id + '-' + index;
      return <article key={contentId} data-diagnosis-finding="" className="overflow-hidden rounded-md border border-border">
        <h3 className="text-sm font-medium">
          <button type="button" aria-expanded={open} aria-controls={contentId}
            className="group flex w-full items-center gap-2 bg-background-secondary px-3 py-2 text-left hover:bg-accent"
            onClick={() => setExpanded(previous => {
              const next = new Set(previous);
              if (next.has(index)) next.delete(index);
              else next.add(index);
              return next;
            })}>
            <ChevronDown size={14} aria-hidden className="-rotate-90 shrink-0 text-foreground-muted group-aria-expanded:rotate-0" />
            <span className="min-w-0 break-words">{finding.code}</span>
          </button>
        </h3>
        <div id={contentId} hidden={!open} className="space-y-2 px-3 py-2">
          <p className="whitespace-pre-wrap break-words text-sm">{finding.explanation}</p>
          {!!finding.evidence.length && <EvidenceList items={finding.evidence} locateSpan={locateSpan}
            spanId={indexed ? /^span-error-([a-f0-9]{16})$/i.exec(finding.code)?.[1] : undefined} />}
        </div>
      </article>;
    })}
  </div>;
}

export function DiagnosisRunView({ projectId, runId, backHref }: { projectId: string; runId: string; backHref: string }) {
  const { t: translate } = useI18n();
  const router = useRouter();
  const [run, setRun] = useState<DiagnosisRun>();
  const [error, setError] = useState<unknown>();
  const [refresh, setRefresh] = useState(0);
  const [lastSyncedAt, setLastSyncedAt] = useState<number>();
  const [rerunning, setRerunning] = useState(false);
  const [rerunError, setRerunError] = useState<unknown>();
  const rerunRequest = useRef<AbortController | null>(null);
  const rerunKey = useRef<string>(undefined);
  useEffect(() => () => rerunRequest.current?.abort(), []);

  async function rerun() {
    if (!run?.caseSnapshot?.results.length || rerunRequest.current) return;
    const active = rerunRequest.current = new AbortController();
    rerunKey.current ??= safeUUID();
    setRerunning(true);
    setRerunError(undefined);
    try {
      const started = await caseDiagnosis.rerun(projectId, run.caseSnapshot, rerunKey.current, active.signal);
      if (!active.signal.aborted) router.push(diagnosisReportHref(started.id, backHref));
    } catch (failure) {
      if (!active.signal.aborted) {
        if (reportStatus(failure) === 401) {
          setRun(undefined);
          setLastSyncedAt(undefined);
          setError(failure);
        } else setRerunError(failure);
      }
    } finally {
      rerunRequest.current = null;
      if (!active.signal.aborted) setRerunning(false);
    }
  }

  useEffect(() => {
    const active = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const response = await diagnosis.getRun(projectId, runId, active.signal);
        if (active.signal.aborted) return;
        setError(undefined);
        setRun(previous => previous?.id === response.id && !response.progress?.length && previous.progress?.length
          ? { ...response, progress: previous.progress } : response);
        setLastSyncedAt(Date.now());
        if (response.state === 'queued' || response.state === 'running') timer = setTimeout(load, 1000);
      } catch (failure) {
        if (active.signal.aborted) return;
        if (reportUnavailable(failure)) {
          setRun(undefined);
          setLastSyncedAt(undefined);
          rerunRequest.current?.abort();
          setRerunning(false);
        }
        setError(failure);
        const status = reportStatus(failure);
        if (status === undefined || status === 429 || status >= 500) timer = setTimeout(load, 5000);
      }
    }
    void load();
    return () => {
      active.abort();
      clearTimeout(timer);
    };
  }, [projectId, runId, refresh]);

  const traceIds = new Set((run?.evidence?.map(item => item.traceId) ?? []).filter((id): id is string => Boolean(id)));
  if (run?.caseSnapshot?.traceId) traceIds.add(run.caseSnapshot.traceId);
  const traceId = traceIds.size === 1 ? traceIds.values().next().value : undefined;
  const archivedDebug = run?.debugReport;
  const archivedExecutionId = archivedDebug?.executionId;
  const isTraceArchive = Boolean(archivedDebug || run?.analyzer?.key === 'indexed-agent-debug');
  const source = useMemo(() => {
    const target = new URL(backHref, 'https://agent-insight.invalid');
    const filters = readFaultFilters(target.searchParams);
    const selector = archivedExecutionId ? { executionId: archivedExecutionId }
      : (target.pathname === '/fault' && readFaultSelector(target.searchParams)) || (traceId && { executionId: traceId });
    return selector ? { selector, executionHref: faultHref(filters, selector) } : undefined;
  }, [archivedExecutionId, backHref, traceId]);

  const reload = () => setRefresh(value => value + 1);
  const refreshAction = error !== undefined && <Button variant="outline" size="sm"
    onClick={reload}>{translate('diagnosis.diagnosis-run-view.re-query')}</Button>;

  function renderReport(locateSpan?: (traceId: string, spanId: string) => boolean) {
    const locateArchivedSpan = traceId && locateSpan ? (spanId: string) => locateSpan(traceId, spanId) : undefined;
    const latestStage = run?.progress?.reduce<NonNullable<DiagnosisRun['progress']>[number] | undefined>((previous, stage) =>
      !previous || (stage.updatedAt ?? '') >= (previous.updatedAt ?? '') ? stage : previous, undefined);
    return (
      <div className="max-w-4xl space-y-4">
        {!run && error !== undefined && <div role="alert" className="space-y-2 break-words text-sm text-error">
          {error instanceof ApiRequestError && error.details.code === 'ROUTE_NOT_FOUND' && <p>{translate('diagnosis.diagnosis-run-view.the-diagnosis-api-is-unavailable')}</p>}
          <p>{errorMessage(error)}</p>
          {reportStatus(error) === 401
            ? <Link className="text-primary hover:underline"
                href={'/login?' + new URLSearchParams({ returnTo: diagnosisReportHref(runId, backHref) })}>
                {translate('diagnosis.diagnosis-run-view.connect-to-project')}
              </Link>
            : refreshAction}
        </div>}
        {!run && error === undefined && <p role="status" className="text-sm text-foreground-muted">{translate('diagnosis.diagnosis-run-view.loading-diagnosis-task')}</p>}
        {run && <>
          {run.state === 'completed' && <a href={'#' + diagnosisOptimizationHistoryAnchor}
            className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">
            {translate('diagnosis.runParity.viewOptimizationHistory')}<ChevronDown className="size-4" aria-hidden />
          </a>}
          {run.caseSnapshot && <>
            <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
              <Link className="break-words text-primary hover:underline"
                href={'/experiments/' + encodeURIComponent(run.caseSnapshot.experimentId) + '/cases/' + encodeURIComponent(run.caseSnapshot.caseId)}>
                {run.caseSnapshot.experimentName ?? translate('diagnosis.runParity.sourceExperiment')} → Case
              </Link>
              <span role="status">{stateLabels(translate)[run.state]}</span>
            </div>
            <CaseSnapshot snapshot={run.caseSnapshot} evidence={run.evidence} />
          </>}
          {isTraceArchive && traceId && <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <Link className="break-words text-primary hover:underline" href={'/trace/' + encodeURIComponent(traceId)}>
              {translate('diagnosis.runParity.sourceTraceReport')}
            </Link>
            <span>{stateLabels(translate)[run.state]}</span>
          </div>}
          {!archivedDebug && <>
            <DiagnosisTaskSummary result={{ report: null, row: {
              id: run.id, status: taskStates[run.state], ranAt: run.createdAt, error: run.failure,
            } }} readError={error} lastSyncedAt={lastSyncedAt} latestStage={latestStage && {
              at: latestStage.updatedAt,
              summary: translate('diagnosis.runParity.module.' + latestStage.module) + ' · ' + stateLabels(translate)[latestStage.state],
            }} action={error !== undefined ? refreshAction : (run.state === 'completed' || run.state === 'failed') && Boolean(run.caseSnapshot?.results.length) &&
              <Button type="button" variant="outline" size="sm" disabled={rerunning} onClick={() => void rerun()}>
                {translate(rerunning ? 'diagnosis.runParity.rerunningCase' : 'diagnosis.runParity.rerunCase')}
              </Button>} />
            {rerunError !== undefined && <p role="alert" className="break-words text-error">{errorMessage(rerunError)}</p>}
            {run.analyzer && <p className="break-all text-xs text-foreground-muted">{translate('diagnosis.diagnosis-run-view.analyzer')}{" "}{run.analyzer.key} · {run.analyzer.version}</p>}
          </>}
          {!!run.progress?.length && <ModuleProgress progress={run.progress} />}
          {!run.caseSnapshot && !!run.evidence?.length && <section className="space-y-2 rounded-lg border border-border p-4">
            <h2 className="text-sm font-medium">{translate('diagnosis.diagnosis-run-view.input-source')}</h2>
            <EvidenceList items={run.evidence} />
          </section>}
          {archivedDebug && <>
            <DiagnosisTaskSummary result={{
              row: { id: run.debugProgress?.runId ?? run.id, status: 'done', ranAt: archivedDebug.generatedAt },
              report: archivedDebug, progress: run.debugProgress,
            }} readError={error} lastSyncedAt={lastSyncedAt} action={refreshAction} />
            <AgentDebugModuleEvidence report={archivedDebug} progress={run.debugProgress?.events ?? []}
              failed={false} readError={false} traceId={traceId} locateSpan={locateArchivedSpan} />
            <AgentDebugReportContent report={archivedDebug} traceId={traceId} locateSpan={locateArchivedSpan} />
          </>}
          {run.state === 'completed' && !archivedDebug && <section className="space-y-3 rounded-lg border border-border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-medium">{translate('diagnosis.diagnosis-run-view.diagnosis-report')}</h2>
              {!!run.findings?.length && <span className="text-xs text-foreground-muted">
                {translate('diagnosis.runParity.findingsCount', { count: run.findings.length })}
              </span>}
            </div>
            {run.report && <p className="break-all text-xs text-foreground-muted">{translate('diagnosis.diagnosis-run-view.report-id')}{" "}{run.report.id}{" "}{translate('diagnosis.diagnosis-run-view.version')}{" "}{run.report.revision}</p>}
            {isTraceArchive && <p className="text-sm text-foreground-muted">{translate('diagnosis.runParity.archivedDetailsUnavailable')}</p>}
            {run.findings?.length ? (
              <ArchivedFindings key={run.id} findings={run.findings} indexed={run.analyzer?.key === 'indexed-agent-debug'} locateSpan={locateSpan} />
            ) : <p className="text-sm text-foreground-muted">
              {run.findings ? translate('diagnosis.diagnosis-run-view.no-findings') : translate('diagnosis.diagnosis-run-view.the-server-did-not-return-a-report-summary')}
            </p>}
          </section>}
          {run.state === 'completed' && <DiagnosisOptimizationDraft key={run.id} projectId={projectId} run={run} />}
        </>}
      </div>
    );
  }

  const embedded = source && traceIds.size > 0;
  return <main className="flex min-h-0 min-w-0 flex-1 flex-col">
    <WorkspaceTopBar title={translate('nav.fault')} actions={!embedded && (
      <Button size="sm" variant="outline" asChild><Link href={backHref}>{translate('common.back')}</Link></Button>
    )} />
    <PageContainer>
      {embedded ? <ExecutionHistory key={source.executionHref} projectId={projectId} selector={source.selector}
        backHref={backHref} executionHref={source.executionHref}
        report={{ href: diagnosisReportHref(runId, backHref), traceIds, render: renderReport }} />
        : renderReport()}
    </PageContainer>
  </main>;
}
