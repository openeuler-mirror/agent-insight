import type { CallContext } from '../../foundation/common/context/call-context';

export interface ExecutionArchiveEntry {
  readonly executionId: string;
  readonly taskId?: string;
  readonly traceId?: string;
  readonly timestamp: string;
  readonly platform?: string;
  readonly agentName?: string;
  readonly input?: string;
  readonly output?: string | null;
  readonly status: 'evaluating' | 'passed' | 'failed' | 'unscored';
  readonly toolCallErrorCount?: number;
}

export interface ExecutionArchiveQuery {
  readonly executionId?: string;
  readonly taskId?: string;
  readonly status?: ExecutionArchiveEntry['status'];
  readonly query?: string;
  readonly limit: number;
}

export interface ExecutionArchiveSession {
  readonly executionId: string;
  readonly interactions: readonly { readonly role: string; readonly content: string }[];
  readonly traceNodes: readonly { readonly id: string; readonly kind: string }[];
}

export interface ExecutionReliabilityAnchor {
  readonly spanId?: string;
  readonly messageId?: string;
  readonly partId?: string;
  readonly callId?: string;
  readonly channel?: string;
}

export interface ExecutionRecoveryAction {
  readonly type: string;
  readonly message?: string;
}

export interface ExecutionRecoveryResult {
  readonly action: string;
  readonly occurredAt: string;
  readonly ok: boolean;
  readonly phase?: 'terminating' | 'failed';
  readonly channel?: string;
  readonly error?: string;
  readonly message?: string;
  readonly deliveryMessageId?: string;
}

export interface ExecutionReliabilityMarker {
  readonly id: string;
  readonly kind: string;
  readonly severity: string;
  readonly summary?: string;
  readonly occurredAt: string;
  readonly anchor?: ExecutionReliabilityAnchor;
  readonly actions: readonly ExecutionRecoveryAction[];
  readonly results: readonly ExecutionRecoveryResult[];
}

export interface ExecutionArchiveReliability {
  readonly executionId: string;
  readonly lifecycleStatus: string;
  readonly anomalyStatus: string;
  readonly anomalyCount: number;
  readonly summary: { readonly faultDetected: boolean; readonly mitigationTriggered: boolean; readonly recovered: boolean; readonly finalOutcome: string };
  readonly markers?: readonly ExecutionReliabilityMarker[];
  readonly faults: readonly {
    readonly faultType: string;
    readonly severity: string;
    readonly firstOccurredAt: string;
    readonly summary: string | null;
    readonly timeline: readonly { readonly phase: string; readonly eventId: string; readonly occurredAt: string }[];
  }[];
}

export interface ExecutionArchiveService {
  list(context: CallContext, query: ExecutionArchiveQuery): Promise<{ readonly items: readonly ExecutionArchiveEntry[] }>;
  session(context: CallContext, executionId: string): Promise<ExecutionArchiveSession>;
  reliability(context: CallContext, executionId: string): Promise<ExecutionArchiveReliability>;
}
