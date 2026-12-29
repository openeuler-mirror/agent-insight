import { randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { Evaluator, EvaluatorRef, EvaluatorRegistry } from '../interfaces/evaluation-service';
import type { CaseResult } from '../interfaces/experiment-service';
import type { BenchmarkPlan } from '../interfaces/benchmark-service';
import { evaluateExperimentCase } from './experiments';
import type { NativeBenchmarkCase, NativeBenchmarkRecords } from '../interfaces/internal/benchmark-native-records';
import { bindCustomGrader, isolateDirectFailure } from './sandbox-scoring';
import { pinnedCustomEvaluator } from './experiment-custom-evaluators';
import type { HarborAdditionalEvaluation } from '../interfaces/internal/benchmark-native';
import { runWithHarborLease } from './harbor-work-lease';

const traceWaitMs = 120_000;
const tracePollMs = 2_000;
const traceReadTimeoutMs = 10_000;
const evaluationBudgetPerItemMs = 90_000;

export function queueHarborAdditionalEvaluation(row: NativeBenchmarkCase, plan: BenchmarkPlan, now: number) {
  if ((row.harborAnchorId || plan.adapterKey !== 'harbor') && (plan.additionalEvaluators?.length || row.enterpriseTrace) && !row.additionalEvaluation) {
    row.additionalEvaluation = { state: 'pending', startedAt: now, traceDeadline: now + traceWaitMs, results: [], traceOnly: !plan.additionalEvaluators?.length };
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
  restartHarborAdditionalEvaluation(row, work, now);
}

export function restartHarborAdditionalEvaluation(row: NativeBenchmarkCase, work: NonNullable<NativeBenchmarkCase['additionalEvaluation']>, now: number) {
  if (work.state !== 'pending') work.startedAt = now;
  work.finishedAt = undefined;
  work.state = 'pending';
  work.ticket = undefined;
  work.traceDeadline = now + traceWaitMs;
  row.availableAt = now;
}

export function unsupportedHarborEvaluator(evaluators: EvaluatorRegistry, ref: EvaluatorRef, officialKey: string) {
  const evaluator = evaluators.get(ref);
  return ref.key === officialKey || ref.key === 'skill-trigger-analyzer' || ref.key.startsWith('benchmark:') || !evaluator || evaluator.required.includes('reference');
}

function sameEvaluator(left: EvaluatorRef, right: EvaluatorRef) {
  return left.key === right.key && left.version === right.version;
}

export function unavailableHarborResult(caseId: string, evaluator: EvaluatorRef, reason: string, traceId?: string): CaseResult {
  return { caseId, evaluator, status: 'unscored', reason, ...(traceId && { traceId }) };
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
        work.finishedAt = at;
        return;
      }
      const remaining = work.traceOnly ? [] : (plan.additionalEvaluators ?? []).filter(ref => !work.results.some(result => sameEvaluator(ref, result.evaluator)));
      if (!remaining.length && (!row.enterpriseTrace || row.result.execution.traceId)) {
        work.state = 'completed';
        work.finishedAt = at;
        return;
      }
      work.ticket = ticket;
      row.availableAt = at + leaseMs;
      return { remaining, caseId: row.result.caseId, datasetCaseId: row.datasetCaseId ?? row.result.caseId,
        traceId: row.result.execution.traceId ?? undefined,
        enterpriseTrace: row.enterpriseTrace, traceQueued: row.result.traceStatus === 'queued',
        evidence: work.evidence, traceWaitMs: work.traceDeadline - at };
    });
    if (!claim) return true;
    const { caseId, remaining, enterpriseTrace } = claim;
    let { traceId } = claim;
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
        if (complete) {
          work.state = 'completed';
          work.finishedAt = at;
        }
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
      if (!remaining.length || !traceId) { await save([]); return; }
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
      // Skill pairs share the prompt, but each run owns its scores, output and Trace.
      const source = record.manifest.cases.find(item => item.id === claim.datasetCaseId);
      if (!source) {
        await save(unscored(remaining, 'BENCHMARK_ADDITIONAL_EVALUATOR_UNAVAILABLE'));
        return;
      }
      const scorers: Evaluator[] = [];
      for (const ref of remaining) {
        const pinned = record.pinnedAdditionalEvaluators?.find(item => item.id === ref.key && item.version === ref.version);
        let scorer: Evaluator | undefined;
        try {
          if (pinned) {
            if (!options.custom) continue;
            scorer = bindCustomGrader(options.evaluators, pinnedCustomEvaluator(pinned, options.custom, true), pinned, true);
          } else {
            scorer = options.evaluators.get(ref);
          }
        } catch (error) {
          report?.(error);
          continue;
        }
        if (!scorer) continue;
        scorers.push(isolateDirectFailure(scorer, error => {
          report?.(error);
          return unavailableHarborResult(caseId, ref, 'BENCHMARK_ADDITIONAL_EVALUATION_FAILED', traceId);
        }));
      }
      let graded: CaseResult[] = [];
      try {
        if (scorers.length) {
          graded = await evaluateExperimentCase(withTimeout(evaluationBudgetPerItemMs * scorers.length), locator.id, {
            id: caseId, input: source.input, datasetInput: source.input, reference: '', output: evidence.output, artifact: evidence.artifact, traceId,
          }, scorers, undefined, undefined, options.readTrajectory);
        }
      } catch (error) {
        if (signal.aborted) return;
        report?.(error);
      }
      const results = remaining.map(ref => graded.find(row => sameEvaluator(row.evaluator, ref)) ??
        unavailableHarborResult(caseId, ref, scorers.some(scorer => sameEvaluator(scorer, ref))
          ? 'BENCHMARK_ADDITIONAL_EVALUATION_FAILED' : 'BENCHMARK_ADDITIONAL_EVALUATOR_UNAVAILABLE', traceId));
      if (!signal.aborted) await save(results, evidence);
    });
    return true;
  };
}
