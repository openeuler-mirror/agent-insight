import { createUiError } from '../../../../i18n/client-message';
import type { EvaluatorRef } from './evaluation';
import { requestResponse } from '../../shared/json-request';

export type BatchConfig = { evaluators: EvaluatorRef[] } & (
  | { sourceMode: 'trace' }
  | { sourceMode: 'dataset'; dataset: { id: string; revision: string; digest: string }; executionTarget: string; autoEval: boolean }
);

export interface BatchTask {
  kind: 'batch';
  id: string;
  taskName: string;
  createdAt: string;
  config: BatchConfig;
  activeRun: { id: string; state: 'running' | 'evaluating' } | null;
}

export type BatchRunAction =
  | { action: 'start'; caseIds: string[] }
  | { action: 'evaluate'; traces: { traceId: string; revision: string; reference?: string }[] }
  | { action: 'abort' }
  | { action: 'retry-execute' | 'retry-evaluate'; caseIds: [string] };

export interface BatchTaskDetail extends BatchTask {
  rows: {
    id: string;
    input: string;
    status: 'pending' | 'running' | 'executed' | 'evaluating' | 'pass' | 'fail';
    score?: number;
    traceId?: string;
    canEvaluate?: boolean;
    error?: { code: string; message: string; errorId: string };
  }[];
}

export function createEvaluationBatchApi(transport: typeof fetch = fetch) {
  const base = (projectId: string) => '/v1/projects/' + encodeURIComponent(projectId) + '/diagnosis';
  const task = (projectId: string, id: string) => base(projectId) + '/batch-tasks/' + encodeURIComponent(id);

  async function request<T>(path: string, signal?: AbortSignal, init?: RequestInit): Promise<T> {
    const response = await requestResponse(transport, path, signal, init);
    const body: unknown = await response.json().catch(() => undefined);
    if (!body || typeof body !== 'object') throw createUiError("web.errors.evaluationBatches.apiResponseError", "WEB_API_RESPONSE_ERROR");
    return body as T;
  }

  function mutation(method: 'POST' | 'PATCH', body: unknown, key?: string): RequestInit {
    return {
      method, body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
    };
  }

  return {
    list(projectId: string, signal?: AbortSignal) {
      return request<{ items: BatchTask[] }>(base(projectId) + '/debug-tasks?kind=batch', signal);
    },
    get(projectId: string, id: string, signal?: AbortSignal) {
      return request<BatchTaskDetail>(task(projectId, id), signal);
    },
    create(projectId: string, taskName: string, config: BatchConfig, key: string, signal?: AbortSignal) {
      return request<BatchTask>(base(projectId) + '/batch-tasks', signal, mutation('POST', { taskName, config }, key));
    },
    rename(projectId: string, id: string, taskName: string, signal?: AbortSignal) {
      return request<BatchTask>(task(projectId, id), signal, mutation('PATCH', { taskName }));
    },
    submit(projectId: string, id: string, command: BatchRunAction, key: string, signal?: AbortSignal) {
      return request<{ id: string; state: 'queued' | 'running' | 'cancelled' }>(
        task(projectId, id), signal, mutation('POST', command, key),
      );
    },
  };
}
