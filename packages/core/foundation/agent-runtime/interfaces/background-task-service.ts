import type { CallContext } from '../../common/context/call-context';

export interface BackgroundTaskQuery { skill?: string; version?: number; taskType?: string }
export type BackgroundTaskStatus = 'queued' | 'running' | 'done' | 'failed';
export interface AgentBackgroundTask {
  id: string;
  taskType: 'agent-run' | 'agent-stream';
  status: BackgroundTaskStatus;
  queuedAt: number;
  startedAt: number | null;
  endedAt: number | null;
  label?: string;
  skill?: string;
  skillVersion?: number;
}
export interface AgentBackgroundTasks {
  tasks: AgentBackgroundTask[];
  counts: Record<BackgroundTaskStatus, number>;
  snapshot: { max: number; permitsLeft: number; active: number; waiting: number };
}

export type AgentBackgroundTaskReader = (context: CallContext, query: BackgroundTaskQuery) => Promise<AgentBackgroundTasks>;
