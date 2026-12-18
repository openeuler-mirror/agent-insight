import type { ApiError } from '../../foundation/common/errors/safe-error';
import type { CallContext } from '../../foundation/common/context/call-context';

export interface DebugDraft {
  query: string;
  mode: 'batch' | 'grayscale';
  skillName?: string;
  skillVersion?: number;
  tagSkill?: string;
}
export interface DebugOutput {
  output: string;
  timeCost: string;
  tokenUsage?: number;
  sessionId?: string;
  traceId?: string;
}
export type DebugJob = { status: 'queued' | 'running' } | ({ status: 'completed' } & DebugOutput) | { status: 'failed'; error: ApiError };

export interface DebugHistoryDraft {
  skillName?: string;
  versionA: number | null;
  versionB: number | null;
  query: string;
  temperature?: number;
  results: { jobId: string; side: 'a' | 'b' }[];
}
export interface DebugHistoryEntry extends Omit<DebugHistoryDraft, 'results'> {
  id: string;
  createdAt: string;
  results: (DebugOutput & DebugHistoryDraft['results'][number])[];
}
export interface DebugWorkbenchService {
  start(context: CallContext, draft: DebugDraft, key: string): Promise<{ jobId: string }>;
  job(context: CallContext, id: string): Promise<DebugJob>;
  history(context: CallContext, query: { skillName?: string; cursor?: string }): Promise<{ items: DebugHistoryEntry[]; nextCursor?: string }>;
  saveHistory(context: CallContext, draft: DebugHistoryDraft, key: string): Promise<DebugHistoryEntry>;
  deleteHistory(context: CallContext, id: string): Promise<void>;
  reviewSkill(context: CallContext, name: string, version: number): Promise<{
    diagnosis: { mode: 'fallback' | 'llm'; modelLabel?: string; problem: string; suggestion: string };
  }>;
}
