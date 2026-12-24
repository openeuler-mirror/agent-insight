import { createUiError } from '../../../../i18n/client-message';
import { requestJson, requestResponse } from '../../shared/json-request';
import type { ApiError } from '../../../shared/errors/api-request';

export interface DebugDraft {
  query: string;
  mode: 'batch' | 'grayscale';
  skillName?: string;
  skillVersion?: number;
  tagSkill?: string;
}

export interface DebugOutput {
  output: string;
  timeCost?: string;
  tokenUsage?: number;
  sessionId?: string;
  executionId?: string;
  traceId?: string;
}

export type DebugJob =
  | { status: 'queued' | 'running' }
  | ({ status: 'completed' } & DebugOutput)
  | { status: 'failed'; error: ApiError };

export interface DebugHistoryDraft {
  skillName?: string;
  versionA: number | null;
  versionB: number | null;
  query: string;
  temperature?: number;
  results: (DebugOutput & { jobId: string; side: 'a' | 'b' })[];
}

export interface DebugHistoryEntry extends DebugHistoryDraft {
  id: string;
  createdAt: string;
}

export interface DebugHistory {
  items: DebugHistoryEntry[];
  nextCursor?: string;
}

export interface SkillDiagnosis {
  mode: 'llm' | 'fallback';
  problem: string;
  suggestion: string;
  modelLabel?: string | null;
  errorMessage?: string | null;
  warningCode?: string;
}

const invalid = () => createUiError("web.errors.debugWorkbench.apiResponseError", "WEB_API_RESPONSE_ERROR");

export function createDebugWorkbenchApi(transport: typeof fetch = fetch) {
  const scoped = (projectId: string) => '/v1/projects/' + encodeURIComponent(projectId) + '/diagnosis';
  async function submit(path: string, input: unknown, key: string, signal?: AbortSignal) {
    const response = await requestResponse(transport, path, signal, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify(input),
    });
    return response.json().catch(() => undefined);
  }
  return {
    async start(projectId: string, draft: DebugDraft, key: string, signal?: AbortSignal) {
      const data = await submit(scoped(projectId) + '/execute', draft, key, signal);
      if (typeof data?.jobId !== 'string' || !data.jobId) throw invalid();
      return data.jobId as string;
    },
    async job(projectId: string, jobId: string, signal?: AbortSignal): Promise<DebugJob> {
      const data = await requestJson(transport, scoped(projectId) + '/execute/' + encodeURIComponent(jobId), signal) as DebugJob | undefined;
      if (data?.status === 'queued' || data?.status === 'running') return data;
      if (data?.status === 'completed' && typeof data.output === 'string') return data;
      if (data?.status === 'failed' && typeof data.error?.code === 'string' && typeof data.error.message === 'string') return data;
      throw invalid();
    },
    async history(projectId: string, skillName?: string, cursor?: string, signal?: AbortSignal) {
      const params = new URLSearchParams();
      if (skillName) params.set('skillName', skillName);
      if (cursor) params.set('cursor', cursor);
      const data = await requestJson(transport, scoped(projectId) + '/history' + (params.size ? '?' + params : ''), signal) as DebugHistory | undefined;
      if (!Array.isArray(data?.items)) throw invalid();
      return data;
    },
    async saveHistory(projectId: string, draft: DebugHistoryDraft, key: string, signal?: AbortSignal) {
      const data = await submit(scoped(projectId) + '/history', draft, key, signal) as DebugHistoryEntry | undefined;
      if (typeof data?.id !== 'string' || !Array.isArray(data.results)) throw invalid();
      return data;
    },
    async deleteHistory(projectId: string, id: string, signal?: AbortSignal) {
      await requestResponse(transport, scoped(projectId) + '/history/' + encodeURIComponent(id), signal, { method: 'DELETE' });
    },
    async diagnoseSkill(projectId: string, skillName: string, version: number, key: string, signal?: AbortSignal) {
      const path = scoped(projectId) + '/skill-library/' + encodeURIComponent(skillName) + '/analysis-diagnosis';
      const data = await submit(path, { version }, key, signal) as { diagnosis?: SkillDiagnosis } | undefined;
      if (typeof data?.diagnosis?.problem !== 'string' || typeof data.diagnosis.suggestion !== 'string') throw invalid();
      return data.diagnosis;
    },
  };
}
