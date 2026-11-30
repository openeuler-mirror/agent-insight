import type { CallContext } from '../common/context/call-context';
import type { ApiError } from '../common/errors/safe-error';

export interface AgentRuntimeSummary {
  id: string;
  label: string;
  enabled: boolean;
  status: 'available' | 'adapter-missing';
  capabilities: string[];
  reasonCode?: string;
}
export interface AgentRuntimeSettings {
  items: AgentRuntimeSummary[];
  checkedAt: string;
  selectedId: string | null;
  effectiveId: string | null;
  preferenceErrorCode?: string;
}

export interface AgentConsoleInput {
  query: string;
  skill?: string;
  skillVersion?: number;
  system?: string;
  sessionId?: string;
  sessionTitle?: string;
  agent?: string;
  modelConfigId?: string;
  timeoutMs?: number;
}

export interface AgentConsoleResult {
  sessionId: string;
  output: string;
  skillResolved?: boolean;
  stats: { simulated: boolean; runtimeId: string; interaction: 'auto-deny' | 'auto-allow' | 'answered' | 'rejected' | 'timed-out' };
}

export type ConsoleEvent =
  | { event: 'ready'; data: { streamId: string } }
  | { event: 'text'; data: { delta: string } }
  | { event: 'permission'; data: { requestId: string; title: string; pattern?: string[] } }
  | { event: 'question'; data: { requestId: string; questions: { question: string; custom?: boolean; options?: { label: string }[] }[] } }
  | { event: 'interaction_timeout'; data: { requestId: string; error: ApiError } }
  | { event: 'error'; data: ApiError }
  | { event: 'done'; data: AgentConsoleResult };

export type ConsoleReplyScope = { kind: 'agent-stream'; streamId: string } | { kind: 'generator'; sessionId: string };
export type InteractionReply = { requestId: string; scope: ConsoleReplyScope } & (
  | { kind: 'permission'; reply: 'once' | 'always' | 'reject' }
  | { kind: 'question'; reply: string[] | string[][] | null }
);

export interface BackgroundQuery { skill?: string; version?: number; taskType?: string }
export type TaskStatus = 'queued' | 'running' | 'done' | 'failed';
export interface ConsoleTask {
  id: string;
  taskType: 'agent-run' | 'agent-stream';
  status: TaskStatus;
  queuedAt: number;
  startedAt: number | null;
  endedAt: number | null;
  label?: string;
  skill?: string;
  skillVersion?: number;
}
export interface AgentBackgroundTasks {
  tasks: ConsoleTask[];
  counts: Record<TaskStatus, number>;
  snapshot: { max: number; permitsLeft: number; active: number; waiting: number };
}

export interface AgentRuntimeConsoleService {
  settings(context: CallContext, refresh: boolean): Promise<AgentRuntimeSettings>;
  setPreference(context: CallContext, runtimeId: string | null): Promise<AgentRuntimeSettings>;
  run(context: CallContext, input: AgentConsoleInput & { interactionPolicy: 'auto-deny' | 'auto-allow' }, key: string): Promise<AgentConsoleResult>;
  stream(context: CallContext, input: AgentConsoleInput & { interactionTimeoutMs?: number }, key: string): Promise<AsyncIterable<ConsoleEvent>>;
  reply(context: CallContext, input: InteractionReply, key: string): Promise<{ success: true }>;
  background(context: CallContext, query: BackgroundQuery): Promise<AgentBackgroundTasks>;
}
