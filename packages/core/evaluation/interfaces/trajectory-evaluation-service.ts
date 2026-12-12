import type { EvaluatorOutput } from './evaluator-output';
import type { CallContext } from '../../foundation/common/context/call-context';
import type { EvaluationAsset } from './evaluation-service';

export type TrajectoryPair = { readonly caseId: string } & (
  | { readonly taskId: string; readonly executionId?: never }
  | { readonly executionId: string; readonly taskId?: never }
);

export type TrajectoryInput =
  | { readonly mode: 'traces'; readonly taskIds: readonly string[]; readonly referenceDatasets?: readonly EvaluationAsset[] }
  | { readonly mode: 'pairs'; readonly dataset: EvaluationAsset; readonly pairs: readonly TrajectoryPair[] }
  | { readonly mode: 'empty'; readonly watchedAgent?: string };

export interface TrajectoryDraft {
  readonly taskTitle: string;
  readonly taskDescription?: string;
  readonly skillName?: string;
  readonly skillVersion?: number;
  readonly evaluators: readonly string[];
  readonly input: TrajectoryInput;
  readonly evaluatorRunId?: string;
}

export interface TrajectoryRunQuery {
  readonly skillName?: string;
  readonly skillVersion?: number;
  readonly scope?: string;
  readonly includeRunId?: string;
  readonly autoWatchOnly?: boolean;
  readonly excludeGrayscale?: boolean;
  readonly latestByCase?: boolean;
  readonly limit?: number;
  readonly offset?: number;
}

export interface TrajectoryRun {
  readonly runId: string;
  readonly taskTitle: string;
  readonly taskDescription?: string;
  readonly taskScope?: string;
  readonly skillName?: string;
  readonly skillVersion?: number | null;
  readonly evaluatorIds: readonly string[];
  readonly executionAgent?: string;
  readonly watchedAgent?: string;
  readonly autoWatch?: boolean;
  readonly source: 'standalone' | 'grayscale-ab';
  readonly traceCount: number;
  readonly doneCount: number;
  readonly runningCount: number;
  readonly failedCount: number;
  readonly avgScore: number | null;
  readonly createdAt: string;
}

export interface TrajectoryRunList {
  readonly runs: readonly TrajectoryRun[];
  readonly hasMore: boolean;
  readonly nextOffset: number | null;
}

export type TrajectoryStatus = 'pending' | 'running' | 'done' | 'failed' | 'cancelled';

export interface TrajectoryDiagnostic {
  readonly errorCode: string;
  readonly errorId?: string;
  readonly requestId?: string;
  readonly userMessage: string;
  readonly reason?: string;
  readonly nextAction?: string;
  readonly retryable?: boolean;
}

export interface TrajectoryCustomEvaluation {
  readonly evaluatorId: string;
  readonly evaluatorName?: string;
  readonly evaluatorVersion?: string;
  readonly evaluationTraceId?: string;
  readonly model?: string;
  readonly durationMs?: number;
  readonly output?: EvaluatorOutput;
  readonly executionFailed?: boolean;
  readonly score: number | null;
  readonly reason?: string;
  readonly points?: readonly { readonly label: string; readonly score: number; readonly reason: string }[];
  readonly errorCode?: string;
  readonly errorId?: string;
  readonly requestId?: string;
}

export interface TrajectoryResult {
  readonly id: string;
  readonly evaluatorRunId: string;
  readonly datasetId?: string | null;
  readonly caseId?: string | null;
  readonly executionId?: string | null;
  readonly taskId?: string | null;
  readonly traceId?: string | null;
  readonly traceInput?: string | null;
  readonly traceOutput?: string | null;
  readonly traceAgentName?: string | null;
  readonly status: TrajectoryStatus;
  readonly trajectoryScore?: number | null;
  readonly resultEvaluationScore?: number | null;
  readonly customEvaluationScore?: number | null;
  readonly errorMessage?: string | null;
  readonly diagnostic?: TrajectoryDiagnostic | null;
  readonly reasonText?: string | null;
  readonly dimensionScores?: Readonly<Record<string, number>> | null;
  readonly deviationSteps?: readonly unknown[];
  readonly rootCauseStep?: number | string | null;
  readonly customEvaluations?: readonly TrajectoryCustomEvaluation[];
  readonly rawAnalysis?: Readonly<Record<string, unknown>> | null;
  readonly watchPlaceholder?: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface TrajectoryResultQuery {
  readonly runId?: string;
  readonly taskId?: string;
  readonly executionId?: string;
  readonly datasetId?: string;
  readonly latestByCase?: boolean;
  readonly limit?: number;
}

export interface TrajectoryWatchInput {
  readonly evaluatorRunId: string;
  readonly autoWatch: boolean;
}

export interface TrajectoryWatchResult extends TrajectoryWatchInput {
  readonly success: true;
  readonly watchedAgent: string;
}

export interface TrajectoryResultSelector {
  readonly runId?: string;
  readonly taskId?: string;
  readonly resultId?: string;
}

export interface TrajectoryRunDeletion {
  readonly deletedResults: number;
  readonly deletedEvaluations: number;
  readonly deletedSkillIssues: number;
}

export interface EvaluationStopCounts {
  readonly cancelledEvalRows: number;
  readonly abortedEvalRuns: number;
  readonly abortedBatchRuns: number;
  readonly resetCases: number;
  readonly killedOpencode: number;
}

export interface OwnedEvaluationStopService {
  stopOwnedRuns(context: CallContext): Promise<Partial<EvaluationStopCounts>>;
}

export interface TrajectoryEvaluationService extends OwnedEvaluationStopService {
  listRuns(context: CallContext, query: TrajectoryRunQuery): Promise<TrajectoryRunList>;
  listResults(context: CallContext, query: TrajectoryResultQuery): Promise<{ readonly results: readonly TrajectoryResult[] }>;
  getResult(context: CallContext, id: string): Promise<TrajectoryResult>;
  submit(context: CallContext, draft: TrajectoryDraft, key: string): Promise<{ readonly success: true; readonly evaluatorRunId: string }>;
  setAutoWatch(context: CallContext, input: TrajectoryWatchInput): Promise<TrajectoryWatchResult>;
  deleteRun(context: CallContext, runId: string): Promise<TrajectoryRunDeletion>;
  deleteResult(context: CallContext, selector: TrajectoryResultSelector): Promise<{ readonly deleted: number }>;
}
