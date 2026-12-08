import { randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { EvaluationValue, Evaluator, EvaluatorRef, EvaluatorRegistry } from '../interfaces/evaluation-service';
import type { ObservationSpan } from '../../observation/interfaces/trace-service';
import type { CaseResult } from '../interfaces/experiment-service';
import type { BenchmarkPlan } from '../interfaces/benchmark-service';
import { evaluateExperimentCase, type ExperimentTrajectoryReader } from './experiments';
import type { NativeBenchmarkCase, NativeBenchmarkRecords } from './benchmark-native-records';
import { judgeCustomTrajectory, type PinnedTrajectoryEvaluator, type ResolveTrajectoryEvaluator } from './trajectory-custom-evaluators';
import { summarizeTrajectoryEvidence } from './trajectory-native';
import type { TrajectoryJudge } from './trajectory-judge';
import { runWithHarborLease } from './harbor-work-lease';

const traceWaitMs = 120_000;
const tracePollMs = 2_000;
const traceReadTimeoutMs = 10_000;
const evaluationTimeoutMs = 90_000;

export interface HarborAdditionalEvaluation {
  evaluators: EvaluatorRegistry;
  resolveEnterpriseTrace?(context: WorkspaceContext, reference: NonNullable<NativeBenchmarkCase['enterpriseTrace']>): Promise<string | undefined>;
  freezeTrace(context: WorkspaceContext, traceId: string, key: string):
    Promise<{ artifact: ArtifactRef; output?: EvaluationValue } | undefined>;
  readTrajectory?: ExperimentTrajectoryReader;
  custom?: { resolve: ResolveTrajectoryEvaluator; judge: TrajectoryJudge };
}

export function queueHarborAdditionalEvaluation(row: NativeBenchmarkCase, plan: BenchmarkPlan, now: number) {
  if (row.harborAnchorId && (plan.additionalEvaluators?.length || row.enterpriseTrace) && !row.additionalEvaluation) {
    row.additionalEvaluation = { state: 'pending', traceDeadline: now + traceWaitMs, results: [], traceOnly: !plan.additionalEvaluators?.length };
    row.availableAt = now;
  }
}

export function resumeHarborTraceEvaluation(row: NativeBenchmarkCase, now: number) {
  const work = row.additionalEvaluation;
  if (!work || work.state === 'cancelled' || work.traceOnly) return;
  const results = work.results.filter(result => result.status !== 'unscored' ||
    !['BENCHMARK_ADDITIONAL_TRACE_MISSING', 'BENCHMARK_ADDITIONAL_TRACE_NOT_READY'].includes(result.reason));
  if (work.state !== 'pending' && work.results.length === results.length) return;
  work.results = results;
  work.state = 'pending';
  work.ticket = undefined;
  work.traceDeadline = now + traceWaitMs;
  row.availableAt = now;
}

export function unsupportedHarborEvaluator(evaluators: EvaluatorRegistry, ref: EvaluatorRef, officialKey: string) {
  const evaluator = evaluators.get(ref);
  return ref.key === officialKey || ref.key.startsWith('benchmark:') || !evaluator || evaluator.required.includes('reference');
}

function sameEvaluator(left: EvaluatorRef, right: EvaluatorRef) {
  return left.key === right.key && left.version === right.version;
}

export function unavailableHarborResult(caseId: string, evaluator: EvaluatorRef, reason: string, traceId?: string): CaseResult {
  return { caseId, evaluator, status: 'unscored', reason, ...(traceId && { traceId }) };
}

function pinnedHarborEvaluator(definition: PinnedTrajectoryEvaluator, judge: TrajectoryJudge): Evaluator {
  const evaluator = { key: definition.id, version: definition.version };
  return {
    ...evaluator, required: ['trajectory'],
    async evaluate(context, input, reader) {
      if (!input.trajectory) return unavailableHarborResult(input.caseId, evaluator, 'BENCHMARK_ADDITIONAL_TRACE_MISSING');
      const { items } = await reader.read(context, input.trajectory);
      const spans = items as unknown as readonly ObservationSpan[];
      const evidence = summarizeTrajectoryEvidence({ spans, rootSpanId: spans.find(span => !span.parentSpanId)?.spanId ?? '' });
      const task = input.taskInput?.slice(0, 4_000);
      const result = await judgeCustomTrajectory({ ...context, workspaceId: 'workspaceId' in context && typeof context.workspaceId === 'string'
        ? context.workspaceId : context.projectId }, definition, { ...evidence, caseInput: task ?? evidence.caseInput, datasetInput: task }, judge);
      return result.score === null
        ? unavailableHarborResult(input.caseId, evaluator, result.reason ?? 'BENCHMARK_ADDITIONAL_EVALUATION_FAILED')
        : { caseId: input.caseId, evaluator, status: 'scored', score: result.score * 100, minimum: 0, maximum: 100,
          ...(result.reason && { evidence: { reason: result.reason } }) };
    },
  };
}

export function createHarborAdditionalWorker(records: NativeBenchmarkRecords, options: HarborAdditionalEvaluation | undefined,
  report?: (error: unknown) => void, leaseMs = 45_000) {
  return async (context: WorkspaceContext): Promise<boolean> => {
    const due = await records.dueAdditional?.(context.projectId);
    if (!due) return false;
    const locator = due;
    const record = await records.getExperiment(locator.context, locator.experimentId);
    const plan = record.experiment.plan;
    const ticket = randomUUID();
    const claim = await records.changeCase(locator, (row, at) => {
      const work = row.additionalEvaluation;
      if (work?.state !== 'pending' || row.availableAt > at || row.superseded) return;
      if (record.cancelled) {
        work.state = 'cancelled';
        return;
      }
      const remaining = work.traceOnly ? [] : (plan.additionalEvaluators ?? []).filter(ref => !work.results.some(result => sameEvaluator(ref, result.evaluator)));
      if (!remaining.length && (!row.enterpriseTrace || row.result.execution.traceId)) {
        work.state = 'completed';
        return;
      }
      work.ticket = ticket;
      row.availableAt = at + leaseMs;
      return { remaining, caseId: row.result.caseId, traceId: row.result.execution.traceId ?? undefined,
        enterpriseTrace: row.enterpriseTrace, traceQueued: row.result.traceStatus === 'queued',
        evidence: work.evidence, traceWaitMs: work.traceDeadline - at };
    });
    if (!claim) return true;
    const { caseId, remaining, enterpriseTrace } = claim;
    let { traceId } = claim;
    const evaluator = remaining[0];
    const traceDeadline = performance.now() + claim.traceWaitMs;
    function owned(row: NativeBenchmarkCase, at: number) {
      const work = row.additionalEvaluation;
      if (work?.state === 'pending' && work.ticket === ticket && !row.superseded && row.availableAt > at) return work;
    }
    async function save(results: readonly CaseResult[], evidence?: NonNullable<NativeBenchmarkCase['additionalEvaluation']>['evidence'],
      complete = results.length === remaining.length) {
      await records.changeCase(locator, (row, at) => {
        const work = owned(row, at);
        if (!work) return;
        if (evidence) work.evidence = evidence;
        if (traceId && !row.result.execution.traceId) row.result.execution.traceId = traceId;
        work.results.push(...results);
        if (complete) work.state = 'completed';
        work.ticket = undefined;
        row.availableAt = at + (results.length ? 0 : tracePollMs);
      });
    }
    function unscored(refs: readonly EvaluatorRef[], reason: string) {
      return refs.map(ref => unavailableHarborResult(caseId, ref, reason, traceId));
    }
    if (options && !traceId && claim.traceQueued && claim.traceWaitMs > 0) {
      await save([], undefined, false);
      return true;
    }
    if (!options || !traceId && !(enterpriseTrace && options.resolveEnterpriseTrace)) {
      await save(unscored(remaining, options ? 'BENCHMARK_ADDITIONAL_TRACE_MISSING' : 'BENCHMARK_ADDITIONAL_EVALUATOR_UNAVAILABLE'));
      return true;
    }

    await runWithHarborLease(leaseMs, context.signal, () => records.changeCase(locator, (row, at) => {
      if (!owned(row, at)) return false;
      row.availableAt = at + leaseMs;
      return true;
    }), async signal => {
      const withTimeout = (ms: number) => ({ ...locator.context, signal: AbortSignal.any([signal, AbortSignal.timeout(ms)]) });
      if (!traceId && enterpriseTrace && options.resolveEnterpriseTrace) {
        const remainingMs = Math.ceil(traceDeadline - performance.now());
        if (remainingMs > 0) {
          const readContext = withTimeout(Math.min(remainingMs, traceReadTimeoutMs));
          try { traceId = await options.resolveEnterpriseTrace(readContext, enterpriseTrace); }
          catch (error) { if (!readContext.signal.aborted) report?.(error); }
        }
        if (signal.aborted) return;
        if (!traceId) {
          const expired = performance.now() >= traceDeadline;
          await save(expired ? unscored(remaining, 'BENCHMARK_ADDITIONAL_TRACE_NOT_READY') : [], undefined, expired);
          return;
        }
      }
      if (!evaluator || !traceId) { await save([]); return; }
      let evidence = claim.evidence;
      if (!evidence) {
        const remainingMs = Math.ceil(traceDeadline - performance.now());
        if (remainingMs > 0) {
          const readContext = withTimeout(Math.min(remainingMs, traceReadTimeoutMs));
          try { evidence = await options.freezeTrace(readContext, traceId, 'harbor-additional:' + locator.id); }
          catch (error) { if (!readContext.signal.aborted) report?.(error); }
        }
        if (signal.aborted) return;
        if (!evidence || performance.now() >= traceDeadline) {
          await save(performance.now() < traceDeadline ? [] : unscored(remaining, 'BENCHMARK_ADDITIONAL_TRACE_NOT_READY'));
          return;
        }
        const retained = await records.changeCase(locator, (row, at) => {
          const work = owned(row, at);
          if (!work) return false;
          work.evidence = evidence;
          return true;
        });
        if (!retained) return;
      }
      const pinned = record.pinnedAdditionalEvaluators?.find(item => item.id === evaluator.key && item.version === evaluator.version);
      const scorer = pinned && options.custom ? pinnedHarborEvaluator(pinned, options.custom.judge) : options.evaluators.get(evaluator);
      const source = record.manifest.cases.find(item => item.id === caseId);
      let results: CaseResult[];
      try {
        results = scorer && source
          ? await evaluateExperimentCase(withTimeout(evaluationTimeoutMs), locator.id, {
            id: caseId, input: source.input, reference: '', output: evidence.output, artifact: evidence.artifact, traceId,
          }, [scorer], undefined, undefined, options.readTrajectory)
          : unscored([evaluator], 'BENCHMARK_ADDITIONAL_EVALUATOR_UNAVAILABLE');
      } catch (error) {
        if (signal.aborted) return;
        report?.(error);
        results = unscored([evaluator], 'BENCHMARK_ADDITIONAL_EVALUATION_FAILED');
      }
      if (!signal.aborted) await save(results, evidence);
    });
    return true;
  };
}
