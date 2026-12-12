import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ErrorReporter } from '../../../foundation/common/errors/app-error';
import type { ArtifactRef } from '../../../foundation/common/shared-interfaces/artifact-ref';
import type { ObservationExecutionProjection } from '../../../observation/interfaces/observation-browser-service';
import type { ObservationService, ObservationSpan, ObservationTraceDetail } from '../../../observation/interfaces/trace-service';
import type { EvaluatorRef } from '../evaluation-service';
import type { CaseResult, ExperimentCase, FrozenExperimentPlan, ScoreExperimentCase } from '../experiment-service';
import type { ExperimentWatchService } from '../experiment-watch-service';
import type { EvaluatorRegistry } from '../evaluation-service';

export interface ExperimentWatchClaim {
  readonly id: string;
  readonly ownerId: string;
  readonly token: string;
  readonly enabledAt: string;
  readonly cursor: string;
  readonly plan: FrozenExperimentPlan;
}

export interface WatchAddition {
  readonly selection: ScoreExperimentCase;
  readonly item: ExperimentCase;
  readonly results: readonly CaseResult[];
}

export interface ExperimentWatchRecords extends ExperimentWatchService {
  claim(context: WorkspaceContext, leaseMs: number): Promise<ExperimentWatchClaim | undefined>;
  renew(context: WorkspaceContext, watch: ExperimentWatchClaim, leaseMs: number): Promise<boolean>;
  add(context: WorkspaceContext, watch: ExperimentWatchClaim, addition: WatchAddition): Promise<boolean>;
  advance(context: WorkspaceContext, watch: ExperimentWatchClaim, cursor: string): Promise<void>;
}

export interface ExperimentWatchDependencies {
  readonly records: ExperimentWatchRecords;
  readonly observation: Pick<ObservationService, 'freeze'> & {
    listIndexedTraceDetails(context: WorkspaceContext, page: { cursor: string; limit: number; ownReceiptsOnly: boolean }):
      Promise<{ items: readonly ObservationTraceDetail[]; nextCursor?: string }>;
  };
  readonly projection: ObservationExecutionProjection;
  readonly readFrozenSpans: (context: WorkspaceContext, artifact: ArtifactRef, traceId: string) => Promise<readonly ObservationSpan[]>;
  readonly evaluators: EvaluatorRegistry;
  readonly reporter: ErrorReporter;
  readonly leaseMs: number;
}

export type WatchEvaluatorProgress = (evaluator: EvaluatorRef, state: 'running' | 'scored' | 'unscored', result?: CaseResult) => Promise<void>;

export type ScoreExperimentWatchCase = (
  context: WorkspaceContext, evaluators: readonly EvaluatorRef[], item: ExperimentCase, onEvaluator?: WatchEvaluatorProgress, saved?: readonly CaseResult[],
) => Promise<CaseResult[]>;
