import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ObservationTraceDetail } from '../../../observation/interfaces/trace-service';
import type { SkillVersionSummary } from '../skill-optimization-service';

export interface IndexedTraces {
  listIndexedTraceDetails(context: WorkspaceContext, page: { cursor: string; limit: number; ownReceiptsOnly: true }): Promise<{
    items: readonly ObservationTraceDetail[]; nextCursor?: string;
  }>;
}

export interface RecordedSkillRun {
  id: string;
  traceId: string;
  version?: number;
  runStatus: 'pending' | 'success' | 'failed';
  createdAt: string;
  agent?: string;
  query?: string;
  result?: string;
  durationMs?: number;
  routingStatus: 'not_applicable';
  outcomeStatus: 'missing';
}

interface SkillUsageExecution {
  id: string;
  traceId: string;
  time: string;
  agent?: string;
  status: 'success' | 'failure';
  latency?: number;
  input?: string;
  output?: string;
}

export interface SkillUsageReader {
  statistics(context: WorkspaceContext, name: string, versions: SkillVersionSummary[]): Promise<{
    versions: (SkillVersionSummary & {
      usage: { calls7d: number; agents: number; successRate: number | null; p95Latency: number | null };
      trend: number[];
      executions: SkillUsageExecution[];
    })[];
  }>;
  logs(context: WorkspaceContext, name: string, versions: SkillVersionSummary[], page: { cursor?: string; limit: number }, version?: number):
    Promise<{ items: RecordedSkillRun[]; total: number; nextCursor?: string }>;
}
