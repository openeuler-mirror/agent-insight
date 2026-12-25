import { createUiError } from '../../../../i18n/client-message';
import { requestJson } from '../../shared/json-request';

export interface ExecutionSession {
  executionId: string;
  interactions: Record<string, unknown>[];
  traceNodes: Record<string, unknown>[];
  thread?: { id: string; previousExecutionId?: string; nextExecutionId?: string; events: Record<string, unknown>[] };
}

export interface ReliabilityMarker {
  id: string;
  kind: string;
  severity: string;
  summary?: string;
  occurredAt: string;
  anchor?: { spanId?: string; messageId?: string; partId?: string; callId?: string; channel?: string };
  actions: readonly { type: string; message?: string }[];
  results: readonly {
    action: string; occurredAt: string; ok: boolean; phase?: 'terminating' | 'failed'; channel?: string; error?: string;
    deliveryMessageId?: string; message?: string;
  }[];
}

export interface ExecutionReliability {
  executionId: string;
  lifecycleStatus: string;
  anomalyStatus: string;
  anomalyCount: number;
  summary: { faultDetected: boolean; mitigationTriggered: boolean; recovered: boolean; finalOutcome: string };
  markers?: readonly ReliabilityMarker[];
  faults: {
    faultType: string;
    severity: string;
    firstOccurredAt: string;
    summary: string | null;
    timeline: { phase: string; eventId: string; occurredAt: string; actions?: string[] }[];
  }[];
}

export function createExecutionEvidence(transport: typeof fetch = fetch) {
  const base = (projectId: string) => `/v1/projects/${encodeURIComponent(projectId)}/observation`;
  const path = (projectId: string, executionId: string) => `${base(projectId)}/executions/${encodeURIComponent(executionId)}`;
  async function read<T>(url: string, signal?: AbortSignal) {
    const result = await requestJson(transport, url, signal);
    // Changing the focused Agent may cancel the read after headers have arrived.
    signal?.throwIfAborted();
    if (!result || typeof result !== 'object' || Array.isArray(result)) {
      throw createUiError("web.errors.executionEvidence.apiResponseError", "WEB_API_RESPONSE_ERROR");
    }
    return result as T;
  }
  return {
    session(projectId: string, executionId: string, signal?: AbortSignal) {
      return read<ExecutionSession>(`${base(projectId)}/session?${new URLSearchParams({ executionId })}`, signal);
    },
    reliability(projectId: string, executionId: string, signal?: AbortSignal) {
      return read<ExecutionReliability>(`${path(projectId, executionId)}/reliability`, signal);
    },
  };
}
