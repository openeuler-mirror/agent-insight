import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ObservationTraceDetail } from '../trace-service';
import type { GoalPlusDetail, GoalPlusSnapshot, GoalPlusTraceLink } from '../observation-relationships-service';

type Run = GoalPlusDetail['runs'][number];

export type GoalTraceIntent = {
  role: string;
  ids: string[];
  fallback?: string;
  framework?: string;
};
export type Resolution = { state: 'linked' | 'ambiguous' | 'unresolved'; links: GoalPlusTraceLink[] };
export type GoalTraceResolver = (intent: GoalTraceIntent) => Resolution;
export type GoalProjectionSource = { sourceId: string; scanCompletedAt?: string };
export type SessionProjection = { id: string; role: string; candidateId?: string; resolved: Resolution; observedAt: string };
export type RunProjection = { run: Run; sessions: SessionProjection[]; observations: GoalPlusSnapshot[]; verifiedIterations: number };
export type GoalProjection = { goal: GoalPlusDetail; runs: RunProjection[]; main: Resolution[]; resolutions: Resolution[]; currentRuns: Set<string> };

export interface GoalSourceSnapshots {
  goals: GoalPlusSnapshot[];
  runs: GoalPlusSnapshot[];
  byRun: Map<string, GoalPlusSnapshot[]>;
  byGoal: Map<string, GoalPlusSnapshot[]>;
}

export type ReadGoalTracePage = (context: WorkspaceContext, page: { cursor: string; limit: number; ownReceiptsOnly: true }) =>
  Promise<{ items: readonly ObservationTraceDetail[]; nextCursor?: string }>;
