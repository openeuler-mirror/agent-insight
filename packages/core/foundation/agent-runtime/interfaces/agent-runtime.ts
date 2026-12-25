import type { CallContext } from '../../common/context/call-context';
import type { ArtifactRef } from '../../common/shared-interfaces/artifact-ref';

export interface AgentRuntimeTool {
  readonly name: string;
  readonly description: string;
  readonly readOnly?: boolean;
  readonly inputSchema?: Readonly<Record<string, unknown>>;
  invoke(context: CallContext, input: Readonly<Record<string, unknown>>, scope: { readonly readOnly: boolean }):
    Promise<{ readonly output: unknown; readonly completed?: boolean }>;
}

export interface AgentRuntimeInput {
  readonly agentKey: string;
  readonly prompt: string;
  /** Trusted platform/Skill instructions; source evidence belongs in task input or tools. */
  readonly system?: string;
  readonly inputs?: readonly ArtifactRef[];
  readonly timeoutMs?: number;
  readonly model?: string;
  readonly systemAgent?: string;
  readonly tools?: readonly AgentRuntimeTool[];
  /** False only when the caller performs its own authoritative post-run validation. */
  readonly requireToolCompletion?: boolean;
  readonly onEvent?: (event: { readonly kind: 'tool'; readonly name: string; readonly code?: string; readonly status: 'completed' | 'rejected' }) => void | Promise<void>;
}

export interface AgentRuntimeOutput {
  readonly text: string;
  readonly artifacts: readonly ArtifactRef[];
  readonly traceId?: string;
  readonly sessionId?: string;
}

export interface WorkspaceInput {
  /** Set by the server at dispatch, never derived from prompts or workspace files. */
  readonly purpose?: 'skill-optimization';
  timeoutMs?: number;
  prompt: string;
  files: Readonly<Record<string, string>>;
  writable: readonly string[];
  onTool(event: { kind: 'tool'; tool: string; path?: string; status: 'completed' | 'error' }): Promise<void>;
}

export interface WorkspaceOutput {
  readonly text: string;
  readonly files: Record<string, string>;
}

export interface RuntimeCapabilities {
  readonly workspace: boolean;
  readonly toolProtocol?: 'native' | 'json';
  readonly maximumTimeoutMs: number;
  readonly maximumToolTimeoutMs?: number;
}

export interface AgentRuntime {
  readonly key: string;
  readonly version: string;
  /** Opaque fingerprint of a fixed model snapshot. */
  readonly modelBinding?: string;
  bindRuntimeModel?(context: CallContext): Promise<string | undefined>;
  capabilities(): RuntimeCapabilities;
  run(context: CallContext, input: AgentRuntimeInput): Promise<AgentRuntimeOutput>;
  runWorkspace(context: CallContext, input: WorkspaceInput): Promise<WorkspaceOutput>;
}

export type AgentTaskRuntime = Omit<AgentRuntime, 'runWorkspace'>;
