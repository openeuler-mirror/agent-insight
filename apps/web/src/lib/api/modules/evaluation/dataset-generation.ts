import { createUiError } from '../../../../i18n/client-message';
import { requestResponse } from '../../shared/json-request';

export interface GenerationWindow { from: string; to: string }
export interface GenerationConfig extends GenerationWindow {
  name: string;
  description: string;
  platform: string;
  agentKey: string;
  limit: number;
  requestId: string;
}

export interface GenerationSummary {
  version: 1;
  sourceTraces: number;
  retainedTraces: number;
  candidateCount: number;
  duplicateCount: number;
  sampledOutCount: number | null;
  exclusions: { code: string; traceCount: number; turnCount: number }[];
}

export interface GenerationProgress {
  datasetId: string;
  jobId: string | null;
  status: 'generating' | 'failed' | 'published';
  stage: 'queued' | 'read' | 'dedup' | 'stratify' | 'sample' | 'convert' | 'save' | 'complete' | 'failed';
  stageIndex: number;
  totalStages: number;
  generatedCount: number;
  summary: GenerationSummary | null;
  error: { code: string; message: string; errorId?: string; requestId?: string } | null;
  generationConfig: GenerationConfig | null;
  canCancel: boolean;
  canReturn: boolean;
  canFinish: boolean;
}

export interface GenerationOptions {
  platforms: { id: string; label: string }[];
  agents: { agentKey: string; name: string; traceCount: number }[];
}

export interface DatasetDeletion {
  deletionId: string;
  status: 'deleting' | 'deleted' | 'cleanup_failed';
  error?: { code: string; message: string; errorId?: string; requestId?: string } | null;
}

export function generationWindow(days: 1 | 7 | 30, now = Date.now()): GenerationWindow {
  return { from: new Date(now - days * 86_400_000).toISOString(), to: new Date(now).toISOString() };
}

export function generationRequestId(time = Date.now()): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  for (let byte = 5; byte >= 0; byte--) {
    bytes[byte] = time % 256;
    time = Math.floor(time / 256);
  }
  bytes[6] = 0x70 | (bytes[6] & 0x0f);
  bytes[8] = 0x80 | (bytes[8] & 0x3f);
  const hex = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export function createDatasetGenerationApi(transport: typeof fetch = fetch) {
  const path = (projectId: string) => '/v1/projects/' + encodeURIComponent(projectId) + '/evaluation/datasets';
  const datasetPath = (projectId: string, id: string) => path(projectId) + '/' + encodeURIComponent(id);
  const generation = (projectId: string, id: string) => datasetPath(projectId, id) + '/generation';

  async function read<T>(url: string, signal?: AbortSignal, init?: RequestInit): Promise<T> {
    const response = await requestResponse(transport, url, signal, init);
    const body: unknown = await response.json().catch(() => undefined);
    if (!body || typeof body !== 'object') throw createUiError("web.errors.datasetGeneration.apiResponseError", "WEB_API_RESPONSE_ERROR");
    return body as T;
  }

  async function remove(url: string, method: 'POST' | 'DELETE', signal?: AbortSignal, revision?: string): Promise<DatasetDeletion | undefined> {
    const response = await requestResponse(transport, url, signal, { method, ...(revision && { headers: { 'If-Match': '"' + revision + '"' } }) });
    if (response.status === 204) return;
    const result: unknown = await response.json().catch(() => undefined);
    if (method === 'DELETE' && response.status === 200 && result && typeof result === 'object' && 'success' in result && result.success === true) return;
    if (!result || typeof result !== 'object' || !('deletionId' in result) || typeof result.deletionId !== 'string' ||
        !('status' in result) || !['deleting', 'deleted', 'cleanup_failed'].includes(String(result.status))) {
      throw createUiError("web.errors.datasetGeneration.apiResponseError.2", "WEB_API_RESPONSE_ERROR");
    }
    return result as DatasetDeletion;
  }

  return {
    options(projectId: string, window: GenerationWindow, platform?: string, signal?: AbortSignal) {
      const query = new URLSearchParams({ ...window, ...(platform ? { platform } : {}) });
      return read<GenerationOptions>(path(projectId) + '/generation-options?' + query, signal);
    },
    start(projectId: string, config: GenerationConfig, signal?: AbortSignal) {
      return read<{ datasetId: string; jobId: string }>(path(projectId) + '/trace-generation', signal, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(config),
      });
    },
    progress(projectId: string, id: string, signal?: AbortSignal) {
      return read<GenerationProgress>(generation(projectId, id), signal);
    },
    async releaseSummary(projectId: string, id: string, signal?: AbortSignal) {
      await requestResponse(transport, generation(projectId, id), signal, { method: 'DELETE' });
    },
    cancel(projectId: string, id: string, signal?: AbortSignal) {
      return remove(generation(projectId, id) + '/cancel', 'POST', signal);
    },
    deleteDataset(projectId: string, id: string, signal?: AbortSignal, revision?: string) {
      return remove(datasetPath(projectId, id), 'DELETE', signal, revision);
    },
    deletion(projectId: string, id: string, signal?: AbortSignal) {
      return read<DatasetDeletion>(path(projectId) + '/deletions/' + encodeURIComponent(id), signal);
    },
  };
}
