import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ObservationValue, OtlpIntakeMetadata } from './trace-service';

export const claudeContextOtlpEvent = 'agent_insight.claude.context';

export interface FrameworkInteraction {
  readonly type?: string;
  readonly role?: string;
  readonly timestamp?: number;
  readonly content?: ObservationValue;
  readonly data?: Readonly<Record<string, ObservationValue>>;
}

export interface FrameworkUpload {
  readonly taskId: string;
  readonly framework: string;
  readonly interactions: readonly FrameworkInteraction[];
  readonly query?: string;
  readonly result?: string;
  readonly agentName?: string;
  readonly skill?: string;
  readonly skillVersion?: string;
  readonly timestamp?: number;
  readonly completed: boolean;
}

export interface FrameworkContextItem {
  readonly kind: 'system_prompt' | 'hook_context' | 'tool_output' | 'subagent_map' | 'turn_end';
  readonly value: Readonly<Record<string, ObservationValue>>;
}

export interface ClaudeLogTrace {
  readonly sessionId: string;
  readonly traceId: string;
  readonly spanId: string;
  readonly startTimeUnixNano: string;
}

export interface ObservationFrameworkService {
  uploadInteractions(context: WorkspaceContext, upload: FrameworkUpload, metadata?: Pick<OtlpIntakeMetadata, 'captureUsername'>): Promise<{
    success: true; upload_id: string; in_progress: boolean; auto_evaluation: boolean; message: string;
  }>;
  supplementClaudeContext(context: WorkspaceContext, sessionId: string, items: readonly FrameworkContextItem[]): Promise<{
    status: 'accepted'; received: number; stored: number; truncated: number; sessionId: string;
  }>;
  bindClaudeLogTrace?(context: WorkspaceContext, trace: ClaudeLogTrace): Promise<void>;
}
