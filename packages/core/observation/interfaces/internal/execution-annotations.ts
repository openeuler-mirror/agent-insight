import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ApiError } from '../../../foundation/common/errors/safe-error';
import type { WriteSession } from '../../../foundation/storage/interfaces/transactional/session';
import type { ExecutionPatch, ExecutionRejudgeState } from '../observation-browser-service';
import type { ObservationValue } from '../trace-service';

export type ExecutionAnnotation = { query?: string; label?: string; userFeedback?: ObservationValue; finalResult?: string; rejudgeJobId?: string };
export type ExecutionAnnotationPatch =
  | Exclude<ExecutionPatch, { readonly finalResult: string }>
  | { readonly finalResult: string; readonly rejudgeJobId: string };

export interface ExecutionAnnotationStore {
  list(context: WorkspaceContext, executionIds: readonly string[]): Promise<ReadonlyMap<string, ExecutionAnnotation>>;
  patch(context: WorkspaceContext, executionId: string, patch: ExecutionAnnotationPatch): Promise<ExecutionAnnotation>;
}

export interface ExecutionAnnotationRecords extends ExecutionAnnotationStore {
  patchIn(storage: WriteSession, context: WorkspaceContext, executionId: string, patch: ExecutionAnnotationPatch): Promise<ExecutionAnnotation>;
}

export interface ExecutionCorrectionOutcome {
  readonly traceId: string;
  readonly state: ExecutionRejudgeState;
  readonly answerScore?: number;
  readonly isAnswerCorrect?: boolean;
  readonly error?: ApiError;
}
