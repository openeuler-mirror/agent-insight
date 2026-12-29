'use client';

import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useId, useState } from 'react';
import { AnalysisMatchPanel } from '@/components/modules/diagnosis/DiagnosisPanel';
import { StatusBadge, type StatusKind } from '@/components/shared/feedback/StatusBadge';
import { PageHeader } from '@/components/shared/layout/PageContainer';
import { Button } from '@/components/shared/ui/button';
import { createClientInstallApi } from '@/lib/api/modules/foundation/device-management/client-install';
import { createCustomEvaluatorApi } from '@/lib/api/modules/evaluation/custom-evaluators';
import { createAnalysisMatchApi } from '@/lib/api/modules/diagnosis/analysis-match';
import { createEvaluationClient } from '@/lib/api/modules/evaluation/evaluation';
import { createExperimentManagementApi } from '@/lib/api/modules/evaluation/experiment-management';
import { createFaultHistoryClient } from '@/lib/api/modules/observation/fault-history';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { caseAnalysisDefaults, indexedTrajectoryExecution, isPartialTrajectoryResult, readTrajectoryCaseConfig, trajectoryEvaluatorTraces, trajectoryFailure, type TrajectoryCaseConfig, type TrajectoryExecutionReference } from '@/lib/modules/evaluation/trajectory-analysis';
import {
  createTrajectoryEvaluationApi, type TrajectoryBackend, type TrajectoryDraft,
  type TrajectoryInput, type TrajectoryResult, type TrajectoryRun,
} from '@/lib/api/modules/evaluation/trajectory-evaluation';
import { InsightReadState, useInsightRead } from '../../shared/feedback/InsightReadState';
import { TrajectoryBatchDialog } from './TrajectoryBatchDialog';
import { TrajectoryBatchPicker } from './TrajectoryBatchPicker';
import { TrajectoryCaseConfiguration } from './TrajectoryCaseConfiguration';
import { TrajectoryAnalysisSummary } from './TrajectoryAnalysisSummary';
import { TrajectoryExecutionTable, useTrajectoryRetryFeedback } from './TrajectoryExecutionTable';
import { ScoringEvidence } from './ScoringEvidence';
import { TrajectoryRunForm } from './TrajectoryRunForm';
import { useEvaluationMutation } from './useEvaluationMutation';
import { useI18n } from '@/i18n/provider';

const api = createTrajectoryEvaluationApi();
const identityApi = createClientInstallApi();
const customEvaluatorApi = createCustomEvaluatorApi();
const experiments = createEvaluationClient();
const experimentCases = createExperimentManagementApi();
const executions = createFaultHistoryClient();
const analysis = createAnalysisMatchApi();
const tableCopy = 'evaluation.trajectoryExecutionTable.';
const statusStyles: Record<TrajectoryResult['status'], StatusKind> = {
  pending: 'pending', running: 'running', done: 'success', failed: 'error', cancelled: 'cancelled',
};

function score(value?: number | null, localeTag = 'zh-CN') {
  return value == null ? '—' : (value * 100).toLocaleString(localeTag, { maximumFractionDigits: 1 });
}

function isActive(row: TrajectoryResult) {
  return row.status === 'pending' || row.status === 'running';
}

function trajectoryPath(backend: TrajectoryBackend, skill?: string, version?: number, runId?: string, taskId?: string) {
  const query = new URLSearchParams({ backend });
  if (skill) query.set('skill', skill);
  if (version !== undefined) query.set('version', String(version));
  if (runId) query.set('runId', runId);
  if (taskId) query.set('taskId', taskId);
  return '/skill-eval/trajectory?' + query;
}

async function readTrajectoryExecution(projectId: string, reference: TrajectoryExecutionReference, signal: AbortSignal) {
  const indexed = indexedTrajectoryExecution(reference);
  if (indexed) return indexed;
  const selector = reference.executionId ? { executionId: reference.executionId }
    : reference.taskId ? { taskId: reference.taskId } : undefined;
  if (!selector) return undefined;
  const linked = await executions.detail(projectId, selector, signal);
  return linked && (!reference.traceId || linked.traceId === reference.traceId) ? linked : undefined;
}

type AlignmentUpdate = { executionId: string } | { error: string };

function AutomaticAlignment({ projectId, rows, visible, onUpdate }: {
  projectId: string; rows: TrajectoryResult[]; visible: boolean;
  onUpdate(rowId: string, update: AlignmentUpdate): void;
}) {
  const { t } = useI18n();
  const [outcome, setOutcome] = useState<{ failed: number; completed: number }>();
  useEffect(() => {
    const controller = new AbortController();
    const previous = new Map<string, AlignmentUpdate>();
    let failed = 0;
    let completed = 0;
    async function align() {
      for (const row of rows) {
        if (controller.signal.aborted) return;
        let executionId: string | undefined;
        let update: AlignmentUpdate;
        try {
          executionId = row.executionId ?? (await readTrajectoryExecution(projectId, row, controller.signal))?.executionId;
          if (controller.signal.aborted) return;
          if (!executionId) throw new Error(t('evaluation.trajectoryEvaluation.couldNotFindTheCorrespondingArchived') + ' · WEB_TRAJECTORY_EXECUTION_NOT_FOUND');
          const existing = previous.get(executionId);
          if (existing) {
            onUpdate(row.id, existing);
            continue;
          }
          await analysis.run(projectId, executionId, 'compare', controller.signal);
          update = { executionId };
          completed++;
        } catch (error) {
          if (controller.signal.aborted) return;
          update = { error: errorMessage(error) };
          failed++;
        }
        if (controller.signal.aborted) return;
        if (executionId) previous.set(executionId, update);
        onUpdate(row.id, update);
      }
      if (!controller.signal.aborted) setOutcome({ completed, failed });
    }
    void align();
    return () => controller.abort();
  }, [projectId, rows, onUpdate]);

  return visible ? <p role="status" className="text-sm">
    {outcome ? t('evaluation.trajectoryEvaluation.completed2') + outcome.completed + t('evaluation.trajectoryEvaluation.flowAlignments')
      : t('evaluation.trajectoryEvaluation.aligningCompletedTrajectories')}
    {outcome && outcome.failed > 0 && <span className="ml-2 text-error">
      {t('evaluation.trajectoryEvaluation.automaticAlignmentFailed', { count: outcome.failed })}
    </span>}
  </p> : null;
}

function TrajectoryResultDetails({ projectId, backend, row, alignment, onAligned }: {
  projectId: string; backend: TrajectoryBackend; row: TrajectoryResult; alignment?: AlignmentUpdate;
  onAligned?: () => void;
}) {
  const { t } = useI18n();
  const read = useCallback((signal: AbortSignal) => api.result(projectId, row.id, signal), [projectId, row.id]);
  const detail = useInsightRead(read, backend === 'independent');
  const data = detail?.data ?? row;
  const { executionId: recordedExecutionId, taskId, traceId: recordedTraceId } = data;
  const indexed = indexedTrajectoryExecution(data);
  const lookupNeeded = !indexed && Boolean((recordedExecutionId || taskId) && (!recordedExecutionId || !recordedTraceId));
  const readExecution = useCallback((signal: AbortSignal) =>
    readTrajectoryExecution(projectId, { executionId: recordedExecutionId, taskId, traceId: recordedTraceId }, signal),
  [projectId, recordedExecutionId, taskId, recordedTraceId]);
  const lookup = useInsightRead(readExecution, lookupNeeded);
  const reference = indexed ?? (lookup?.data && indexedTrajectoryExecution(lookup.data));
  const executionId = reference?.executionId ?? recordedExecutionId ?? lookup?.data?.executionId;
  const traceId = reference?.traceId ?? recordedTraceId ?? lookup?.data?.traceId;
  const spanId = reference?.spanId;
  const diagnostic = data.diagnostic;

  return <div className="space-y-3 rounded-md border border-border p-3 text-sm">
    {backend === 'independent' && <InsightReadState state={detail} loading={t('evaluation.trajectoryEvaluation.loadingScoreDetails')} />}
    {data.traceAgentName && <p>{t('common.agent')} · {data.traceAgentName}</p>}
    {data.traceInput && <p className="whitespace-pre-wrap break-words">{t('evaluation.trajectoryEvaluation.input', { traceInput: data.traceInput })}</p>}
    {data.traceOutput && <p className="whitespace-pre-wrap break-words">{t('evaluation.trajectoryEvaluation.output', { traceOutput: data.traceOutput })}</p>}
    {data.reasonText && <p className="whitespace-pre-wrap break-words">{data.reasonText}</p>}
    {data.customEvaluationScore != null && <p>{t('evaluation.trajectoryEvaluation.custom')}{score(data.customEvaluationScore)}</p>}
    {diagnostic && <div className="space-y-1">
      <p role="alert" className="text-error">{trajectoryFailure(t, data)}</p>
      {diagnostic.reason && <p>{diagnostic.reason}</p>}
      {diagnostic.nextAction && <p>{diagnostic.nextAction}</p>}
    </div>}
    {data.rootCauseStep != null && <p>{t('evaluation.trajectoryEvaluation.rootCauseStep', { rootCauseStep: data.rootCauseStep })}</p>}
    {data.dimensionScores && <ul className="grid gap-2 sm:grid-cols-2">
      {Object.entries(data.dimensionScores).map(([key, value]) => <li key={key}>{key} · {value}</li>)}
    </ul>}
    {data.customEvaluations?.length ? <details>
      <summary className="cursor-pointer">{t('evaluation.trajectoryEvaluation.customScores')}</summary>
      <ul className="mt-2 space-y-3">
        {data.customEvaluations.map(item => {
          const explanation = item.output?.summary ?? item.reason;
          const evidence = item.output?.evidence;
          return <li key={item.evaluatorId} className="rounded border border-border p-3">
            <p className="font-medium">{item.evaluatorName ?? item.evaluatorId} · {score(item.score)}</p>
            {explanation && <p className="mt-1 whitespace-pre-wrap break-words">{explanation}</p>}
            <ScoringEvidence evaluatorId={item.evaluatorId} traceId={data.traceId ?? undefined} visibleSummary={explanation}
              evidence={{ ...(evidence ?? {}), points: item.output?.points ?? item.points }} collapsiblePoints />
          </li>;
        })}
      </ul>
    </details> : null}
    {([[t('evaluation.trajectoryEvaluation.deviationSteps'), data.deviationSteps], [t('evaluation.trajectoryEvaluation.analysisRecord'), data.rawAnalysis]] as const).map(([name, value]) =>
      value && (!Array.isArray(value) || value.length > 0) &&
        <details key={name}><summary className="cursor-pointer">{name}</summary>
          <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify(value, null, 2)}</pre>
        </details>)}
    {lookupNeeded && <InsightReadState state={lookup} loading={t('evaluation.trajectoryEvaluation.findingTheLinkedExecution')} />}
    <div className="flex flex-wrap gap-3">
      {traceId && <Link className="text-primary hover:underline"
        href={'/trace/' + encodeURIComponent(traceId) + (spanId ? '?' + new URLSearchParams({ spanId }) : '')}>
        {t('evaluation.trajectoryEvaluation.viewTrace')}
      </Link>}
      {data.customEvaluations?.map(item => item.evaluationTraceId && /^[a-f0-9]{32}$/.test(item.evaluationTraceId) &&
        <Link key={item.evaluatorId} className="text-primary hover:underline" href={'/trace/' + item.evaluationTraceId}>
          {item.evaluatorName ?? item.evaluatorId} · {t('evaluation.experimentCaseDetail.viewEvaluationTrace')}
        </Link>)}
      {backend === 'experiment' && row.caseId && <Link className="text-primary hover:underline"
        href={'/experiments/' + encodeURIComponent(row.evaluatorRunId) + '/cases/' + encodeURIComponent(row.caseId)}>{t('evaluation.trajectoryEvaluation.viewScoresAndEvidenceByEvaluator')}</Link>}
    </div>
    {executionId && !isActive(row) && <AnalysisMatchPanel key={executionId} projectId={projectId} executionId={executionId} onAligned={onAligned}
      refreshAfter={alignment && 'executionId' in alignment && alignment.executionId === executionId ? alignment : undefined} />}
  </div>;
}

function RunActions({
  projectId, backend, run, running, reload, onDelete,
}: { projectId: string; backend: TrajectoryBackend; run: TrajectoryRun; running: boolean; reload: () => void; onDelete?: () => void }) {
  const { t, localeTag } = useI18n();
  const mutation = useEvaluationMutation();
  const [notice, setNotice] = useState('');
  const experiment = backend === 'experiment';
  const cancel = experiment ? t('evaluation.trajectoryEvaluation.cancelCurrentEvaluation') : t('evaluation.trajectoryEvaluation.stopMyRunningEvaluations');
  return <section className="space-y-2 text-sm">
    <div className="flex flex-wrap items-center gap-2">
      <p className="mr-auto">{t('evaluation.trajectoryEvaluation.tracesCompletedInProgressFailedAverage', { traceCount: run.traceCount, doneCount: run.doneCount, runningCount: run.runningCount, failedCount: run.failedCount, value5: score(run.avgScore, localeTag) })}</p>
      {!experiment && <Button variant="outline" size="sm" disabled={mutation.busy} onClick={() => void mutation.run('watch:' + !run.autoWatch, async signal => {
        const result = await api.watch(projectId, run.runId, !run.autoWatch, signal);
        if (!signal.aborted) {
          setNotice(result.autoWatch ? t('evaluation.trajectoryEvaluation.automaticEvaluationIsOn') + result.watchedAgent : t('evaluation.trajectoryEvaluation.automaticEvaluationIsOff'));
          reload();
        }
      })}>{run.autoWatch ? t('evaluation.trajectoryEvaluation.turnOffAutomaticObservation') : t('evaluation.trajectoryEvaluation.turnOnAutomaticObservation')}</Button>}
      {running && <Button variant="outline" size="sm" disabled={mutation.busy} onClick={() => {
        if (!window.confirm(experiment ? t('evaluation.trajectoryEvaluation.cancelEvaluationForThisBatch') : t('evaluation.trajectoryEvaluation.stopThisAccountSRunningEvaluations'))) return;
        void mutation.run('cancel', async signal => {
          if (experiment) await experiments.cancelExperiment(projectId, run.runId, signal);
          else await api.stopOwnedEvaluations(projectId, signal);
          if (!signal.aborted) { setNotice(t('evaluation.trajectoryEvaluation.stopRequested')); reload(); }
        });
      }}>{cancel}</Button>}
      {!running && onDelete && <Button variant="outline" size="sm" disabled={mutation.busy} onClick={() => {
        if (!window.confirm(t('evaluation.trajectoryEvaluation.deleteBatch') + run.taskTitle + t('evaluation.trajectoryEvaluation.andItsEvaluationResults'))) return;
        void mutation.run('delete', async signal => {
          if (experiment) await experimentCases.deleteExperiment(projectId, run.runId, signal);
          else await api.deleteRun(projectId, run.runId, signal);
          if (!signal.aborted) onDelete();
        });
      }}>{t('evaluation.trajectoryEvaluation.deleteBatch2')}</Button>}
    </div>
    {run.taskDescription && <p className="whitespace-pre-wrap break-words">{run.taskDescription}</p>}
    {run.autoWatch && <p className="text-foreground-muted">{t('evaluation.trajectoryEvaluation.automaticObservation')} {run.watchedAgent || run.executionAgent}</p>}
    {notice && <p role="status">{notice}</p>}
    {mutation.error && <p role="alert" className="text-error">{mutation.error}</p>}
  </section>;
}

function ResultRow({
  projectId, backend, row, alignment, clearAlignmentError, bothScoresExpected, reload, onRetry, onRetried, markRetry,
}: { projectId: string; backend: TrajectoryBackend; row: TrajectoryResult; bothScoresExpected: boolean;
  alignment?: AlignmentUpdate; clearAlignmentError: (rowId: string) => void;
  reload: () => void; onRetry: (id: string) => void; onRetried: (result: ResultRevision) => void; markRetry: (row: TrajectoryResult, pending: boolean) => void }) {
  const { t, localeTag } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const detailId = useId();
  const mutation = useEvaluationMutation();
  const experiment = backend === 'experiment';
  const target = indexedTrajectoryExecution(row);
  const task = row.taskId || row.executionId || row.traceId;
  const label = row.traceInput || task || row.id;
  const traceHref = target ? '/trace/' + encodeURIComponent(target.traceId) +
    (target.spanId ? '?' + new URLSearchParams({ spanId: target.spanId }) : '')
    : task && '/trace?' + new URLSearchParams(row.executionId ? { executionId: row.executionId } : { taskId: task });
  const resultHref = experiment && row.caseId
    ? '/experiments/' + encodeURIComponent(row.evaluatorRunId) + '/cases/' + encodeURIComponent(row.caseId) : undefined;
  const evaluatorTraces = trajectoryEvaluatorTraces(row.rawAnalysis);
  const failure = trajectoryFailure(t, row);
  const alignmentFailure = !isActive(row) && alignment && 'error' in alignment ? alignment.error : undefined;
  const customFailed = row.customEvaluations?.some(item => item.executionFailed ??
    Boolean(item.errorCode && !['TRAJECTORY_REFERENCE_NOT_FOUND', 'EXPERIMENT_CUSTOM_DATASET_INPUT_MISMATCH'].includes(item.errorCode)));
  const partial = row.status === 'done' && (customFailed || (bothScoresExpected && isPartialTrajectoryResult(row)));
  const alreadyEvaluated = experiment && row.status === 'done' && !customFailed && row.resultEvaluationScore != null && row.trajectoryScore != null;
  const canRetry = alreadyEvaluated || ((row.status === 'failed' || row.status === 'cancelled' || (experiment && partial)) &&
    (experiment ? !!row.caseId : !!row.taskId));
  const canRemove = !isActive(row) && (!experiment || !!row.caseId);
  const toggle = () => setExpanded(value => !value);
  const toggleProps = { onClick: toggle, 'aria-expanded': expanded, 'aria-controls': detailId };
  function retry() {
    if (alreadyEvaluated) {
      window.alert(t(tableCopy + 'alreadyEvaluated'));
      return;
    }
    if (!experiment && row.taskId) { onRetry(row.taskId); return; }
    const caseId = row.caseId;
    if (caseId) void mutation.run('retry:' + caseId, async (signal, key) => {
      markRetry(row, true);
      try {
        await experimentCases.retryCase(projectId, row.evaluatorRunId, caseId, key, signal);
        if (!signal.aborted) onRetried(row);
      } catch (error) {
        markRetry(row, false);
        throw error;
      }
    });
  }
  function remove() {
    if (!window.confirm(t('evaluation.trajectoryEvaluation.removeTheEvaluationResultForExecution') + (task ?? row.id) + t('evaluation.trajectoryEvaluation.message198'))) return;
    void mutation.run('delete:' + row.id, async signal => {
      if (experiment && row.caseId) await experimentCases.deleteCase(projectId, row.evaluatorRunId, row.caseId, signal);
      else await api.deleteResult(projectId, row.evaluatorRunId, row.id, signal);
      if (!signal.aborted) reload();
    });
  }
  return <>
    <tr className="cursor-pointer border-t border-border hover:bg-background-secondary/60" onClick={event => {
      if (event.target instanceof Element && !event.target.closest('a, button')) toggle();
    }}>
      <td className="px-3 py-2">
        <button type="button" {...toggleProps} title={label} className="block max-w-full truncate text-left font-medium hover:text-primary">{label}</button>
      </td>
      <td className="px-3 py-2">
        {traceHref && task ? <Link href={traceHref} target="_blank" rel="noopener noreferrer" title={task}
          className="block truncate font-mono text-primary hover:underline">{task}</Link> : '—'}
      </td>
      <td className="space-y-1 px-3 py-2">
        {evaluatorTraces.length === 0 ? '—' : evaluatorTraces.map(({ kind, id }) => (
          <Link key={kind} href={'/trace?' + new URLSearchParams({ taskId: id })} target="_blank" rel="noopener noreferrer"
            className="flex min-w-0 items-center gap-1 text-primary hover:underline" title={id}>
            <span className="shrink-0">{t(tableCopy + (kind === 'result' ? 'resultEvaluator' : kind))}</span><span className="truncate font-mono">{id}</span>
          </Link>
        ))}
      </td>
      <td className="px-3 py-2">
        <StatusBadge status={partial ? 'warning' : statusStyles[row.status]} label={t(tableCopy + (partial ? 'partial' : row.status))}
          title={failure || undefined} />
      </td>
      <td className="px-3 py-2">
        {resultHref ? <Button asChild size="sm" variant="outline" className="h-7 px-2 text-xs">
          <Link href={resultHref} target="_blank" rel="noopener noreferrer">{t(tableCopy + 'view')}</Link>
        </Button> : <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" {...toggleProps}>
          {t(expanded ? 'evaluation.trajectoryEvaluation.collapse' : 'evaluation.trajectoryEvaluation.details')}
        </Button>}
      </td>
      {[row.resultEvaluationScore, row.trajectoryScore].map((value, index) => {
        const points = value == null ? undefined : Math.round(value * 100);
        const color = points === undefined ? 'text-foreground-muted' : points >= 80 ? 'text-success' : points >= 60 ? 'text-warning' : 'text-error';
        return <td key={index} className={'px-3 py-2 text-right font-mono font-semibold tabular-nums ' + color}>
          {points?.toLocaleString(localeTag) ?? '—'}
        </td>;
      })}
      <td className="px-3 py-2">
        <div className="flex gap-1 whitespace-nowrap">
          <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs" disabled={!canRetry || mutation.busy}
            title={t(experiment ? 'evaluation.trajectoryEvaluation.retryEvaluation' : 'evaluation.trajectoryEvaluation.reEvaluateInANewBatch')}
            onClick={retry}>{t(tableCopy + 'retry')}</Button>
          <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs text-error" disabled={!canRemove || mutation.busy}
            onClick={remove}>{t(tableCopy + 'delete')}</Button>
        </div>
      </td>
    </tr>
    {(failure || alignmentFailure || mutation.error || expanded) && <tr id={detailId}>
      <td colSpan={8} className="space-y-2 border-t border-border bg-background-secondary p-3">
        {failure && <p role="alert" className="break-words text-sm text-error">{failure}</p>}
        {alignmentFailure && <p role="alert" className="break-words text-sm text-error">
          {t('evaluation.trajectoryEvaluation.flowAlignmentFailed', { error: alignmentFailure })}
        </p>}
        {mutation.error && <p role="alert" className="break-words text-sm text-error">{mutation.error}</p>}
        {expanded && <TrajectoryResultDetails projectId={projectId} backend={backend} row={row} alignment={alignment}
          onAligned={alignmentFailure ? () => clearAlignmentError(row.id) : undefined} />}
      </td>
    </tr>}
  </>;
}

type ResultRevision = Pick<TrajectoryResult, 'id' | 'updatedAt'>;
type AlignmentBatch = { id: string; tasks: string[]; results: ResultRevision[] };
function taskIds(input: TrajectoryInput) {
  switch (input.mode) {
    case 'traces': return input.taskIds;
    case 'pairs': return input.pairs.flatMap(pair => pair.taskId ? [pair.taskId] : []);
    default: return [];
  }
}

export function TrajectoryEvaluation({ projectId, backend, skill, version, initialRunId, initialTaskId }: {
  projectId: string; backend: TrajectoryBackend; skill?: string; version?: number; initialRunId?: string; initialTaskId?: string;
}) {
  const { t, localeTag } = useI18n();
  const mutation = useEvaluationMutation();
  const [refresh, setRefresh] = useState(0);
  const [poll, setPoll] = useState(0);
  const [offset, setOffset] = useState(0);
  const scoped = backend === 'experiment' && !!skill;
  const [choice, setChoice] = useState<{ id: string; fromLink?: true }>(() => initialRunId
    ? { id: initialRunId, fromLink: true } : { id: '' });
  const [restored, setRestored] = useState(!scoped || !!initialRunId);
  const [removed, setRemoved] = useState<string[]>([]);
  const [creatingBatch, setCreatingBatch] = useState(false);
  const [caseConfig, setCaseConfig] = useState<TrajectoryCaseConfig>({ references: [], evaluatorIds: [...caseAnalysisDefaults] });
  const [configurationOpen, setConfigurationOpen] = useState(true);
  const configurationId = useId();
  const chosen = choice.id;
  const setChosen = (id: string) => setChoice({ id });
  const [autoWatchOnly, setAutoWatchOnly] = useState(false);
  const [latestByCase, setLatestByCase] = useState(false);
  const [create, setCreate] = useState(Boolean(initialTaskId));
  const [repeat, setRepeat] = useState<{ taskId: string; number: number } | undefined>(
    initialTaskId ? { taskId: initialTaskId, number: 0 } : undefined,
  );
  const [alignment, setAlignment] = useState<AlignmentBatch>();
  const [alignmentError, setAlignmentError] = useState('');
  const [alignmentUpdates, setAlignmentUpdates] = useState(() => new Map<string, AlignmentUpdate>());
  const updateAlignment = useCallback((rowId: string, update: AlignmentUpdate) => {
    setAlignmentUpdates(previous => new Map(previous).set(rowId, update));
  }, []);
  function clearAlignmentError(rowId: string) {
    setAlignmentUpdates(previous => {
      const update = previous.get(rowId);
      if (!update || !('error' in update)) return previous;
      const remaining = new Map(previous);
      remaining.delete(rowId);
      return remaining;
    });
  }
  const [notice, setNotice] = useState('');

  const readIdentity = useCallback((signal: AbortSignal) => identityApi.identity(projectId, signal), [projectId]);
  const identity = useInsightRead(readIdentity, scoped);
  const scopeKey = scoped && identity?.data?.principalId
    ? JSON.stringify([projectId, identity.data.principalId, skill, version]) : '';
  const memoryKey = scopeKey && 'skill-eval:trace-eval-batch:v2:' + scopeKey;
  const configKey = scopeKey && 'skill-eval:case-config:v2:' + scopeKey;
  useEffect(() => {
    if (restored || !identity) return;
    try {
      if (memoryKey) setChoice({ id: localStorage.getItem(memoryKey) ?? '' });
    } catch {}
    setRestored(true);
  }, [identity, memoryKey, restored]);

  useEffect(() => {
    if (!configKey) return;
    try { setCaseConfig(readTrajectoryCaseConfig(localStorage.getItem(configKey))); } catch {}
  }, [configKey]);

  function changeCaseConfig(next: TrajectoryCaseConfig) {
    setCaseConfig(next);
    if (configKey) {
      try { localStorage.setItem(configKey, JSON.stringify(next)); } catch {}
    }
  }

  const readCustomEvaluators = useCallback((signal: AbortSignal) => customEvaluatorApi.list(projectId, signal), [projectId]);
  const custom = useInsightRead(readCustomEvaluators, scoped && (configurationOpen || creatingBatch));
  const evaluatorOptions = [
    { id: caseAnalysisDefaults[0], name: t('evaluation.trajectoryRunForm.agentTaskCompletion') },
    { id: caseAnalysisDefaults[1], name: t('evaluation.trajectoryRunForm.agentTrajectoryQuality') },
    ...(custom?.data?.evaluators.filter(item => item.status === 'ready' && item.evaluatorType === 'LLM') ?? []),
  ];
  const unavailableEvaluators = custom?.data ? caseConfig.evaluatorIds
    .filter(id => !evaluatorOptions.some(option => option.id === id))
    .map(id => ({ id, name: id, meta: t('evaluation.trajectoryCaseConfig.unavailableEvaluator') })) : [];
  const evaluatorLabels = caseConfig.evaluatorIds.map(id => ({ id, name: evaluatorOptions.find(item => item.id === id)?.name ?? id }));

  const list = useCallback(async (signal: AbortSignal) => {
    const page = await api.runs(projectId, backend, {
      skillName: skill, skillVersion: version, offset, includeRunId: chosen, autoWatchOnly, latestByCase,
    }, signal);
    if (!scoped) return page;
    return { ...page, runs: page.runs.filter(run => run.skillName === skill &&
      (version === undefined || run.skillVersion === version) && run.source !== 'grayscale-ab') };
  }, [projectId, backend, skill, version, scoped, offset, chosen, autoWatchOnly, latestByCase, refresh]);
  const runs = useInsightRead(list, restored, JSON.stringify([projectId, backend, skill, version,
    ...(scoped ? [] : [offset, chosen, autoWatchOnly, latestByCase])]));
  const availableRuns = runs?.data?.runs.filter(run => !removed.includes(run.runId));
  const selected = chosen ? availableRuns?.find(run => run.runId === chosen) : availableRuns?.[0];
  const selectedId = selected?.runId;
  const runsReady = !!runs?.data && !runs.retained;
  useEffect(() => {
    if (!scoped || !runsReady) return;
    if (!choice.fromLink && chosen !== (selectedId ?? '')) {
      setChoice({ id: selectedId ?? availableRuns?.[0]?.runId ?? '' });
      return;
    }
    if (!selectedId && choice.fromLink) return;
    const url = new URL(window.location.href);
    if (selectedId) url.searchParams.set('runId', selectedId);
    else url.searchParams.delete('runId');
    if (url.href !== window.location.href) window.history.replaceState(null, '', url);
    if (!memoryKey || choice.fromLink) return;
    try {
      if (selectedId) localStorage.setItem(memoryKey, selectedId);
      else localStorage.removeItem(memoryKey);
    } catch {}
  }, [scoped, runsReady, choice, chosen, selectedId, availableRuns, memoryKey]);
  const read = useCallback(async (signal: AbortSignal) => {
    const rows = await api.results(projectId, backend, { runId: selectedId, limit: 500,
      latestByCase: backend === 'independent' ? latestByCase : undefined }, signal);
    return rows.filter(row => !row.watchPlaceholder);
  }, [projectId, backend, selectedId, latestByCase, refresh, poll]);
  const results = useInsightRead(read, Boolean(selectedId), JSON.stringify([projectId, backend, selectedId, latestByCase]));
  const { rows, markRetry, displayRun } = useTrajectoryRetryFeedback(results?.data, selected);
  const bothScoresExpected = selected?.evaluatorIds.includes('preset-agent-task-completion') === true &&
    selected.evaluatorIds.includes('preset-agent-trace-quality');
  const alignmentRows = !results?.retained && alignment && results?.data?.filter(row =>
    alignment.results.some(previous => previous.id === row.id && previous.updatedAt !== row.updatedAt) ||
    (row.taskId && alignment.tasks.includes(row.taskId)));
  const alignmentReady = alignment && alignment.id === selectedId && alignmentRows && alignmentRows.length > 0
    && alignmentRows.every(row => !isActive(row))
    && alignment.tasks.every(id => alignmentRows.some(row => row.taskId === id))
    && alignment.results.every(previous => alignmentRows.some(row => row.id === previous.id && row.updatedAt !== previous.updatedAt));
  const [completedAlignment, setCompletedAlignment] = useState<{ batch: AlignmentBatch; rows: TrajectoryResult[] }>();
  useEffect(() => {
    if (alignmentReady && alignment && alignmentRows && completedAlignment?.batch !== alignment) {
      setCompletedAlignment({ batch: alignment, rows: alignmentRows.filter(row => row.status !== 'cancelled') });
    }
  }, [alignmentReady, alignment, alignmentRows, completedAlignment]);

  useEffect(() => {
    if (!results?.data || results.retained) return;
    const active = results.data.some(isActive);
    const awaitingAlignment = alignment?.id === selectedId && !alignmentReady && !completedAlignment;
    if (!active && !awaitingAlignment && !selected?.runningCount) return;
    const timer = window.setTimeout(() => {
      if (active || awaitingAlignment) setPoll(value => value + 1);
      else setRefresh(value => value + 1);
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [selected, selectedId, results, alignment, alignmentReady, completedAlignment]);

  useEffect(() => {
    if (!alignment || completedAlignment) return;
    const timer = window.setTimeout(() => {
      setAlignment(undefined);
      setAlignmentError(t('evaluation.trajectoryEvaluation.scoringDidNotFinishInTime') + ' · WEB_TRAJECTORY_ALIGNMENT_TIMEOUT');
    }, 120_000);
    return () => window.clearTimeout(timer);
  }, [alignment, completedAlignment]);

  function reload() { setRefresh(value => value + 1); }
  function afterRetry(runId: string, result: ResultRevision) {
    if (skill) {
      setAlignment(current => current?.id === runId && current !== completedAlignment?.batch
        ? { ...current, results: [...current.results.filter(item => item.id !== result.id), result] }
        : { id: runId, tasks: [], results: [result] });
      setCompletedAlignment(undefined);
      setAlignmentUpdates(new Map());
      setAlignmentError('');
    }
    reload();
  }
  function submit(draft: TrajectoryDraft, appendRunId?: string) {
    void mutation.run(JSON.stringify([backend, appendRunId, draft]), async (signal, key) => {
      const id = await api.start(projectId, backend, draft, key, appendRunId, signal);
      if (signal.aborted) return;
      setOffset(0);
      setAutoWatchOnly(false);
      setChosen(id);
      setCreate(false);
      setCreatingBatch(false);
      setRepeat(undefined);
      setNotice(draft.input.mode === 'empty' ? t('evaluation.trajectoryEvaluation.batchCreated') : t('evaluation.trajectoryEvaluation.trajectoryEvaluationSubmitted'));
      const tasks = [...new Set(taskIds(draft.input))];
      setCompletedAlignment(undefined);
      setAlignmentUpdates(new Map());
      setAlignmentError('');
      setAlignment(backend === 'experiment' && tasks.length && skill ? { id, tasks, results: [] } : undefined);
      reload();
    });
  }

  const runEditor = create && <TrajectoryRunForm key={repeat?.number ?? 0} projectId={projectId} backend={backend} skill={skill}
      version={version} activeRun={selected} repeatTaskId={repeat?.taskId}
      busy={mutation.busy || (scoped && (!restored || (!!chosen && !selected)))} submit={submit}
      configuredEvaluators={scoped ? caseConfig.evaluatorIds : undefined} referenceDatasets={scoped ? caseConfig.references : undefined} />;
  const back = skill ? '/skill-eval?' + new URLSearchParams({ skill, version: String(version ?? '') }) : '/experiments';
  return <div className="space-y-4">
    <Link className="text-sm text-primary hover:underline" href={back}>{t(skill ? 'evaluation.trajectoryEvaluation.backToSkillEvaluation' : 'evaluation.experimentNavigation.backToList')}</Link>
    <PageHeader title={t('evaluation.trajectoryEvaluation.trajectoryEvaluation')} actions={<>
      <Button type="button" size="sm" variant="outline" onClick={reload}>{t('evaluation.trajectoryEvaluation.refresh')}</Button>
      <Button type="button" size="sm" onClick={() => { setCreate(value => !value); setConfigurationOpen(true); setRepeat(undefined); }}>
        {create ? t('evaluation.trajectoryEvaluation.closeForm') : t('evaluation.trajectoryEvaluation.startEvaluation')}
      </Button>
    </>} />
    <div className="flex flex-wrap items-center gap-2" aria-label={t('evaluation.trajectoryEvaluation.batchType')}>
      {([['experiment', t('evaluation.trajectoryEvaluation.experimentBatch')], ['independent', t('evaluation.trajectoryEvaluation.independentTrajectoryBatch')]] as const).map(([key, label]) =>
        <Button key={key} size="sm" variant={backend === key ? 'default' : 'outline'} asChild>
          <Link aria-current={backend === key ? 'page' : undefined} href={trajectoryPath(key, skill, version, undefined, initialTaskId)}>{label}</Link>
        </Button>)}
      {skill && <p className="text-sm text-foreground-muted">{skill}{version !== undefined && ' · v' + version}</p>}
    </div>
    {backend === 'independent' && <div className="flex flex-wrap gap-3 text-sm">
      <label className="flex items-center gap-2"><input type="checkbox" checked={autoWatchOnly} onChange={event => {
        setAutoWatchOnly(event.target.checked); setChosen(''); setOffset(0);
      }} />{t('evaluation.trajectoryEvaluation.showOnlyAutomaticallyObservedBatches')}</label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={latestByCase}
        onChange={event => setLatestByCase(event.target.checked)} />{t('evaluation.trajectoryEvaluation.showOnlyTheLatestResultPer')}</label>
    </div>}
    {scoped ? <section className="rounded-[10px] border border-border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <h2>
          <button type="button" aria-expanded={configurationOpen} aria-controls={configurationId}
            className="flex items-center gap-2 text-sm font-semibold" onClick={() => setConfigurationOpen(value => !value)}>
            <ChevronRight aria-hidden className={'size-4 text-foreground-muted' + (configurationOpen ? ' rotate-90' : '')} />
            {t('evaluation.trajectoryCaseConfig.title')}
          </button>
        </h2>
        <TrajectoryBatchPicker projectId={projectId} tasks={availableRuns ?? []} selected={selected} loading={!runsReady}
      offset={offset} nextOffset={runs?.data?.nextOffset} select={setChosen} page={setOffset}
      create={() => { mutation.clearError(); setCreatingBatch(true); }}
      deleted={id => {
        setRemoved(values => [...values, id]);
        if (id === chosen) {
          setChosen('');
          setOffset(0);
        }
        setNotice(t('evaluation.trajectoryEvaluation.batchDeleted'));
        reload();
      }} />
      </div>
      <div id={configurationId} hidden={!configurationOpen} className="space-y-3 border-t border-border p-3">
        <TrajectoryCaseConfiguration projectId={projectId} value={caseConfig} change={changeCaseConfig} evaluatorOptions={[...evaluatorOptions, ...unavailableEvaluators]}
          disabled={!identity || mutation.busy}
          evaluatorFeedback={!custom?.data && <div className="px-2"><InsightReadState state={custom}
            loading={t('evaluation.trajectoryRunForm.loadingCustomEvaluators')} /></div>} />
        {runEditor}
      </div>
    </section> : runEditor}
    {scoped && creatingBatch && <TrajectoryBatchDialog evaluators={evaluatorLabels} busy={mutation.busy} error={mutation.error}
      close={() => setCreatingBatch(false)} create={(taskTitle, taskDescription) => submit({
        taskTitle, taskDescription: taskDescription || undefined, skillName: skill, skillVersion: version,
        input: { mode: 'empty' }, evaluators: caseConfig.evaluatorIds,
      })} />}
    {!creatingBatch && mutation.error && <p role="alert" className="text-sm text-error">{mutation.error}</p>}
    {notice && <p role="status" className="text-sm">{notice}</p>}

    <InsightReadState state={runs} loading={t('evaluation.trajectoryEvaluation.loadingTrajectoryEvaluationBatches')} />
    {runs?.data && <div className="space-y-4">
      {!scoped && runs.data.runs.length > 0 && <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-sm">{t('evaluation.trajectoryEvaluation.evaluationBatch')}
          <ChoiceSelect label={t('evaluation.trajectoryEvaluation.evaluationBatch')} className="w-full max-w-lg" value={selectedId ?? ''}
            onValueChange={setChosen}>
            {!selected && <option value="">{t('evaluation.trajectoryEvaluation.evaluationBatch')}</option>}
            {runs.data.runs.map(run => <option key={run.runId} value={run.runId}>{run.taskTitle} · {new Date(run.createdAt).toLocaleString(localeTag)}</option>)}
          </ChoiceSelect>
        </label>
        {selectedId && <Link className="text-sm text-primary hover:underline" href={trajectoryPath(backend, skill, version, selectedId, initialTaskId)}>
          {t('evaluation.trajectoryEvaluation.batchLink')}
        </Link>}
      </div>}
      {runsReady && !selected && <p role="status" className="text-sm text-foreground-muted">{chosen
        ? t('evaluation.trajectoryEvaluation.requestedBatchUnavailable', { id: chosen })
        : t('evaluation.trajectoryEvaluation.noMatchingBatches')}</p>}
      {!scoped && <div className="flex flex-wrap gap-2">
        {offset > 0 && <Button type="button" size="sm" variant="outline" onClick={() => { setOffset(0); setChosen(''); }}>{t('evaluation.trajectoryEvaluation.firstPage')}</Button>}
        {runs.data.hasMore && runs.data.nextOffset !== null && <Button type="button" size="sm" variant="outline"
          onClick={() => { setOffset(runs.data.nextOffset!); setChosen(''); }}>{t('evaluation.trajectoryEvaluation.loadMoreBatches')}</Button>}
      </div>}
      {selected && displayRun && <RunActions key={selected.runId} projectId={projectId} backend={backend} run={displayRun} running={selected.runningCount > 0} reload={reload}
        onDelete={scoped ? undefined : () => { setChosen(''); setNotice(t('evaluation.trajectoryEvaluation.batchDeleted')); reload(); }} />}
    </div>}
    {alignmentError && <p role="alert" className="text-sm text-error">{alignmentError}</p>}
    {alignment && alignment.id === selectedId && !completedAlignment && <p role="status" className="text-sm">{t('evaluation.trajectoryEvaluation.flowAlignmentBeginsOnceTheSelected')}</p>}
    {completedAlignment && completedAlignment.rows.length > 0 &&
      <AutomaticAlignment projectId={projectId} rows={completedAlignment.rows}
        visible={completedAlignment.batch.id === selectedId} onUpdate={updateAlignment} />}
    {selected && displayRun && <TrajectoryExecutionTable key={'execution:' + selected.runId} initiallyExpanded={backend !== 'experiment' || !skill}
      run={displayRun} rows={rows} bothScoresExpected={bothScoresExpected}
      feedback={!results?.data ? <InsightReadState state={results} loading={t('evaluation.trajectoryEvaluation.loadingScores')} />
        : results.data.length === 0 ? <p className="text-sm text-foreground-muted">{t('evaluation.trajectoryEvaluation.thisBatchHasNoEvaluationResults')}</p> : null}>
      {rows?.map(row => <ResultRow key={row.id} markRetry={markRetry} projectId={projectId} backend={backend} row={row}
        alignment={completedAlignment?.batch.id === selectedId ? alignmentUpdates.get(row.id) : undefined}
        clearAlignmentError={clearAlignmentError}
        bothScoresExpected={bothScoresExpected}
        reload={reload} onRetried={result => afterRetry(selected.runId, result)} onRetry={id => { setCreate(true); setRepeat(value => ({ taskId: id, number: (value?.number ?? 0) + 1 })); }} />)}
    </TrajectoryExecutionTable>}
    {selected && <TrajectoryAnalysisSummary key={'analysis:' + selected.runId} rows={rows} traceCount={selected.traceCount} />}
  </div>;
}
