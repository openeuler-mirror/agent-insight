import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { CaseResult, OrdinaryCaseExecution } from '../interfaces/experiment-service';
import type { EvaluatorRef } from '../interfaces/evaluation-service';

export type CaseProgressUpdate = (change: {
  phase?: OrdinaryCaseExecution['phase'];
  traceId?: string;
  actualOutput?: string;
  result?: CaseResult;
  evaluator?: EvaluatorRef;
  state?: 'running' | 'scored' | 'unscored' | 'failed';
}) => Promise<void>;

export function sameExperimentEvaluator(left: EvaluatorRef, right: EvaluatorRef): boolean {
  return left.key === right.key && left.version === right.version;
}

function evaluatorState(result: CaseResult) {
  return result.status === 'unscored' && result.failureCode ? 'failed' : result.status;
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
