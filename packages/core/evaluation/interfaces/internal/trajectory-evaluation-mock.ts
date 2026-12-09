import type { CallContext } from '../../../foundation/common/context/call-context';
import type {
  TrajectoryDiagnostic, TrajectoryEvaluationService, TrajectoryResult, TrajectoryRun,
} from '../trajectory-evaluation-service';

export type TrajectoryMockEvidenceTarget = { readonly taskId: string; readonly executionId?: never } | { readonly executionId: string; readonly taskId?: never };

export interface TrajectoryMockEvidence {
  readonly traceId?: string;
  readonly traceInput?: string;
  readonly traceOutput?: string;
  readonly agent?: string;
  readonly failure?: TrajectoryDiagnostic;
}

export interface TrajectoryEvaluationMockOptions {
  readonly now?: () => number;
  readonly runIdPrefix?: string;
  readonly pendingMs?: number;
  readonly runningMs?: number;
  readonly evidence?: (context: CallContext, target: TrajectoryMockEvidenceTarget) => TrajectoryMockEvidence | undefined;
}

export interface TrajectoryEvaluationSimulator extends TrajectoryEvaluationService {
  readRun(context: CallContext, runId: string): Promise<{ run: TrajectoryRun; results: readonly TrajectoryResult[] }>;
  cancelRun(context: CallContext, runId: string): Promise<void>;
  retryCase(context: CallContext, runId: string, caseId: string, key: string): Promise<{ id: string; state: 'queued' }>;
}
