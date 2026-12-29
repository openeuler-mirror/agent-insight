'use client';
import { DiagnosisOptimizationDraft, diagnosisOptimizationHistoryAnchor } from './DiagnosisOptimizationDraft';
import { isTeamDiagnosis } from '@/lib/modules/diagnosis/team-optimization';
import { teamPointLink } from '@/lib/modules/evaluation/evaluation-scoring-evidence';
import { readCaseDiagnosisContext } from '../../../../../../packages/core/diagnosis/interfaces/case-diagnosis-context';
import type { CaseDiagnosisSnapshot } from '../../../../../../packages/core/diagnosis/interfaces/case-diagnosis-service';
import { DiagnosisProtocolReport } from './DiagnosisProtocolReport';

import { safeUUID } from '@/lib/shared/client/safe-uuid';
import Link from 'next/link';
import { StatusBadge } from '@/components/shared/feedback/StatusBadge';
import { ChevronDown } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/shared/ui/button';
import { createDiagnosisClient, type DiagnosisEvidence, type DiagnosisRun } from '@/lib/api/modules/diagnosis/diagnosis';
import { createCaseDiagnosisApi } from '@/lib/api/modules/diagnosis/case-diagnosis';
import { experimentCaseHref } from '@/lib/modules/evaluation/experiment-case-page';
import { diagnosisReportHref, diagnosisSkillGroups, type DiagnosisSkillGroup } from '@/lib/modules/diagnosis/diagnosis-navigation';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import type { DebugStatus } from '@/lib/api/modules/diagnosis/execution-diagnosis';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import { DiagnosisModuleEvidence, DiagnosisReportContent } from './DiagnosisReportContent';
import { DiagnosisTaskSummary } from './DiagnosisTaskSummary';
import { DiagnosisSkillSuggestions } from './DiagnosisSkillSuggestions';
import { PageContainer } from '@/components/shared/layout/PageContainer';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { DiagnosisArtifacts } from './DiagnosisArtifacts';

const diagnosis = createDiagnosisClient();
const caseDiagnosis = createCaseDiagnosisApi();
const stateLabels = (translate: Translate): Record<DiagnosisRun['state'], string> => ({
  queued: translate('diagnosis.diagnosis-run-view.waiting-for-execution'), running: translate('diagnosis.diagnosis-run-view.diagnosing'), completed: translate('diagnosis.diagnosis-run-view.completed'), failed: translate('diagnosis.diagnosis-run-view.failed'), stopping: translate('diagnosis.protocol.state.stopping'), cancelled: translate('diagnosis.protocol.state.cancelled'),
});

const taskStates: Record<DiagnosisRun['state'], DebugStatus> = {
  queued: 'pending', running: 'running', completed: 'done', failed: 'failed', stopping: 'running', cancelled: 'skipped',
};

function reportStatus(error: unknown) {
  return error instanceof Error && 'status' in error && typeof error.status === 'number' ? error.status : undefined;
}

function reportUnavailable(error: unknown) {
  const status = reportStatus(error);
  return status === 401 || status === 403 || status === 404;
}

function CaseSnapshot({ snapshot, evidence }: {
  snapshot: CaseDiagnosisSnapshot;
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
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="break-all">{t('diagnosis.runParity.sourceCase', {
        experiment: snapshot.experimentName || snapshot.experimentId, caseId: snapshot.caseId,
      })}</span>
      <Link className="text-xs text-primary hover:underline" target="_blank" rel="noopener"
        href={experimentCaseHref(snapshot.experimentId, snapshot.caseId)}>
        {t('optimization.experiments.viewExperimentDetails')} ↗
      </Link>
    </div>
    {snapshot.traceId && <p className="mt-1 break-all text-xs">
      {t('diagnosis.runParity.traceId', { id: snapshot.traceId })}{snapshot.traceRevision && <span className="text-foreground-muted"> {t('diagnosis.diagnosis-run-view.evidence-version')} {snapshot.traceRevision}</span>}
    </p>}
    <p>{t('diagnosis.runParity.frozenEvaluationInputs', { count: snapshot.results.length })}</p>
    {snapshot.results.filter(r => r.evaluator === 'preset-team-valid-ids' || r.evaluator === 'preset-team-checks').map(result =>
      <div key={result.id} className="my-2 rounded border border-border p-3 text-xs">
        <strong>{t(result.evaluator === 'preset-team-valid-ids' ? 'team.f1' : 'team.checks')} · {result.humanScore ?? result.score ?? '—'}</strong>
        <span className="ml-2 break-all text-foreground-muted">{result.id}</span>
        <p>{typeof result.evidence?.summary === 'string' ? result.evidence.summary : result.summary}</p>
        {Array.isArray(result.evidence?.points) && result.evidence.points.map((point, i) => {
          const span = point?.evidence?.json?.spanId;
          const linked = teamPointLink(point, snapshot.traceId);
          return <div className="mt-2 flex flex-wrap gap-2" key={i}>
            <span>{String(point?.label ?? '')} · {typeof point?.score === 'number' ? point.score : '—'}</span>
            {linked && <Link className="text-primary" href={linked}>
              {t('team.open')} · {span} ↗</Link>}
          </div>;
        })}
      </div>)}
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

function TeamEvidenceReview({ run, projectId }: { run: DiagnosisRun; projectId: string }) {
  const { t } = useI18n();
  const rows = run.protocol?.result?.report.sections.find(section => section.type === 'table')?.rows ?? [];
  const allPassed = rows.length > 0 && rows.some(row => row[2] === 'PASS') &&
    rows.every(row => row[2] === 'PASS' || row[2] === 'NOT_APPLICABLE');
  const statusKeys: Record<string, string> = {
    NOT_APPLICABLE: 'team.notApplicable', PASS: 'team.reviewPass', MISSING_EVIDENCE: 'team.reviewMissing', CHECK_DELIVERY: 'team.reviewDelivery',
    INVALID_DELIVERY: 'team.invalidDelivery', CHECK_CALL: 'team.reviewCall', MANUAL_REVIEW: 'team.reviewManual',
  };
  return <section className="space-y-3 rounded-lg border border-border p-4">
    <h2 className="font-semibold">{t('team.reviewTitle')} · {rows.length}</h2>
    <p className="text-xs text-foreground-muted">{t('team.reviewScope')}</p>
    {rows.some(row => row[2] === 'INVALID_DELIVERY') &&
      <p className="rounded-lg border border-border p-3">{t('team.deliveryAdvice')}</p>}
    {allPassed && <p className="text-sm text-success">{t('team.noDeficit')}</p>}
    {!!run.skills?.length && <p className="break-all text-xs">{t('team.verifiedSkills')} · {run.skills.map(skill =>
      skill.name + ' v' + skill.version).join(' / ')}</p>}
    {rows.map(([label, score, state, detail], index) => <div className="rounded-lg bg-background-secondary p-3" key={index}>
      <div className="flex flex-wrap gap-2">
        <strong>{String(label)} · {typeof score === 'number' ? score : '—'}</strong>
        <span className={state === 'PASS' ? 'text-success' : 'text-foreground-secondary'}>
          {t(statusKeys[String(state)] ?? 'team.reviewMissing')}
        </span>
      </div>
      {state !== 'MISSING_EVIDENCE' && !!detail && <p className="mt-1 break-all text-xs">
        {String(detail)}
      </p>}
    </div>)}
    {diagnosisSkillGroups(run).map(group => <DiagnosisSkillSuggestions key={group.href} projectId={projectId}
      group={group} actions={group.suggestions.map(item => item.guidance || item.title)} />)}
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
              }}>{spanId ? translate('diagnosis.execution-diagnosis-panel.jump-to-span') : `Trace ${traceId}`}</Link>
            : <span>{artifact.id}</span>}
          <span className="text-foreground-muted">{" "}{translate('diagnosis.diagnosis-run-view.evidence-version')}{" "}{artifact.revision}</span>
        </li>
      ))}
    </ul>
  );
}

function ArchivedFindings({ projectId, groups, findings, indexed, locateSpan }: {
  projectId: string;
  groups: DiagnosisSkillGroup[];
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
      const group = groups.find(group => group.suggestions.some(item => item.findingIndex === index));
      const guidance = finding.correctionGuidance?.trim();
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
          {open && group && <DiagnosisSkillSuggestions projectId={projectId} group={group}
            actions={guidance && !finding.explanation.includes(guidance) ? [guidance] : []} />}
          {!!finding.evidence.length && <EvidenceList items={finding.evidence} locateSpan={locateSpan}
            spanId={indexed ? /^span-error-([a-f0-9]{16})$/i.exec(finding.code)?.[1] : undefined} />}
        </div>
      </article>;
    })}
  </div>;
}

export function DiagnosisRunView({ projectId, runId, backHref }: { projectId: string; runId: string; backHref: string }) {
  const { t: translate, locale } = useI18n();
  const router = useRouter();
  const [run, setRun] = useState<DiagnosisRun>();
  const caseSnapshot = run ? readCaseDiagnosisContext(run) : undefined;
  const [error, setError] = useState<unknown>();
  const [refresh, setRefresh] = useState(0);
  const [lastSyncedAt, setLastSyncedAt] = useState<number>();
  const [rerunning, setRerunning] = useState(false);
  const [rerunError, setRerunError] = useState<unknown>();
  const rerunRequest = useRef<AbortController | null>(null);
  const rerunKey = useRef<string>(undefined);
  useEffect(() => () => rerunRequest.current?.abort(), []);

  async function runAgain(operation: (key: string, signal: AbortSignal) => Promise<{ id: string }>) {
    if (rerunRequest.current) return;
    const active = rerunRequest.current = new AbortController();
    rerunKey.current ??= safeUUID();
    setRerunning(true);
    setRerunError(undefined);
    try {
      const started = await operation(rerunKey.current, active.signal);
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
        if (['queued','running','stopping'].includes(response.state)) timer = setTimeout(load, 1000);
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
  if (caseSnapshot?.traceId) traceIds.add(caseSnapshot.traceId);
  const traceId = traceIds.size === 1 ? traceIds.values().next().value : undefined;
  const archivedDebug = run?.debugReport;
  const archivedExecutionId = archivedDebug?.executionId;
  const isTraceArchive = Boolean(archivedDebug || run?.analyzer?.key === 'indexed-trace-diagnosis');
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
          {isTeamDiagnosis(run) && run.state === 'completed' && <a href={'#' + diagnosisOptimizationHistoryAnchor}
            onClick={() => {
              const history = document.getElementById(diagnosisOptimizationHistoryAnchor);
              if (history instanceof HTMLDetailsElement) history.open = true;
            }}
            className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">
            {translate('diagnosis.runParity.viewOptimizationHistory')}<ChevronDown className="size-4" aria-hidden />
          </a>}
          {caseSnapshot && <>
            <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
              <Link className="break-words text-primary hover:underline"
                href={'/experiments/' + encodeURIComponent(caseSnapshot.experimentId) + '/cases/' + encodeURIComponent(caseSnapshot.caseId)}>
                {caseSnapshot.experimentName ?? translate('diagnosis.runParity.sourceExperiment')} → Case
              </Link>
              <span role="status">{stateLabels(translate)[run.state]}</span>
            </div>
            <CaseSnapshot snapshot={caseSnapshot} evidence={run.evidence} />
          </>}
          {isTraceArchive && traceId && <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <Link className="break-words text-primary hover:underline" href={'/trace/' + encodeURIComponent(traceId)}>
              {translate('diagnosis.runParity.sourceTraceReport')}
            </Link>
            <span>{stateLabels(translate)[run.state]}</span>
          </div>}
          {!archivedDebug && !run.diagnosisDetails && <>
            <DiagnosisTaskSummary result={{ report: null, row: {
              id: run.id, status: taskStates[run.state], ranAt: run.createdAt, error: run.failure,
            } }} readError={error} lastSyncedAt={lastSyncedAt} latestStage={latestStage && {
              at: latestStage.updatedAt,
              summary: translate('diagnosis.runParity.module.' + latestStage.module) + ' · ' + stateLabels(translate)[latestStage.state],
            }} action={error !== undefined ? refreshAction : (run.state === 'completed' || run.state === 'failed') && Boolean(caseSnapshot?.results.length) &&
              <Button type="button" variant="outline" size="sm" disabled={rerunning} onClick={() => caseSnapshot && void runAgain((key, signal) => caseDiagnosis.rerun(projectId, caseSnapshot, key, signal))}>
                {translate(rerunning ? 'diagnosis.runParity.rerunningCase' : 'diagnosis.runParity.rerunCase')}
              </Button>} />
            {rerunError !== undefined && <p role="alert" className="break-words text-error">{errorMessage(rerunError)}</p>}
            {run.analyzer && <p className="break-all text-xs text-foreground-muted">{translate('diagnosis.diagnosis-run-view.analyzer')}{" "}{run.analyzer.key}</p>}
          </>}
          {run.diagnosisDetails && <DiagnosisArtifacts projectId={projectId} run={run} reload={reload} />}
          {!!run.progress?.length && <ModuleProgress progress={run.progress} />}
          {!caseSnapshot && !!run.evidence?.length && <section className="space-y-2 rounded-lg border border-border p-4">
            <h2 className="text-sm font-medium">{translate('diagnosis.diagnosis-run-view.input-source')}</h2>
            <EvidenceList items={run.evidence} />
          </section>}
          {archivedDebug && <>
            <DiagnosisTaskSummary result={{
              row: { id: run.debugProgress?.runId ?? run.id, status: 'done', ranAt: archivedDebug.generatedAt },
              report: archivedDebug, progress: run.debugProgress,
            }} readError={error} lastSyncedAt={lastSyncedAt} action={refreshAction} />
            <DiagnosisModuleEvidence report={archivedDebug} progress={run.debugProgress?.events ?? []}
              failed={false} readError={false} traceId={traceId} locateSpan={locateArchivedSpan} />
            <DiagnosisReportContent report={archivedDebug} traceId={traceId} locateSpan={locateArchivedSpan} />
            {!run.diagnosisDetails && diagnosisSkillGroups(run).map(group =>
              <DiagnosisSkillSuggestions key={group.href} projectId={projectId} group={group}
                actions={group.suggestions.map(item => item.guidance ?? item.title)} />)}
          </>}
          {run.state === 'completed' && !archivedDebug && !run.diagnosisDetails && <section className="space-y-3 rounded-lg border border-border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-medium">{translate('diagnosis.diagnosis-run-view.diagnosis-report')}</h2>
              {!!run.findings?.length && <span className="text-xs text-foreground-muted">
                {translate('diagnosis.runParity.findingsCount', { count: run.findings.length })}
              </span>}
            </div>
            {run.report && <p className="break-all text-xs text-foreground-muted">{translate('diagnosis.diagnosis-run-view.report-id')}{" "}{run.report.id}{" "}{translate('diagnosis.diagnosis-run-view.version')}{" "}{run.report.revision}</p>}
            {isTraceArchive && <p className="text-sm text-foreground-muted">{translate('diagnosis.runParity.archivedDetailsUnavailable')}</p>}
            {run.findings?.length ? (
              <ArchivedFindings key={run.id} projectId={projectId} groups={diagnosisSkillGroups(run)}
                findings={run.findings} indexed={run.analyzer?.key === 'indexed-trace-diagnosis'} locateSpan={locateSpan} />
            ) : <p className="text-sm text-foreground-muted">
              {run.findings ? translate('diagnosis.diagnosis-run-view.no-findings') : translate('diagnosis.diagnosis-run-view.the-server-did-not-return-a-report-summary')}
            </p>}
          </section>}
        </>}
      </div>
    );
  }

  if (run?.protocol) return <main className="flex min-h-0 min-w-0 flex-1 flex-col">
    <WorkspaceTopBar title={run.protocol.binding.descriptor.title[locale]} />
    <PageContainer className="space-y-4 text-sm"><div><Link href={backHref} className="inline-flex items-center rounded-md border border-border bg-card px-2.5 align-top text-[11px] leading-[18px] text-foreground-secondary hover:bg-background-secondary focus-visible:outline-2 focus-visible:outline-primary">{backHref==='/diagnosis'?translate('diagnosis.workbench.12a6637c3c'):'← '+translate('common.back')}</Link></div>{caseSnapshot&&<CaseSnapshot snapshot={caseSnapshot} evidence={run.evidence}/>}
      {run.state === 'completed' && run.protocol.binding.descriptor.ref.key === 'team-evidence'
        ? <TeamEvidenceReview run={run} projectId={projectId} />
        : <DiagnosisProtocolReport projectId={projectId} run={run} reload={reload} />}
      {run.canResumeRootCause && <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" size="sm" disabled={rerunning}
          onClick={() => void runAgain((key, signal) => diagnosis.resume(projectId, run.id, key, signal))}>
          {translate(rerunning ? 'diagnosis.runParity.resumingRootCause' : 'diagnosis.runParity.resumeRootCause')}
        </Button>
        {rerunError !== undefined && <p role="alert" className="break-words text-error">{errorMessage(rerunError)}</p>}
      </div>}
      {isTeamDiagnosis(run) && <DiagnosisOptimizationDraft historyOnly key={run.id} projectId={projectId} run={run} />}
      {error!==undefined&&<p role="alert" className="text-error">{errorMessage(error)}</p>}
    </PageContainer>
  </main>;
  return <main className="flex min-h-0 min-w-0 flex-1 flex-col">
    <WorkspaceTopBar title={translate('nav.fault')} actions={
      <Button size="sm" variant="outline" asChild><Link href={backHref}>{translate('common.back')}</Link></Button>
    } />
    <PageContainer>{renderReport()}
      {run && isTeamDiagnosis(run) && <DiagnosisOptimizationDraft historyOnly key={run.id} projectId={projectId} run={run} />}
    </PageContainer>
  </main>;
}
