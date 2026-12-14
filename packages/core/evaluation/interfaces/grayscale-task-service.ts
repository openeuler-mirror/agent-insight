import type { ApiError } from '../../foundation/common/errors/safe-error';
import type { CallContext } from '../../foundation/common/context/call-context';
import type { EvaluationAsset, EvaluatorRef } from './evaluation-service';

export interface GrayscaleTaskDraft {
  readonly taskName: string;
  readonly taskDescription?: string;
  readonly skillName: string;
  readonly versionA: number | null;
  readonly versionB: number;
  readonly evaluators: readonly EvaluatorRef[];
  readonly autoEval: boolean;
  readonly source:
    | { readonly kind: 'dataset'; readonly dataset: EvaluationAsset; readonly executionTarget: string }
    | { readonly kind: 'trace'; readonly traces: readonly { readonly traceId: string; readonly revision: string }[] };
}

export interface WorkbenchExecutionDetails {
  readonly kind: 'grayscale';
  readonly id: string;
  readonly taskName: string;
  readonly skillName: string;
  readonly skillVersion: number;
  readonly createdAt: string;
  readonly activeRun: { runId: string; status: 'running' | 'evaluating' } | null;
  readonly configJson: { taskDescription?: string; sourceMode: 'dataset' | 'trace'; inputs: readonly { id: string; label: string }[] };
  readonly caseStatesJson: Readonly<Record<string, Partial<Record<'a' | 'b', {
    status: 'pending' | 'running' | 'executed' | 'fail' | 'pass';
    output?: string;
    score?: number;
    traceIds?: readonly string[];
    runIndex?: number;
    error?: ApiError;
  }>>>>;
}

export interface GrayscaleTaskService {
  createGrayscaleTask(context: CallContext, draft: GrayscaleTaskDraft, key: string): Promise<WorkbenchExecutionDetails>;
  listGrayscaleTasks(context: CallContext): Promise<readonly Omit<WorkbenchExecutionDetails, 'caseStatesJson'>[]>;
}
