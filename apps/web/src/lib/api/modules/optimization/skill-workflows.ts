import { createUiError } from '../../../../i18n/client-message';
import { decodeAgentInteraction, type AgentInteraction } from '../foundation/agent-runtime/agent-runtime';
import { readServerEvents } from '../../shared/event-stream';
import { requestResponse } from '../../shared/json-request';
import { ApiRequestError, type ApiError } from '../../../shared/errors/api-request';

export interface SkillExecution {
  traceId?: string;
  spanId?: string;
  executionId: string;
  taskId?: string;
  timestamp: string;
  agentName?: string;
  platform?: string;
  model?: string;
  input?: string;
  status: 'evaluating' | 'passed' | 'failed' | 'unscored';
  latencyMs?: number;
  tokens?: number;
  cost?: number;
  answerScore?: number;
}
export type SkillExecutionSelector = { executionId: string; taskId?: never } | { taskId: string; executionId?: never };
export interface GeneratorSessionSummary {
  id: string;
  title: string;
  updatedAt: string;
}
export interface GeneratorSettings {
  modelConfigId: string | null;
  scenario: 'general' | 'ops';
  webSearchEnabled: boolean;
}

export interface GeneratorSession extends GeneratorSessionSummary {
  settings?: GeneratorSettings;
  messages: { id: string; role: 'user' | 'agent'; content: string }[];
  files: { path: string; content?: string }[];
}

export interface GeneratorAttachment {
  name: string;
  size: number;
  relPath: string;
  textRelPath?: string;
  mime?: string;
  mtimeMs: number;
}

interface GeneratorAttachmentUpload {
  items: GeneratorAttachment[];
  accepted: { name: string; bytes: number; textName: string | null }[];
  errors: { name: string; error: ApiError }[];
}

export interface WorkspaceListItem {
  name: string;
  path: string;
  type: 'file' | 'dir';
  size: number;
  modified_at: string;
}

interface WorkspaceFileInfo {
  path: string;
  name: string;
  isDirectory: boolean;
  size: number;
  mimeType: string;
  modified_at: string;
  created_at: string;
}

export type WorkspaceFileContent = WorkspaceFileInfo & (
  | { isText: true; encoding: 'utf8'; content: string }
  | { isText: false; encoding: 'base64'; content: string }
);

function checkWorkspacePath(path: string) {
  const parts = path.split('/');
  if (parts[0] !== '' || parts[1] !== 'workspace' ||
      parts.slice(2).some(part => !part || part === '.' || part === '..' || /[\\\u0000-\u001f\u007f]/u.test(part))) {
    throw createUiError("web.errors.skillWorkflows.invalidWorkspacePath", "WEB_INVALID_WORKSPACE_PATH");
  }
}

export function createSkillWorkflowApi(transport: typeof fetch = fetch) {
  const base = (projectId: string) => '/v1/projects/' + encodeURIComponent(projectId);
  const generator = (projectId: string) => base(projectId) + '/optimization/skill-generator';
  const sessionPath = (projectId: string, id: string) => generator(projectId) + '/sessions/' + encodeURIComponent(id);

  async function read<T>(path: string, signal?: AbortSignal, init?: RequestInit): Promise<T> {
    const response = await requestResponse(transport, path, signal, init);
    const data: unknown = await response.json().catch(() => undefined);
    if (!data || typeof data !== 'object') throw createUiError("web.errors.skillWorkflows.apiResponseError", "WEB_API_RESPONSE_ERROR");
    return data as T;
  }

  function json(method: 'POST' | 'PATCH' | 'PUT', body: unknown, key?: string): RequestInit {
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (key) headers.set('Idempotency-Key', key);
    return { method, headers, body: JSON.stringify(body) };
  }

  function fileRoute(projectId: string, resource: string, threadId: string, path: string) {
    checkWorkspacePath(path);
    return generator(projectId) + '/files/' + resource + '?' + new URLSearchParams({ threadId, path });
  }

  async function download(path: string, signal?: AbortSignal, zip = false) {
    const response = await requestResponse(transport, path, signal);
    if (zip && !/^application\/zip(?:\s*;|$)/i.test(response.headers.get('Content-Type') ?? '')) {
      throw createUiError("web.errors.skillWorkflows.apiResponseError.3", "WEB_API_RESPONSE_ERROR");
    }
    return response.blob();
  }

  function historyPage(projectId: string, skill: string, query: Record<string, string>, signal?: AbortSignal) {
    const params = new URLSearchParams({ skill, fields: 'light', ...query });
    return read<{ items: SkillExecution[]; nextCursor?: string }>(
      base(projectId) + '/observation/observation-data?' + params, signal,
    );
  }

  return {
    history(projectId: string, skill: string, cursor?: string, signal?: AbortSignal) {
      return historyPage(projectId, skill, { sort: 'timestamp', dir: 'desc', limit: '200', ...(cursor ? { cursor } : {}) }, signal);
    },
    async historyExecution(projectId: string, skill: string, selector: SkillExecutionSelector, signal?: AbortSignal) {
      const filter: Record<string, string> = { limit: '1' };
      if (selector.executionId !== undefined) filter.executionId = selector.executionId;
      else filter.taskId = selector.taskId;
      const { items } = await historyPage(projectId, skill, filter, signal);
      return items[0];
    },
    sessions(projectId: string, signal?: AbortSignal) {
      return read<{ kind: 'generator'; sessions: GeneratorSessionSummary[] }>(
        base(projectId) + '/optimization/skill-sessions?kind=generator', signal,
      );
    },
    getSession(projectId: string, id: string, signal?: AbortSignal) {
      return read<{ session: GeneratorSession }>(sessionPath(projectId, id), signal);
    },
    createSession(projectId: string, title: string, key: string, signal?: AbortSignal) {
      return read<{ session: GeneratorSession }>(generator(projectId) + '/sessions', signal, json('POST', { title }, key));
    },
    renameSession(projectId: string, id: string, title: string, signal?: AbortSignal) {
      return read<{ session: GeneratorSession }>(sessionPath(projectId, id), signal, json('PATCH', { title }));
    },
    async deleteSession(projectId: string, id: string, signal?: AbortSignal) {
      await requestResponse(transport, sessionPath(projectId, id), signal, { method: 'DELETE' });
    },
    async listAttachments(projectId: string, threadId: string, signal?: AbortSignal) {
      const result = await read<{ items: GeneratorAttachment[] }>(
        generator(projectId) + '/attachments?' + new URLSearchParams({ threadId }), signal,
      );
      if (!Array.isArray(result.items)) throw createUiError("web.errors.skillWorkflows.apiResponseError.4", "WEB_API_RESPONSE_ERROR");
      return result;
    },
    async uploadAttachments(projectId: string, threadId: string, files: readonly File[], signal?: AbortSignal) {
      const body = new FormData();
      body.set('threadId', threadId);
      for (const file of files) body.append('files', file);
      const result = await read<GeneratorAttachmentUpload>(generator(projectId) + '/attachments', signal, { method: 'POST', body });
      if (!Array.isArray(result.items) || !Array.isArray(result.errors)) {
        throw createUiError("web.errors.skillWorkflows.apiResponseError.5", "WEB_API_RESPONSE_ERROR");
      }
      return result;
    },
    async removeAttachment(projectId: string, threadId: string, name: string, signal?: AbortSignal) {
      const result = await read<{ ok: true; items: GeneratorAttachment[] }>(
        generator(projectId) + '/attachments?' + new URLSearchParams({ threadId, name }), signal, { method: 'DELETE' },
      );
      if (result.ok !== true || !Array.isArray(result.items)) throw createUiError("web.errors.skillWorkflows.apiResponseError.6", "WEB_API_RESPONSE_ERROR");
      return result;
    },
    listFiles(projectId: string, threadId: string, path: string, signal?: AbortSignal) {
      return read<{ path: string; items: WorkspaceListItem[] }>(fileRoute(projectId, 'list', threadId, path), signal);
    },
    fileInfo(projectId: string, threadId: string, path: string, signal?: AbortSignal) {
      return read<WorkspaceFileInfo>(fileRoute(projectId, 'info', threadId, path), signal);
    },
    fileContent(projectId: string, threadId: string, path: string, signal?: AbortSignal) {
      return read<WorkspaceFileContent>(fileRoute(projectId, 'content', threadId, path), signal);
    },
    async saveFile(projectId: string, threadId: string, path: string, content: string, previousModifiedAt: string, signal?: AbortSignal) {
      checkWorkspacePath(path);
      const result = await read<{ path: string; saved: true; size: number; modified_at: string }>(
        generator(projectId) + '/files/content', signal, json('PUT', { threadId, path, content, previousModifiedAt }),
      );
      if (result.saved !== true || result.path !== path || typeof result.modified_at !== 'string') {
        throw createUiError("web.errors.skillWorkflows.apiResponseError.7", "WEB_API_RESPONSE_ERROR");
      }
      return result;
    },
    downloadFile(projectId: string, threadId: string, path: string, signal?: AbortSignal) {
      return download(fileRoute(projectId, 'download', threadId, path), signal);
    },
    downloadSession(projectId: string, id: string, signal?: AbortSignal) {
      if (!id || id === '.' || id === '..') throw createUiError("web.errors.skillWorkflows.invalidSessionId", "WEB_INVALID_SESSION_ID");
      return download(generator(projectId) + '/download/' + encodeURIComponent(id), signal, true);
    },
    async stopChat(projectId: string, threadId: string, signal?: AbortSignal) {
      const result = await read<{ success: true; cancelled: boolean; runId?: string }>(
        generator(projectId) + '/chat/stop', signal, json('POST', { threadId }),
      );
      if (result.success !== true || typeof result.cancelled !== 'boolean') throw createUiError("web.errors.skillWorkflows.apiResponseError.9", "WEB_API_RESPONSE_ERROR");
      return result;
    },
    async chat(projectId: string, threadId: string, message: string, key: string, onText: (delta: string) => void, signal?: AbortSignal, onInteraction?: (request: AgentInteraction | { requestId: string; kind: 'resolved' }) => void, settings?: GeneratorSettings) {
      const response = await requestResponse(transport, generator(projectId) + '/chat', signal, json('POST', { threadId, message, ...settings }, key));
      const interruption = () => createUiError('web.errors.skill-workflows.streamInterrupted', 'WEB_GENERATOR_STREAM_INTERRUPTED');
      for await (const { data } of readServerEvents(response, interruption().message, signal)) {
        const event = parseChatEvent(data);
        if (event.mode === 'text' && typeof event.payload === 'string') onText(event.payload);
        if (onInteraction && (event.mode === 'question' || event.mode === 'permission')) {
          onInteraction(decodeAgentInteraction(event.mode, event.payload));
        }
        if (onInteraction && (event.mode === 'question_answered' || event.mode === 'permission_answered')) {
          const resolved = event.payload as { id?: string; requestId?: string } | undefined;
          const requestId = resolved?.requestId ?? resolved?.id;
          if (requestId) onInteraction({ kind: 'resolved', requestId });
        }
        if (event.mode === 'done' || event.mode === 'cancelled') return event.mode;
        if (event.mode === 'error') {
          const error = event.payload as Partial<ApiError> | undefined;
          if (typeof error?.message === 'string' && typeof error.code === 'string' && typeof error.error_id === 'string'
              && typeof error.request_id === 'string' && typeof error.retryable === 'boolean') {
            throw new ApiRequestError(500, error as ApiError);
          }
          throw createUiError("web.errors.skillWorkflows.generatorFailed", "WEB_GENERATOR_FAILED");
        }
      }
      throw interruption();
    },
  };
}

function parseChatEvent(text: string): { mode: string; payload?: unknown } {
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed?.mode === 'string') return parsed;
  } catch {}
  throw createUiError("web.errors.skillWorkflows.apiResponseError.11", "WEB_API_RESPONSE_ERROR");
}
