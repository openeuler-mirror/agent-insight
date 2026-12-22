import { createUiError } from '../../../../i18n/client-message';
import { requestJson, requestResponse } from '../../shared/json-request';
import type { ApiError } from '../../../shared/errors/api-request';

export interface ObservedExecution {
  executionId: string;
  traceId?: string;
  taskId?: string | null;
  timestamp: string;
  platform?: string;
  framework?: string;
  spanId?: string;
  agentName?: string;
  input?: string;
  output?: string | null;
  status: 'evaluating' | 'passed' | 'failed' | 'unscored';
  traceStatus?: 'running' | 'success' | 'failed' | 'interrupted' | 'timed_out';
  anomaly?: 'normal' | 'detecting' | 'abnormal';
  faultType?: string;
  spanCount?: number;
  llmCalls?: number;
  tokens?: number;
  ownership?: 'user' | 'system';
  latencyMs?: number;
  answerScore?: number;
  skillScore?: number;
  skillTriggerRate?: number;
  model?: string;
  cost?: number;
  inputTokens?: number;
  outputTokens?: number;
  toolCallCount?: number;
  label?: string;
  rejudgeJobId?: string;
  rejudgeState?: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  rejudgeError?: ApiError;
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

export interface DiagnosisSessionSummary extends DiagnosisSession {
  title?: string;
  messageCount?: number;
}

export interface DiagnosisConversation {
  session: DiagnosisSession | null;
  sessions?: DiagnosisSessionSummary[];
  messages: { id: string; role: string; content: string; createdAt: string; spanIds?: string[] }[];
}

export function createFaultHistoryClient(transport: typeof fetch = fetch) {
  const project = (projectId: string) => `/v1/projects/${encodeURIComponent(projectId)}`;
  async function listExecutions(projectId: string, params: URLSearchParams, signal?: AbortSignal) {
    const data = await requestJson(transport, `${project(projectId)}/observation/observation-data?${params}`, signal) as ObservationHistory | undefined;
    if (!Array.isArray(data?.items)) throw createUiError("web.errors.faultHistory.apiResponseError", "WEB_API_RESPONSE_ERROR");
    return data;
  }

  async function openSession(projectId: string, executionId: string, signal?: AbortSignal, key?: string) {
    const response = await requestResponse(transport, `${project(projectId)}/diagnosis/sessions`, signal, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(key !== undefined && { 'Idempotency-Key': key }) },
      body: JSON.stringify({ executionId, ...(key !== undefined && { action: 'new' }) }),
    });
    const data = await response.json().catch(() => undefined) as { session?: DiagnosisSession } | undefined;
    if (data?.session?.executionId !== executionId || typeof data.session.id !== 'string' || !data.session.id) {
      throw createUiError('web.errors.faultHistory.apiResponseError.2', 'WEB_API_RESPONSE_ERROR');
    }
    return data.session;
  }

  return {
    list(projectId: string, cursor?: string, signal?: AbortSignal) {
      const params = new URLSearchParams({ fields: 'light' });
      if (cursor) params.set('cursor', cursor);
      return listExecutions(projectId, params, signal);
    },
    async listAll(projectId: string, signal?: AbortSignal) {
      const params = new URLSearchParams({ fields: 'light', limit: '200' });
      const records = new Map<string, ObservedExecution>();
      const cursors = new Set<string>();
      while (true) {
        signal?.throwIfAborted();
        const { items, nextCursor } = await listExecutions(projectId, params, signal);
        for (const item of items) records.set(item.executionId, item);
        if (!nextCursor) return [...records.values()];
        if (cursors.has(nextCursor)) {
          throw createUiError('web.errors.faultHistory.apiResponseError', 'WEB_API_RESPONSE_ERROR');
        }
        cursors.add(nextCursor);
        params.set('cursor', nextCursor);
      }
    },
    async detail(projectId: string, selector: { executionId: string } | { taskId: string }, signal?: AbortSignal) {
      const data = await listExecutions(projectId, new URLSearchParams(selector), signal);
      return data.items.find(execution => 'executionId' in selector
        ? execution.executionId === selector.executionId
        : execution.taskId === selector.taskId);
    },
    ensureSession(projectId: string, executionId: string, signal?: AbortSignal) {
      return openSession(projectId, executionId, signal);
    },
    createSession(projectId: string, executionId: string, key: string, signal?: AbortSignal) {
      return openSession(projectId, executionId, signal, key);
    },
    async session(projectId: string, executionId: string, signal?: AbortSignal, selection?: { sessionId?: string; includeHistory?: boolean; includeSummaries?: boolean }) {
      const params = new URLSearchParams({ executionId });
      if (selection?.sessionId) params.set('sessionId', selection.sessionId);
      if (selection?.includeHistory) params.set('includeHistory', 'true');
      if (selection?.includeSummaries) params.set('includeSummaries', 'true');
      const path = `${project(projectId)}/diagnosis/sessions?${params}`;
      const data = await requestJson(transport, path, signal) as DiagnosisConversation | undefined;
      if (!Array.isArray(data?.messages) || (data.session !== null && data.session?.executionId !== executionId) ||
        (selection?.sessionId !== undefined && data.session?.id !== selection.sessionId) ||
        (selection?.includeHistory === true && (!Array.isArray(data.sessions) ||
          data.sessions.some(session => !session || session.executionId !== executionId || typeof session.id !== 'string' ||
            (session.title !== undefined && typeof session.title !== 'string') ||
            (session.messageCount !== undefined && (!Number.isSafeInteger(session.messageCount) || session.messageCount < 0)))))) {
        throw createUiError("web.errors.faultHistory.apiResponseError.3", "WEB_API_RESPONSE_ERROR");
      }
      return data;
    },
  };
}
