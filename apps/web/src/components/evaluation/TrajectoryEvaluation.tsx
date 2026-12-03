'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { AnalysisMatchPanel } from '@/components/diagnosis/AgentDebugPanel';
import { PageHeader } from '@/components/shell/PageContainer';
import { Button } from '@/components/ui/button';
import { createAnalysisMatchApi } from '@/lib/api/analysis-match';
import { createEvaluationClient } from '@/lib/api/evaluation';
import { createExperimentManagementApi } from '@/lib/api/experiment-management';
import { createFaultHistoryClient } from '@/lib/api/fault-history';
import { errorMessage } from '@/lib/api/observation';
import {
  createTrajectoryEvaluationApi, type TrajectoryBackend, type TrajectoryDraft,
  type TrajectoryInput, type TrajectoryResult, type TrajectoryRun,
} from '@/lib/api/trajectory-evaluation';
import { InsightReadState, insightSelectClass, useInsightRead } from './InsightReadState';
import { TrajectoryRunForm } from './TrajectoryRunForm';
import { useEvaluationMutation } from './useEvaluationMutation';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createTrajectoryEvaluationApi();
const experiments = createEvaluationClient();
const experimentCases = createExperimentManagementApi();
const executions = createFaultHistoryClient();
const analysis = createAnalysisMatchApi();
const statuses = (t: Translate): Record<TrajectoryResult['status'], string> => ({
  pending: t('evaluation.trajectoryEvaluation.pendingEvaluation'), running: t('evaluation.trajectoryEvaluation.evaluating'), done: t('evaluation.trajectoryEvaluation.completed'), failed: t('evaluation.trajectoryEvaluation.failed'), cancelled: t('evaluation.trajectoryEvaluation.canceled'),
});

function trajectoryFailure(t: Translate, row: TrajectoryResult) {
  const details = row.diagnostic;
  const code = details?.errorCode ?? 'EVALUATION_TRAJECTORY_CASE_FAILED';
  const key = 'evaluation.trajectoryEvaluation.diagnostics.' + code;
  const label = t(key);
  const message = label !== key ? label : details?.userMessage ?? row.errorMessage ?? '';
  if (!message) return '';
  return details?.errorId && details.requestId ? t('web.errors.request.details', {
    message, code, errorId: details.errorId, requestId: details.requestId,
  }) : message + ' · ' + code;
}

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

function AutomaticAlignment({ projectId, rows }: { projectId: string; rows: TrajectoryResult[] }) {
  const { t } = useI18n();
  const [outcome, setOutcome] = useState<{ errors: string[]; completed: number }>();
  const targets = JSON.stringify(rows.map(({ taskId, executionId }) => [taskId, executionId]));
  useEffect(() => {
    const controller = new AbortController();
    const unique = new Set<string>();
    const errors: string[] = [];
    let completed = 0;
    async function align() {
      const identifiers: [string | null, string | null][] = JSON.parse(targets);
      for (const [taskId, executionId] of identifiers) {
        if (controller.signal.aborted) return;
        try {
          const id = executionId || (taskId && (await executions.detail(projectId, { taskId }, controller.signal))?.executionId);
          if (controller.signal.aborted) return;
          if (!id) throw new Error(t('evaluation.trajectoryEvaluation.couldNotFindTheCorrespondingArchived') + ' · WEB_TRAJECTORY_EXECUTION_NOT_FOUND');
          if (unique.has(id)) continue;
          unique.add(id);
          await analysis.run(projectId, id, 'compare', controller.signal);
          completed++;
        } catch (error) {
          if (!controller.signal.aborted) errors.push(errorMessage(error));
        }
      }
      if (!controller.signal.aborted) setOutcome({ completed, errors });
    }
    void align();
    return () => controller.abort();
  }, [projectId, targets]);

  return <div className="space-y-1 text-sm">
    <p role="status">{outcome ? t('evaluation.trajectoryEvaluation.completed2') + outcome.completed + t('evaluation.trajectoryEvaluation.flowAlignments') : t('evaluation.trajectoryEvaluation.aligningCompletedTrajectories')}</p>
    {outcome?.errors.map((error, index) => <p key={index} role="alert" className="text-error">{error}</p>)}
  </div>;
}

function TrajectoryResultDetails({ projectId, backend, row }: {
  projectId: string; backend: TrajectoryBackend; row: TrajectoryResult;
}) {
  const { t } = useI18n();
  const read = useCallback((signal: AbortSignal) => api.result(projectId, row.id, signal), [projectId, row.id]);
  const detail = useInsightRead(read, backend === 'independent');
  const data = detail?.data ?? row;
  const lookupNeeded = Boolean((data.executionId || data.taskId) && (!data.executionId || !data.traceId));
  const readExecution = useCallback((signal: AbortSignal) => {
    if (data.executionId) return executions.detail(projectId, { executionId: data.executionId }, signal);
    if (data.taskId) return executions.detail(projectId, { taskId: data.taskId }, signal);
    return Promise.resolve(undefined);
  }, [projectId, data.taskId, data.executionId]);
  const lookup = useInsightRead(readExecution, lookupNeeded);
  const executionId = data.executionId ?? lookup?.data?.executionId;
  const traceId = data.traceId ?? lookup?.data?.traceId;
  const diagnostic = data.diagnostic;

  return <div className="space-y-3 rounded-md border border-border p-3 text-sm">
    {backend === 'independent' && <InsightReadState state={detail} loading={t('evaluation.trajectoryEvaluation.loadingScoreDetails')} />}
    {data.traceAgentName && <p>Agent · {data.traceAgentName}</p>}
    {data.traceInput && <p className="whitespace-pre-wrap break-words">{t('evaluation.trajectoryEvaluation.input', { traceInput: data.traceInput })}</p>}
    {data.traceOutput && <p className="whitespace-pre-wrap break-words">{t('evaluation.trajectoryEvaluation.output', { traceOutput: data.traceOutput })}</p>}
    {data.reasonText && <p className="whitespace-pre-wrap break-words">{data.reasonText}</p>}
    {diagnostic && <div className="space-y-1">
      <p role="alert" className="text-error">{trajectoryFailure(t, data)}</p>
      {diagnostic.reason && <p>{diagnostic.reason}</p>}
      {diagnostic.nextAction && <p>{diagnostic.nextAction}</p>}
    </div>}
    {data.rootCauseStep != null && <p>{t('evaluation.trajectoryEvaluation.rootCauseStep', { rootCauseStep: data.rootCauseStep })}</p>}
    {data.dimensionScores && <ul className="grid gap-2 sm:grid-cols-2">
      {Object.entries(data.dimensionScores).map(([key, value]) => <li key={key}>{key} · {value}</li>)}
    </ul>}
    {([[t('evaluation.trajectoryEvaluation.deviationSteps'), data.deviationSteps], [t('evaluation.trajectoryEvaluation.customScores'), data.customEvaluations], [t('evaluation.trajectoryEvaluation.analysisRecord'), data.rawAnalysis]] as const).map(([name, value]) =>
      value && (!Array.isArray(value) || value.length > 0) &&
        <details key={name}><summary className="cursor-pointer">{name}</summary>
          <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify(value, null, 2)}</pre>
        </details>)}
    {lookupNeeded && <InsightReadState state={lookup} loading={t('evaluation.trajectoryEvaluation.findingTheLinkedExecution')} />}
    <div className="flex flex-wrap gap-3">
      {traceId && <Link className="text-primary hover:underline" href={'/trace/' + encodeURIComponent(traceId)}>{t('evaluation.trajectoryEvaluation.viewTrace')}</Link>}
      {backend === 'experiment' && row.caseId && <Link className="text-primary hover:underline"
        href={'/experiments/' + encodeURIComponent(row.evaluatorRunId) + '/cases/' + encodeURIComponent(row.caseId)}>{t('evaluation.trajectoryEvaluation.viewScoresAndEvidenceByEvaluator')}</Link>}
    </div>
    {executionId && !isActive(row) && <AnalysisMatchPanel key={executionId} projectId={projectId} executionId={executionId} />}
  </div>;
}

function RunActions({
  projectId, backend, run, reload, onDelete,
}: { projectId: string; backend: TrajectoryBackend; run: TrajectoryRun; reload: () => void; onDelete: () => void }) {
  const { t, localeTag } = useI18n();
  const mutation = useEvaluationMutation();
  const [notice, setNotice] = useState('');
  const experiment = backend === 'experiment';
  const running = run.runningCount > 0;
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
      {!running && <Button variant="outline" size="sm" disabled={mutation.busy} onClick={() => {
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
  projectId, backend, row, reload, onRetry,
}: { projectId: string; backend: TrajectoryBackend; row: TrajectoryResult; reload: () => void; onRetry: (id: string) => void }) {
  const { t, localeTag } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const mutation = useEvaluationMutation();
  const experiment = backend === 'experiment';
  const task = row.taskId || row.executionId || row.id;
  const label = row.traceInput || task;
  const failure = trajectoryFailure(t, row);
  return <li className="space-y-2 rounded-md border border-border px-3 py-2">
    <div className="flex flex-wrap items-center gap-2">
      <p className="mr-auto break-all text-sm font-medium">{label}</p>
      <span className="text-sm">{t('evaluation.trajectoryEvaluation.trajectoryResult', { status: statuses(t)[row.status] ?? row.status, value2: score(row.trajectoryScore, localeTag), value3: score(row.resultEvaluationScore, localeTag) })}
        {row.customEvaluationScore != null && t('evaluation.trajectoryEvaluation.custom') + score(row.customEvaluationScore, localeTag)}</span>
      <Button type="button" variant="outline" size="sm" onClick={() => setExpanded(value => !value)} aria-expanded={expanded}>
        {expanded ? t('evaluation.trajectoryEvaluation.collapse') : t('evaluation.trajectoryEvaluation.details')}
      </Button>
      {row.status === 'failed' && (experiment ? row.caseId : row.taskId) && <Button type="button" variant="outline" size="sm"
        disabled={mutation.busy} onClick={() => {
          if (!experiment && row.taskId) { onRetry(row.taskId); return; }
          if (row.caseId) void mutation.run('retry:' + row.caseId, async (signal, key) => {
            await experimentCases.retryCase(projectId, row.evaluatorRunId, row.caseId!, key, signal);
            if (!signal.aborted) reload();
          });
        }}>{experiment ? t('evaluation.trajectoryEvaluation.retryEvaluation') : t('evaluation.trajectoryEvaluation.reEvaluateInANewBatch')}</Button>}
      {!isActive(row) && (!experiment || row.caseId) && <Button type="button" variant="outline" size="sm"
        disabled={mutation.busy} onClick={() => {
          if (!window.confirm(t('evaluation.trajectoryEvaluation.removeTheEvaluationResultForExecution') + task + t('evaluation.trajectoryEvaluation.message198'))) return;
          void mutation.run('delete:' + row.id, async signal => {
            if (experiment && row.caseId) await experimentCases.deleteCase(projectId, row.evaluatorRunId, row.caseId, signal);
            else await api.deleteResult(projectId, row.evaluatorRunId, row.id, signal);
            if (!signal.aborted) reload();
          });
        }}>{t('evaluation.trajectoryEvaluation.removeResult')}</Button>}
    </div>
    {failure && <p role="alert" className="text-sm text-error">{failure}</p>}
    {mutation.error && <p role="alert" className="text-sm text-error">{mutation.error}</p>}
    {expanded && <TrajectoryResultDetails projectId={projectId} backend={backend} row={row} />}
  </li>;
}

type AlignmentBatch = { id: string; tasks: string[] };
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
  const [chosen, setChosen] = useState(initialRunId ?? '');
  const [autoWatchOnly, setAutoWatchOnly] = useState(false);
  const [latestByCase, setLatestByCase] = useState(false);
  const [create, setCreate] = useState(Boolean(initialTaskId));
  const [repeat, setRepeat] = useState<{ taskId: string; number: number } | undefined>(
    initialTaskId ? { taskId: initialTaskId, number: 0 } : undefined,
  );
  const [alignment, setAlignment] = useState<AlignmentBatch>();
  const [alignmentError, setAlignmentError] = useState('');
  const [notice, setNotice] = useState('');

  const list = useCallback((signal: AbortSignal) =>
    api.runs(projectId, backend, { skillName: skill, skillVersion: version, offset, includeRunId: chosen, autoWatchOnly, latestByCase }, signal),
  [projectId, backend, skill, version, offset, chosen, autoWatchOnly, latestByCase, refresh]);
  const runs = useInsightRead(list);
  const selected = chosen ? runs?.data?.runs.find(run => run.runId === chosen) : runs?.data?.runs[0];
  const selectedId = selected?.runId;
  const read = useCallback(async (signal: AbortSignal) => {
    const rows = await api.results(projectId, backend, { runId: selectedId, limit: 500,
      latestByCase: backend === 'independent' ? latestByCase : undefined }, signal);
    return rows.filter(row => !row.watchPlaceholder);
  }, [projectId, backend, selectedId, latestByCase, refresh, poll]);
  const results = useInsightRead(read, Boolean(selectedId));
  const alignmentRows = results?.data?.filter(row => row.taskId && alignment?.tasks.includes(row.taskId));
  const alignmentReady = alignment?.id === selectedId && Boolean(alignmentRows?.length)
    && alignmentRows?.every(row => !isActive(row))
    && alignment?.tasks.every(id => alignmentRows.some(row => row.taskId === id));
  const [completedAlignment, setCompletedAlignment] = useState<{ id: string; rows: TrajectoryResult[] }>();
  useEffect(() => {
    if (alignmentReady && alignment && alignmentRows && completedAlignment?.id !== alignment.id) {
      setCompletedAlignment({ id: alignment.id, rows: alignmentRows.filter(row => row.status !== 'cancelled') });
    }
  }, [alignmentReady, alignment, alignmentRows, completedAlignment]);

  useEffect(() => {
    if (!results?.data) return;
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
  function submit(draft: TrajectoryDraft, appendRunId?: string) {
    void mutation.run(JSON.stringify([backend, appendRunId, draft]), async (signal, key) => {
      const id = await api.start(projectId, backend, draft, key, appendRunId, signal);
      if (signal.aborted) return;
      setOffset(0);
      setAutoWatchOnly(false);
      setChosen(id);
      setCreate(false);
      setRepeat(undefined);
      setNotice(draft.input.mode === 'empty' ? t('evaluation.trajectoryEvaluation.batchCreated') : t('evaluation.trajectoryEvaluation.trajectoryEvaluationSubmitted'));
      const tasks = [...new Set(taskIds(draft.input))];
      setCompletedAlignment(undefined);
      setAlignmentError('');
      setAlignment(backend === 'experiment' && tasks.length && skill ? { id, tasks } : undefined);
      reload();
    });
  }

  const back = skill ? '/skill-eval?' + new URLSearchParams({ skill, version: String(version ?? '') }) : '/skill-eval';
  return <div className="space-y-4">
    <Link className="text-sm text-primary hover:underline" href={back}>{t('evaluation.trajectoryEvaluation.backToSkillEvaluation')}</Link>
    <PageHeader title={t('evaluation.trajectoryEvaluation.trajectoryEvaluation')} actions={<>
      <Button type="button" size="sm" variant="outline" onClick={reload}>{t('evaluation.trajectoryEvaluation.refresh')}</Button>
      <Button type="button" size="sm" onClick={() => { setCreate(value => !value); setRepeat(undefined); }}>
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
    {create && <TrajectoryRunForm key={repeat?.number ?? 0} projectId={projectId} backend={backend} skill={skill}
      version={version} activeRun={selected} repeatTaskId={repeat?.taskId} busy={mutation.busy} submit={submit} />}
    {mutation.error && <p role="alert" className="text-sm text-error">{mutation.error}</p>}
    {notice && <p role="status" className="text-sm">{notice}</p>}

    <InsightReadState state={runs} loading={t('evaluation.trajectoryEvaluation.loadingTrajectoryEvaluationBatches')} />
    {runs?.data && <div className="space-y-4">
      {runs.data.runs.length > 0 && <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-sm">{t('evaluation.trajectoryEvaluation.evaluationBatch')}
          <select className={insightSelectClass} value={selectedId ?? ''} onChange={event => setChosen(event.target.value)}>
            {!selected && <option value="">{t('evaluation.trajectoryEvaluation.evaluationBatch')}</option>}
            {runs.data.runs.map(run => <option key={run.runId} value={run.runId}>{run.taskTitle} · {new Date(run.createdAt).toLocaleString(localeTag)}</option>)}
          </select>
        </label>
        {selectedId && <Link className="text-sm text-primary hover:underline" href={trajectoryPath(backend, skill, version, selectedId, initialTaskId)}>
          {t('evaluation.trajectoryEvaluation.batchLink')}
        </Link>}
      </div>}
      {!selected && <p role="status" className="text-sm text-foreground-muted">{chosen
        ? t('evaluation.trajectoryEvaluation.requestedBatchUnavailable', { id: chosen })
        : t('evaluation.trajectoryEvaluation.noMatchingBatches')}</p>}
      <div className="flex flex-wrap gap-2">
        {offset > 0 && <Button type="button" size="sm" variant="outline" onClick={() => { setOffset(0); setChosen(''); }}>{t('evaluation.trajectoryEvaluation.firstPage')}</Button>}
        {runs.data.hasMore && runs.data.nextOffset !== null && <Button type="button" size="sm" variant="outline"
          onClick={() => { setOffset(runs.data.nextOffset!); setChosen(''); }}>{t('evaluation.trajectoryEvaluation.loadMoreBatches')}</Button>}
      </div>
      {selected && <RunActions key={selected.runId} projectId={projectId} backend={backend} run={selected} reload={reload}
        onDelete={() => { setChosen(''); setNotice(t('evaluation.trajectoryEvaluation.batchDeleted')); reload(); }} />}
    </div>}
    {alignmentError && <p role="alert" className="text-sm text-error">{alignmentError}</p>}
    {alignment && alignment.id === selectedId && !completedAlignment && <p role="status" className="text-sm">{t('evaluation.trajectoryEvaluation.flowAlignmentBeginsOnceTheSelected')}</p>}
    {completedAlignment && completedAlignment.id === selectedId && completedAlignment.rows.length > 0 &&
      <AutomaticAlignment projectId={projectId} rows={completedAlignment.rows} />}
    {selectedId && <section className="space-y-3">
      <h2 className="font-semibold">{t('evaluation.trajectoryEvaluation.evaluationResults')}</h2>
      <InsightReadState state={results} loading={t('evaluation.trajectoryEvaluation.loadingScores')} />
      {results?.data?.length === 0 && <p className="text-sm text-foreground-muted">{t('evaluation.trajectoryEvaluation.thisBatchHasNoEvaluationResults')}</p>}
      <ul className="space-y-2">{results?.data?.map(row => <ResultRow key={row.id} projectId={projectId} backend={backend}
        row={row} reload={reload} onRetry={id => { setCreate(true); setRepeat(value => ({ taskId: id, number: (value?.number ?? 0) + 1 })); }} />)}</ul>
    </section>}
  </div>;
}
