import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { FrameworkContextItem } from '../observation-framework-service';

export interface FrameworkSessionState {
  readonly traceId: string;
  readonly framework: string;
  readonly taskId: string;
  readonly startedAt: number;
  readonly completedAt?: string;
  readonly query?: string;
  readonly agentName?: string;
  readonly skill?: string;
  readonly skillVersion?: string;
  readonly logAnchor?: {
    readonly spanId: string;
    readonly timeUnixNano: string;
    readonly initialReplayComplete?: true;
  };
}

export interface FrameworkIntakeLedger {
  register(context: WorkspaceContext, id: string, transition: (previous?: FrameworkSessionState) => FrameworkSessionState): Promise<FrameworkSessionState>;
  read(context: WorkspaceContext, id: string): Promise<FrameworkSessionState | undefined>;
  recordSupplements(context: WorkspaceContext, id: string, items: readonly FrameworkContextItem[]): Promise<{
    state?: FrameworkSessionState; stored: number; truncated: number;
  }>;
  supplements(context: WorkspaceContext, id: string): Promise<readonly FrameworkContextItem[]>;
}
