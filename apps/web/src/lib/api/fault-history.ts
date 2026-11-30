import { createUiError } from '../../i18n/client-message';
import { requestJson, requestResponse } from './json-request';

export interface ObservedExecution {
  executionId: string;
  traceId?: string;
  taskId?: string | null;
  timestamp: string;
  platform?: string;
  agentName?: string;
  input?: string;
  output?: string | null;
  status: 'evaluating' | 'passed' | 'failed' | 'unscored';
  ownership?: 'user' | 'system';
  latencyMs?: number;
  answerScore?: number;
  toolCallErrorCount?: number;
  skills?: string[];
  agents?: string[];
  failures?: { type: string; description: string }[];
}

interface ObservationHistory {
  items: ObservedExecution[];
  nextCursor?: string;
}

export interface DiagnosisSession {
  id: string;
  executionId: string;
  createdAt: string;
  updatedAt: string;
}

export interface DiagnosisConversation {
  session: DiagnosisSession | null;
  messages: { id: string; role: string; content: string; createdAt: string }[];
}

export function createFaultHistoryClient(transport: typeof fetch = fetch) {
  const project = (projectId: string) => `/v1/projects/${encodeURIComponent(projectId)}`;
  async function listExecutions(projectId: string, params: URLSearchParams, signal?: AbortSignal) {
    const data = await requestJson(transport, `${project(projectId)}/observation/observation-data?${params}`, signal) as ObservationHistory | undefined;
    if (!Array.isArray(data?.items)) throw createUiError("web.errors.faultHistory.apiResponseError", "WEB_API_RESPONSE_ERROR");
    return data;
  }

  return {
    list(projectId: string, cursor?: string, signal?: AbortSignal) {
      const params = new URLSearchParams({ fields: 'light' });
      if (cursor) params.set('cursor', cursor);
      return listExecutions(projectId, params, signal);
    },
    async detail(projectId: string, selector: { executionId: string } | { taskId: string }, signal?: AbortSignal) {
      const data = await listExecutions(projectId, new URLSearchParams(selector), signal);
      return data.items.find(execution => 'executionId' in selector
        ? execution.executionId === selector.executionId
        : execution.taskId === selector.taskId);
    },
    async ensureSession(projectId: string, executionId: string, signal?: AbortSignal) {
      const response = await requestResponse(transport, `${project(projectId)}/diagnosis/sessions`, signal, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ executionId }),
      });
      const data = await response.json().catch(() => undefined) as { session?: DiagnosisSession } | undefined;
      if (data?.session?.executionId !== executionId || typeof data.session.id !== 'string' || !data.session.id) {
        throw createUiError("web.errors.faultHistory.apiResponseError.2", "WEB_API_RESPONSE_ERROR");
      }
      return data.session;
    },
    async session(projectId: string, executionId: string, signal?: AbortSignal) {
      const path = `${project(projectId)}/diagnosis/sessions?${new URLSearchParams({ executionId })}`;
      const data = await requestJson(transport, path, signal) as DiagnosisConversation | undefined;
      if (!Array.isArray(data?.messages) || (data.session !== null && data.session?.executionId !== executionId)) {
        throw createUiError("web.errors.faultHistory.apiResponseError.3", "WEB_API_RESPONSE_ERROR");
      }
      return data;
    },
  };
}
