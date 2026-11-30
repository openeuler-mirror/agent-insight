import { clientMessage, createUiError } from '../../i18n/client-message';
import { readServerEvents } from './event-stream';
import { requestJson, requestResponse } from './json-request';
import { ApiRequestError, type ApiError } from './observation';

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
export type InteractionScope = { kind: 'agent-stream'; streamId: string } | { kind: 'generator'; sessionId: string };

export interface AgentRuntimeDraft {
  projectId: string;
  query: string;
  skill?: string;
  skillVersion?: number;
  system?: string;
  sessionId?: string;
  sessionTitle?: string;
  agent?: string;
  modelConfigId?: string;
  model?: { providerID?: string; modelID: string; apiKey?: string; baseURL?: string; headers?: Record<string, string> };
  modelOptions?: Record<string, unknown>;
  timeoutMs?: number;
}
export interface AgentRuntimeResult {
  sessionId: string;
  output: string;
  workspaceDir?: string;
  skillResolved?: boolean;
  skillMeta?: Record<string, unknown>;
  interactions?: Record<string, unknown>[];
  stats?: Record<string, unknown>;
}
export type BackgroundStatus = 'queued' | 'running' | 'done' | 'failed';
export interface BackgroundTasks {
  tasks: { id: string; taskType: string; label?: string; skill?: string; skillVersion?: number | null; status: BackgroundStatus;
    queuedAt: number; startedAt: number | null; endedAt: number | null; error?: ApiError }[];
  counts: Record<BackgroundStatus, number>;
  snapshot?: { max: number; permitsLeft: number; active: number; waiting: number };
}

type RuntimeEvent =
  | { kind: 'ready'; streamId: string }
  | { kind: 'text' | 'reasoning'; delta: string }
  | { kind: 'interaction'; request: AgentInteraction }
  | { kind: 'timeout'; requestId: string; error?: ApiError }
  | { kind: 'activity'; event: string; details: Record<string, unknown> };

const base = '/v1/platform';
const interrupt = () => createUiError('web.errors.agent-runtime.streamInterrupted', 'WEB_AGENT_STREAM_INTERRUPTED');
const invalid = () => createUiError("web.errors.agentRuntime.apiResponseError", "WEB_API_RESPONSE_ERROR");

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}

function parse(value: string) {
  try { return object(JSON.parse(value)); } catch { throw invalid(); }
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

function result(body: unknown): AgentRuntimeResult {
  const value = object(body);
  if (typeof value.sessionId !== 'string' || typeof value.output !== 'string') throw invalid();
  return value as unknown as AgentRuntimeResult;
}

export function createAgentRuntimeApi(transport: typeof fetch = fetch) {
  function submit(path: string, payload: unknown, key: string, accept: string, signal?: AbortSignal) {
    return requestResponse(transport, base + path, signal, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: accept, 'Idempotency-Key': key },
      body: JSON.stringify(payload),
    });
  }
  return {
    async run(draft: AgentRuntimeDraft & { interactionPolicy?: 'auto-allow' | 'auto-deny' }, key: string, signal?: AbortSignal) {
      return result(await (await submit('/agent/run', draft, key, 'application/json', signal)).json().catch(() => undefined));
    },
    async stream(draft: AgentRuntimeDraft & { interactionTimeoutMs?: number }, key: string, onEvent: (event: RuntimeEvent) => void, signal?: AbortSignal) {
      const response = await submit('/agent/stream', draft, key, 'text/event-stream', signal);
      for await (const { event, data } of readServerEvents(response, interrupt().message, signal)) {
        const body = parse(data);
        if (event === 'done') return result(body);
        if (event === 'ready' && typeof body.streamId === 'string') onEvent({ kind: 'ready', streamId: body.streamId });
        else if ((event === 'text' || event === 'reasoning') && typeof body.delta === 'string') onEvent({ kind: event, delta: body.delta });
        else if (event === 'permission' || event === 'question') onEvent({ kind: 'interaction', request: decodeAgentInteraction(event, body) });
        else if (event === 'interaction_timeout' && typeof body.requestId === 'string') {
          onEvent({ kind: 'timeout', requestId: body.requestId, error: body.error as ApiError | undefined });
        } else if (event === 'error') {
          if (typeof body.code === 'string' && typeof body.message === 'string' && typeof body.error_id === 'string'
              && typeof body.request_id === 'string' && typeof body.retryable === 'boolean') throw new ApiRequestError(500, body as unknown as ApiError);
          throw createUiError("web.errors.agentRuntime.agentStreamFailed", "WEB_AGENT_STREAM_FAILED");
        } else if (['tool', 'subagent', 'todo', 'file_edited'].includes(event)) onEvent({ kind: 'activity', event, details: body });
      }
      throw interrupt();
    },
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
