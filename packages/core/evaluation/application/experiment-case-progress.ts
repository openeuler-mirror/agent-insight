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
    ...(saved?.traceId && { traceId: saved.traceId }),
    ...(saved?.actualOutput !== undefined && { actualOutput: saved.actualOutput }),
    ...(partialResults.length && { partialResults }),
    evaluators: refs.map(ref => {
      const result = partialResults.find(row => sameExperimentEvaluator(row.evaluator, ref));
      return { ...ref, state: result ? evaluatorState(result) : 'pending' };
    }),
  };
  await save(progress);
  const update: CaseProgressUpdate = async ({ phase, traceId, actualOutput, evaluator, state, result }) => {
    progress = { ...progress, updatedAt: new Date().toISOString(), ...(phase && { phase }), ...(traceId && { traceId }),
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
