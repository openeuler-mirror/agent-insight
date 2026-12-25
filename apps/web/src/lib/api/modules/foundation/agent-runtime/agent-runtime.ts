import { clientMessage, createUiError } from '../../../../../i18n/client-message';
import { requestJson, requestResponse } from '../../../shared/json-request';
import type { ApiError } from '../../../../shared/errors/api-request';

export interface AgentQuestion {
  header?: string;
  question: string;
  options?: { label: string; description?: string }[];
  multiple?: boolean;
  custom?: boolean;
}

export type AgentInteraction = { requestId: string } & (
  | { kind: 'permission'; title: string; patterns?: string[] }
  | { kind: 'question'; question?: string; questions: AgentQuestion[] }
);
export type AgentReply = { requestId: string } & (
  | { kind: 'permission'; reply: 'once' | 'always' | 'reject' }
  | { kind: 'question'; reply: string[][] | string[] | null }
);
export type InteractionScope = { kind: 'generator'; sessionId: string };

export type BackgroundStatus = 'queued' | 'running' | 'done' | 'failed';
export interface BackgroundTasks {
  tasks: { id: string; taskType: string; label?: string; skill?: string; skillVersion?: number | null; status: BackgroundStatus;
    queuedAt: number; startedAt: number | null; endedAt: number | null; error?: ApiError }[];
  counts: Record<BackgroundStatus, number>;
  snapshot?: { max: number; permitsLeft: number; active: number; waiting: number };
}

const base = '/v1/platform';
const invalid = () => createUiError("web.errors.agentRuntime.apiResponseError", "WEB_API_RESPONSE_ERROR");

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}

export function decodeAgentInteraction(kind: AgentInteraction['kind'], value: unknown): AgentInteraction {
  const body = object(value);
  const requestId = body.requestId ?? body.id;
  if (typeof requestId !== 'string' || !requestId) throw invalid();
  if (kind === 'permission') return {
    kind, requestId, title: typeof body.title === 'string' ? body.title : clientMessage('web.errors.agent-runtime.authorizationTitle'),
    patterns: Array.isArray(body.pattern) ? body.pattern.filter((item): item is string => typeof item === 'string') :
      typeof body.pattern === 'string' ? [body.pattern] : undefined,
  };
  const questions = body.questions ?? body.choices;
  return {
    kind, requestId, question: typeof body.question === 'string' ? body.question : undefined,
    questions: Array.isArray(questions) ? questions.filter(
      (item): item is AgentQuestion => Boolean(item && typeof item.question === 'string'),
    ) : [],
  };
}

export function createAgentRuntimeApi(transport: typeof fetch = fetch) {
  function submit(path: string, payload: unknown, key: string, accept: string, signal?: AbortSignal) {
    return requestResponse(transport, base + path, signal, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: accept, 'Idempotency-Key': key },
      body: JSON.stringify(payload),
    });
  }
  return {
    async respond(projectId: string, scope: InteractionScope, reply: AgentReply, key: string, signal?: AbortSignal) {
      const response = await submit('/agent/respond', { projectId, scope, ...reply }, key, 'application/json', signal);
      const data = await response.json().catch(() => undefined);
      if (data?.success !== true) throw invalid();
    },
    async background(projectId: string, query: { skill?: string; version?: number; taskType?: string }, signal?: AbortSignal) {
      const params = new URLSearchParams({ projectId });
      if (query.skill) params.set('skill', query.skill);
      if (query.version !== undefined) params.set('version', String(query.version));
      if (query.taskType) params.set('taskType', query.taskType);
      const data = await requestJson(transport, base + '/background-tasks?' + params, signal) as BackgroundTasks | undefined;
      if (!Array.isArray(data?.tasks) || !data.counts) throw invalid();
      return data;
    },
  };
}
