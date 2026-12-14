import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ObservedExecution } from '../interfaces/observation-browser-service';
import { observationError } from '../validation/observation-errors';
import type { ExecutionAnnotation, ExecutionCorrectionOutcome } from '../interfaces/internal/execution-annotations';

export function applyExecutionAnnotation(row: ObservedExecution, annotation?: ExecutionAnnotation,
  outcome?: ExecutionCorrectionOutcome): ObservedExecution {
  if (!annotation) return row;
  const { query, label, userFeedback, finalResult, rejudgeJobId } = annotation;
  const amended: ObservedExecution = { ...row, input: query ?? row.input, label: label ?? row.label,
    userFeedback: userFeedback === undefined ? row.userFeedback : userFeedback };
  if (finalResult === undefined) return amended;
  const current = outcome?.traceId === row.traceId ? outcome : undefined;
  const status = current?.state === 'queued' || current?.state === 'running' ? 'evaluating' :
    current?.isAnswerCorrect === true ? 'passed' : current?.isAnswerCorrect === false ? 'failed' : 'unscored';
  return { ...amended, output: finalResult, rejudgeJobId, rejudgeState: current?.state, rejudgeError: current?.error,
    answerScore: current?.answerScore, isAnswerCorrect: current?.isAnswerCorrect, status };
}

export function createExecutionResultUpdater<T>(
  prepare: (context: WorkspaceContext, trace: { traceId: string; revision?: string },
    correction: { executionId: string; query: string; output: string }) => Promise<T>,
  save: (context: WorkspaceContext, executionId: string, output: string, admission: T) => Promise<ExecutionAnnotation>,
) {
  return async (context: WorkspaceContext, execution: ObservedExecution, output: string) => {
    if (!execution.traceId) throw observationError('OBSERVATION_REJUDGE_TRACE_REQUIRED', 'conflict', '修改结果时需要可读取的 Trace。');
    const admission = await prepare(context, { traceId: execution.traceId, revision: execution.traceRevision },
      { executionId: execution.executionId, query: execution.input ?? '', output });
    return save(context, execution.executionId, output, admission);
  };
}
