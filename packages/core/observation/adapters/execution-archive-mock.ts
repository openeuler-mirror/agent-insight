import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { ExecutionArchiveEntry, ExecutionArchiveService } from '../interfaces/execution-archive-service';

export function createExecutionArchiveMock(sample: ExecutionArchiveEntry): ExecutionArchiveService {
  function record(id: string) {
    if (id === sample.executionId) return sample;
    throw new ApplicationError({ code: 'EXECUTION_ARCHIVE_NOT_FOUND', category: 'not-found', safeMessage: 'Execution not found.', retryable: false });
  }

  return {
    async list(_context, query) {
      const search = query.query;
      if ((query.executionId && query.executionId !== sample.executionId) ||
          (query.taskId && query.taskId !== sample.taskId) ||
          (query.status && query.status !== sample.status) ||
          (search && ![sample.executionId, sample.taskId, sample.input].some(value => value?.includes(search)))) return { items: [] };
      return { items: [structuredClone(sample)] };
    },
    async session(_context, id) {
      const execution = record(id);
      return { executionId: id,
        interactions: [{ role: 'user', content: execution.input ?? '' }, { role: 'assistant', content: execution.output ?? '' }],
        traceNodes: [{ id: 'mock-tool-call', kind: 'tool' }] };
    },
    async reliability(_context, id) {
      const execution = record(id);
      const failed = execution.status === 'failed';
      return { executionId: id, lifecycleStatus: 'finished', anomalyStatus: failed ? 'detected' : 'none', anomalyCount: failed ? 1 : 0,
        summary: { faultDetected: failed, mitigationTriggered: false, recovered: false, finalOutcome: execution.status },
        faults: failed ? [{ faultType: 'MOCK_TOOL_WARNING', severity: 'medium', firstOccurredAt: execution.timestamp,
          summary: 'Sample tool warning', timeline: [{ phase: 'detected', eventId: 'mock-tool-warning', occurredAt: execution.timestamp }] }] : [],
      };
    },
  };
}
