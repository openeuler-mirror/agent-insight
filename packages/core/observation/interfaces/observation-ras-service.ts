import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ObservationValue } from './trace-service';

export interface RasEventInput {
  readonly taskId: string;
  readonly deliveryId: string;
  readonly type: string;
  readonly ts?: string;
  readonly framework?: string;
  readonly anomalyKind?: string;
  readonly severity?: string;
  readonly summary?: string;
  readonly actionTypes?: string;
  readonly rasSessionKey?: string;
  readonly payload?: ObservationValue;
}

export interface RasEvent {
  readonly id: string;
  readonly taskId: string;
  readonly deliveryId: string;
  readonly type: string;
  readonly ts: string;
  readonly framework: string | null;
  readonly platform: string | null;
  readonly anomalyKind: string | null;
  readonly severity: string | null;
  readonly summary: string | null;
  readonly actionTypes: string | null;
  readonly payloadJson: string;
}

export interface RasTaskSummary {
  readonly count: number;
  readonly kinds: readonly string[];
  readonly maxSeverity: string | null;
  readonly summaries: readonly string[];
  readonly latestTs: string | null;
  readonly actionTypes: readonly string[];
  readonly anomalyCount: number;
  readonly hasFault: boolean;
  readonly recoveryStarted: boolean;
  readonly recoveryOutcome: 'none' | 'success' | 'failed' | 'unknown';
  readonly abortedStream: boolean;
}

export interface RasTaskFaultSummary {
  readonly anomalyCount: number;
  readonly hasFault: boolean;
}

export interface RasTaskTrace {
  readonly taskId: string;
  readonly executionId: string;
  readonly latestTs: string;
  readonly completedAt: string | null;
  readonly anomalyKind: string;
  readonly severity: string | null;
  readonly summary: string | null;
  readonly eventCount: number;
  readonly traceStatus: 'running' | 'success' | 'failed';
  readonly traceStatusReason: string;
  readonly hasFault: boolean;
  readonly recoveryStarted: boolean;
  readonly recoveryOutcome: RasTaskSummary['recoveryOutcome'];
  readonly abortedStream: boolean;
  readonly platform: string | null;
  readonly framework: string | null;
  readonly agentName: string | null;
  readonly clientId: string | null;
  readonly hostIp: string | null;
  readonly hostName: string | null;
  readonly observedIp: string | null;
}

export interface ObservationRasService {
  recordEvents(context: WorkspaceContext, events: readonly RasEventInput[]): Promise<{ written: number; ids: readonly string[] }>;
  listEvents(context: WorkspaceContext, input: { taskIds: readonly string[]; limit: number }): Promise<{ events: readonly RasEvent[]; executionId: string | null }>;
  summarizeTasks(context: WorkspaceContext, taskIds: readonly string[]): Promise<Readonly<Record<string, RasTaskSummary>>>;
  countAnomalies(context: WorkspaceContext, taskIds: readonly string[]): Promise<Readonly<Record<string, RasTaskFaultSummary>>>;
  listRecentTraces(context: WorkspaceContext, limit: number): Promise<readonly RasTaskTrace[]>;
  deleteTasks(context: WorkspaceContext, taskIds: readonly string[]): Promise<{ taskIds: readonly string[]; deleted: { ras: number; executions: number; sessions: number } }>;
}
