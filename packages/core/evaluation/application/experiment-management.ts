import { createHash } from 'node:crypto';
import type { ObservationService, TraceEvidence } from '../../observation/interfaces/trace-service';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { DatasetService } from '../interfaces/dataset-service';
import type { ExperimentManagementReader } from '../interfaces/experiment-management-service';
import type { ExperimentWatchService } from '../interfaces/experiment-watch-service';
import type { CaseResult, ExperimentService, FrozenExperimentPlan } from '../interfaces/experiment-service';
import { experimentError } from '../validation/experiment-input';
import { selectExperimentCasePage } from './experiment-case-page';
import { traceJobOutput } from './evaluation-jobs';
import { isEvaluatorExecutionFailure, sameExperimentEvaluator } from './experiment-case-progress';
import { savedExecutionOutput } from './experiment-case-context';

export function managedExperimentResultId(id: string, row: Pick<CaseResult, 'caseId' | 'evaluator'>) {
  return createHash('sha256').update(JSON.stringify([id, row.caseId, row.evaluator.key, row.evaluator.version])).digest('hex');
}

export function pinnedTeamSnapshot(rows: readonly CaseResult[]) {
  const snapshots = rows.flatMap(row => row.teamSnapshot && row.teamSnapshot.traceId === row.traceId ? [row.teamSnapshot] : []);
  const first = snapshots[0];
  if (first && snapshots.some(s => s.traceId !== first.traceId || s.revision !== first.revision ||
      s.artifact.id !== first.artifact.id || s.artifact.digest !== first.artifact.digest || s.artifact.revision !== first.artifact.revision)) {
    throw experimentError('EXPERIMENT_EVIDENCE_MISMATCH', 'conflict', '成员评分来自不同快照，请重新选择同一次执行。');
  }
  return first;
}

export function createExperimentManagementReader({
  experiments, datasets, readTrace, readPlan, watch, readSnapshot,
}: {
  experiments: Pick<ExperimentService, 'report'>;
  datasets: Pick<DatasetService, 'get'>;
  readTrace?: ObservationService['getTraceDetail'];
  readSnapshot?(context: Parameters<ExperimentService['report']>[0], source: TraceEvidence):
    Promise<TraceEvidence & { readonly interactionCount: number }>;
  watch?: Pick<ExperimentWatchService, 'isEnabled'>;
  readPlan?(context: Parameters<ExperimentService['report']>[0], id: string): Promise<FrozenExperimentPlan>;
}): ExperimentManagementReader {
  return {
    async readPinnedCaseTrace(context, id, caseId) {
      if (!readPlan || !readSnapshot) return;
      const plan = await readPlan(context, id);
      if (plan.mode !== 'score_only') {
        if (plan.mode !== 'device_execute_then_score' || !plan.collaboration) return;
        const { results } = await experiments.report(context, id);
        const pinned = pinnedTeamSnapshot(results.filter(r => r.caseId === caseId));
        return pinned && readSnapshot(context, pinned);
      }
      const selection = plan.evidence.find(item => item.caseId === caseId);
      const frozen = plan.cases.find(item => item.id === caseId);
      if (!selection || !frozen?.artifact || frozen.traceId !== selection.traceId) return;
      return readSnapshot(context, { traceId: selection.traceId, revision: selection.revision, artifact: frozen.artifact });
    },
    async readCases(context, id, caseId, page) {
      const { experiment, job, results } = await experiments.report(context, id);
      const { plan } = experiment;
      const pinned = await readPlan?.(context, id);
      const frozenCases = pinned && new Map(pinned.cases.map(item => [item.id, item]));
      const asset = plan.mode === 'score_only' && plan.comparison ? undefined : plan.dataset;
      const version = asset && await datasets.get(context, asset.id, asset.revision);
      if (asset && version?.digest !== asset.digest) {
        throw experimentError('EXPERIMENT_DATASET_CHANGED', 'conflict', '评测集摘要与指定版本不一致。');
      }
      const selection = plan.mode === 'score_only' ? new Map(plan.evidence.map(row => [row.caseId, row])) : undefined;
      const sourceCases = version?.cases ?? pinned?.cases.map(item => ({
        id: item.id, input: item.input, expectedOutput: item.reference,
      })) ?? [];
      const inScope = sourceCases.filter(row => (!frozenCases || frozenCases.has(row.id)) &&
        (!selection || selection.has(row.id)) && (!caseId || row.id === caseId));
      if (caseId && !inScope.length) throw experimentError('EXPERIMENT_CASE_NOT_FOUND', 'not-found', '未找到该实验的用例。');
      const { rows, pagination } = selectExperimentCasePage(inScope, caseId ? undefined : page);
      const provisionalResults: CaseResult[] = [];
      const cases = await Promise.all(rows.map(async row => {
        const statuses = results.filter(result => result.caseId === row.id);
        const retry = job?.caseRetries && Object.hasOwn(job.caseRetries, row.id) ? job.caseRetries[row.id] : undefined;
        const initial = job?.caseProgress && Object.hasOwn(job.caseProgress, row.id) ? job.caseProgress[row.id] : undefined;
        const checkpoint = retry ? retry.progress : initial;
        const { actualOutput: runningOutput, partialResults, ...progressFields } = checkpoint ?? {};
        const progress = checkpoint ? progressFields as Omit<typeof checkpoint, 'actualOutput' | 'partialResults'> : undefined;
        if (caseId && retry?.state !== 'completed') {
          provisionalResults.push(...(partialResults ?? []).filter(result =>
            !statuses.some(row => sameExperimentEvaluator(row.evaluator, result.evaluator))));
        }
        const notStarted = !retry && !progress && !statuses.length && job?.caseProgress !== undefined;
        const failedEvaluator = statuses.find(isEvaluatorExecutionFailure);
        const state = retry && retry.state !== 'completed' ? retry.state : failedEvaluator || progress?.failed ? 'failed' :
          statuses.length ? 'completed' : notStarted && job?.state === 'running' ? 'queued' : job?.state ?? 'queued';
        const selected = selection?.get(row.id);
        const traceId = progress?.traceId ?? selected?.traceId ?? statuses.find(result => result.traceId)?.traceId;
        const frozen = frozenCases?.get(row.id);
        let actualOutput = caseId ? runningOutput : undefined;
        if (actualOutput === undefined && frozen?.output != null) {
          actualOutput = typeof frozen.output === 'string' ? frozen.output : JSON.stringify(frozen.output);
        }
        const pinnedTeam = pinnedTeamSnapshot(statuses);
        let traceRevision = selected?.revision ?? (pinnedTeam?.traceId === traceId ? pinnedTeam?.revision : undefined);
        if (actualOutput === undefined && caseId && plan.mode !== 'score_only') {
          actualOutput = savedExecutionOutput(statuses);
        }
        if (caseId && traceId && readTrace && (state === 'completed' || failedEvaluator) && (actualOutput === undefined || traceRevision === undefined)) {
          const trace = await readTrace(context, traceId, selected?.executionSpanId).catch(error => {
            if (!(error instanceof ApplicationError && error.definition.category === 'not-found')) throw error;
            return undefined;
          });
          if (trace && (!traceRevision || traceRevision === trace.revision)) {
            traceRevision = trace.revision;
            if (actualOutput === undefined) {
              const span = selected ? trace.spans.find(item => item.spanId === selected.spanId) : undefined;
              const output = selected ? span?.attributes.output ?? span?.attributes['output.value'] ?? span?.attributes.content
                : traceJobOutput(trace.spans, trace.rootSpanId);
              actualOutput = output == null ? undefined : typeof output === 'string' ? output : JSON.stringify(output);
            }
          }
        }
        return { id: row.id, input: row.input, expectedOutput: frozen?.reference ?? row.expectedOutput, actualOutput, traceId, traceRevision, state, ...(progress && { progress }), ...(notStarted && { notStarted }),
          ...(progress?.failure && { failure: progress.failure }),
          ...(!progress?.failure && failedEvaluator && {
            failure: { code: failedEvaluator.failureCode, message: failedEvaluator.reason },
          }),
          ...(selected?.executionSpanId && { executionSpanId: selected.executionSpanId }),
          ...(selected?.comparisonSide && { comparisonSide: selected.comparisonSide, comparisonCaseId: selected.comparisonCaseId }),
          ...(retry && { retry: { id: retry.id, state: retry.state, evaluators: retry.evaluators, ...(retry.error && { error: retry.error }) } }) };
      }));
      const ids = new Set(cases.map(row => row.id));
      const target = [...results.filter(row => ids.has(row.caseId)), ...provisionalResults.map(result => ({
        ...result, provisional: true as const,
      }))].map(({ teamSnapshot: _snapshot, ...row }) => ({ ...row, id: managedExperimentResultId(id, row) }));
      const managed = target.map(row => ({ ...row, humanScore: null, humanReason: null, humanBy: null, humanAt: null }));
      const watchMode = plan.mode === 'score_only' && plan.watch !== undefined && await watch?.isEnabled(context, id) === true;
      return { id, name: experiment.name, watchMode, cases, results: managed, ...pagination };
    },
  };
}
