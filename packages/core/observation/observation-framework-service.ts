import type { WorkspaceContext } from '../foundation/common/context/call-context';
import type { ObservationValue } from './trace-service';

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

export interface ObservationFrameworkService {
  uploadInteractions(context: WorkspaceContext, upload: FrameworkUpload): Promise<{
    success: true; upload_id: string; in_progress: boolean; auto_evaluation: boolean; message: string;
  }>;
  completeOpenCodeSession(context: WorkspaceContext, taskId: string, completedAt?: string): Promise<{
    success: true; task_id: string; endTime: string;
  }>;
  supplementClaudeContext(context: WorkspaceContext, sessionId: string, items: readonly FrameworkContextItem[]): Promise<{
    status: 'accepted'; received: number; stored: number; truncated: number; sessionId: string;
  }>;
}
