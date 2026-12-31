import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { CaseResult, OrdinaryCaseExecution } from '../interfaces/experiment-service';
import type { EvaluatorRef } from '../interfaces/evaluation-service';
import type { CaseProgressUpdate } from '../interfaces/internal/experiments';

export function sameExperimentEvaluator(left: EvaluatorRef, right: EvaluatorRef): boolean {
  return left.key === right.key && left.version === right.version;
}

export function isEvaluatorExecutionFailure(result: CaseResult):
  result is Extract<CaseResult, { status: 'unscored' }> & { readonly failureCode: string } {
  return result.status === 'unscored' && Boolean(result.failureCode);
}

export const resultKey = (r: Pick<CaseResult, 'caseId' | 'evaluator'>) => JSON.stringify([r.caseId, r.evaluator.key, r.evaluator.version]);

export function countCompletedCases(evaluators: readonly EvaluatorRef[], results: Iterable<CaseResult>,
  retries?: { published: ReadonlyMap<string, boolean>; failed: ReadonlyMap<string, unknown> }, caseIds?: readonly string[]) {
  const successful = new Set<string>();
  const cases = new Set(caseIds);
  for (const result of results) {
    if (!caseIds) cases.add(result.caseId);
    if (isEvaluatorExecutionFailure(result)) continue;
    const key = resultKey(result);
    if (!retries?.failed.has(key) && retries?.published.get(key) !== false) successful.add(key);
  }
  let completed = 0;
  for (const caseId of cases) {
    if (evaluators.every(evaluator => successful.has(resultKey({ caseId, evaluator })))) completed++;
  }
  return completed;
}

function evaluatorState(result: CaseResult) {
  return isEvaluatorExecutionFailure(result) ? 'failed' : result.status;
}

export async function trackOrdinaryCase(refs: readonly EvaluatorRef[], agentRuns: boolean,
  save: (progress: OrdinaryCaseExecution) => Promise<void>,
  work: (update: CaseProgressUpdate) => Promise<CaseResult[]>, saved?: OrdinaryCaseExecution) {
  const updatedAt = new Date().toISOString();
  const partialResults = saved?.partialResults ?? [];
  let progress: OrdinaryCaseExecution = {
    startedAt: saved?.startedAt ?? updatedAt, updatedAt,
    phase: agentRuns && saved?.actualOutput === undefined ? 'agent' : 'evaluation',
    ...(saved?.sourceTrial && { sourceTrial: saved.sourceTrial }), ...(saved?.traceUnavailable && { traceUnavailable: true }),
    ...(saved?.traceId && { traceId: saved.traceId }),
    ...(saved?.actualOutput !== undefined && { actualOutput: saved.actualOutput }),
    ...(partialResults.length && { partialResults }),
    evaluators: refs.map(ref => {
      const result = partialResults.find(row => sameExperimentEvaluator(row.evaluator, ref));
      return { ...ref, state: result ? evaluatorState(result) : 'pending' };
    }),
  };
  await save(progress);
  const update: CaseProgressUpdate = async ({ phase, traceId, actualOutput, sourceTrial, traceUnavailable, evaluator, state, result }) => {
    progress = { ...progress, updatedAt: new Date().toISOString(), ...(phase && { phase }), ...(traceId && { traceId }),
      ...(sourceTrial && { sourceTrial }), ...(traceUnavailable !== undefined && { traceUnavailable }),
      ...(actualOutput !== undefined && { actualOutput }),
      ...(result && { partialResults: [...(progress.partialResults ?? []), result] }),
      ...(evaluator && state && { evaluators: progress.evaluators.map(ref =>
        sameExperimentEvaluator(ref, evaluator) ? { ...ref, state } : ref) }) };
    await save(progress);
  };
  try {
    const results = await work(update);
    // Watch scoring may produce all evaluator results together.
    progress = { ...progress, evaluators: progress.evaluators.map(ref => {
      const result = results.find(row => sameExperimentEvaluator(row.evaluator, ref));
      return result ? { ...ref, state: evaluatorState(result) } : ref;
    }) };
    await update({ phase: 'result' });
    return results;
  } catch (error) {
    await save({ ...progress, failed: true, updatedAt: new Date().toISOString(),
      ...(error instanceof ApplicationError && { failure: { code: error.definition.code, message: error.definition.safeMessage } }) });
    throw error;
  }
}

export async function runCasePool<T>(pending: readonly T[], width: number, signal: AbortSignal | undefined,
  processCase: (item: T, onAnswered: () => void) => Promise<void>) {
  let firstFailure: PromiseRejectedResult | undefined;
  const tasks: Promise<void>[] = [];
  const queue = pending.values();

  // Each producer owns one answer slot. Upload, Trace and grading stay under the
  // same renewable job lease, but no longer hold that slot or impose a batch barrier.
  async function produce() {
    while (!signal?.aborted) {
      const next = queue.next();
      if (next.done) return;
      await new Promise<void>(release => {
        tasks.push(processCase(next.value, release).catch(reason => {
          firstFailure ??= { status: 'rejected', reason };
        }).finally(release));
      });
    }
  }
  await Promise.all(Array.from({ length: Math.min(width, pending.length) }, produce));
  await Promise.all(tasks);
  signal?.throwIfAborted();
  if (firstFailure) throw firstFailure.reason;
}
