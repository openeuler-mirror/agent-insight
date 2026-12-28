import type { DiagnosisRunCapabilities } from '../../../../../../../packages/core/diagnosis/interfaces/diagnosis-service';
import { createUiError } from '../../../../i18n/client-message';
import { ApiRequestError, type ApiError } from '../../../shared/errors/api-request';
import type { DiagnosisContextSnapshot, DiagnosisSourceRef } from '../../../../../../../packages/core/diagnosis/interfaces/diagnosis-service';
import type { ExecutionDiagnosisReport, DebugProgress } from './execution-diagnosis';
import type { TraceDiagnosisMetadata } from '../../../../../../../packages/core/diagnosis/interfaces/trace-diagnosis-run-service';
import { requestResponse } from '../../shared/json-request';

export type { Artifacts, Candidate, Finding, TraceEvent, TraceDiagnosisMetadata } from '../../../../../../../packages/core/diagnosis/interfaces/trace-diagnosis-run-service';

interface AssetRef { id: string; revision: string; digest: string; sizeBytes?: number }
export interface DiagnosisEvidence { kind?: string; artifact: AssetRef; traceId?: string }
export interface DiagnosisSkillBaseline { name: string; version: number; digest?: string }
export interface DiagnosisRun {
  capabilities?: DiagnosisRunCapabilities;
  protocol?: import('../../../../../../../packages/core/diagnosis/interfaces/diagnosis-plugin-service').DiagnosisRunProtocol;
  diagnosisDetails?: TraceDiagnosisMetadata;
  id: string;
  canResumeRootCause?: boolean;
  resumedFromRunId?: string;
  createdAt?: string;
  state: 'queued' | 'running' | 'completed' | 'failed' | 'stopping' | 'cancelled';
  analyzer?: { key: string; version: string };
  evidence?: DiagnosisEvidence[];
  report?: AssetRef;
  debugReport?: ExecutionDiagnosisReport;
  debugProgress?: DebugProgress;
  source?: DiagnosisSourceRef;
  contexts?: readonly DiagnosisContextSnapshot[];
  progress?: { module: 'evaluation' | 'trace' | 'benchmark' | 'report'; state: 'running' | 'completed' | 'failed'; updatedAt?: string }[];
  skills?: DiagnosisSkillBaseline[];
  findings?: { code: string; explanation: string; correctionGuidance?: string; evidence: DiagnosisEvidence[]; skill?: DiagnosisSkillBaseline }[];
  failure?: ApiError;
}

function isApiError(value: unknown): value is ApiError {
  const error = value as Partial<ApiError> | null | undefined;
  return typeof error?.code === 'string' && typeof error.error_id === 'string' &&
    typeof error.request_id === 'string' && typeof error.message === 'string' && typeof error.retryable === 'boolean';
}

export function createDiagnosisClient(transport: typeof fetch = fetch) {
  const projectPath = (id: string) => `/v1/projects/${encodeURIComponent(id)}`;
  const runPath = (id: string) => `${projectPath(id)}/diagnosis/runs`;
  async function request<T extends object>(path: string, init: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await transport(path, { ...init, credentials: 'same-origin', cache: 'no-store' });
    } catch (error) {
      if (init.signal?.aborted) throw error;
      throw createUiError("web.errors.diagnosis.networkUnavailable", "WEB_NETWORK_UNAVAILABLE");
    }
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      if (isApiError(body)) throw ApiRequestError.fromResponse(response.status, body, init.signal);
      const error = createUiError("web.errors.diagnosis.apiResponseError", "WEB_API_RESPONSE_ERROR", { status: response.status });
      throw Object.assign(error, { status: response.status });
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw createUiError("web.errors.diagnosis.apiResponseError.3", "WEB_API_RESPONSE_ERROR");
    }
    return body as T;
  }

  function post<T extends object>(path: string, data: object, key: string, signal?: AbortSignal) {
    return request<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(data), signal });
  }
  async function start(projectId: string, data: object, key: string, signal?: AbortSignal) {
    const run = await post<{ id: string }>(runPath(projectId), data, key, signal);
    if (!run.id || typeof run.id !== 'string') throw createUiError('web.errors.diagnosis.apiResponseError.5', 'WEB_API_RESPONSE_ERROR');
    return run;
  }
  return {
    start(projectId: string, executionId: string, anchors: number[], key: string, signal?: AbortSignal) {
      return start(projectId, { executionId, options: { anchors } }, key, signal);
    },
    async startForTrace(projectId: string, traceId: string, revision: string, key: string, signal?: AbortSignal) {
      const snapshotPath = `${projectPath(projectId)}/observation/traces/${encodeURIComponent(traceId)}/snapshots`;
      const snapshot = await post<{ traceId: string; revision: string; artifact: AssetRef }>(snapshotPath, { revision }, key, signal);
      if (snapshot.traceId !== traceId || snapshot.revision !== revision ||
          !snapshot.artifact?.id || !snapshot.artifact.revision || !snapshot.artifact.digest)
        throw createUiError('web.errors.diagnosis.diagnosisEvidenceMismatch', 'WEB_DIAGNOSIS_EVIDENCE_MISMATCH');
      const { id, revision: artifactRevision, digest } = snapshot.artifact;
      return start(projectId, { protocolVersion: 1, executionId: traceId, evidence: [{ traceId, artifact: { id, revision: artifactRevision, digest } }] }, key, signal);
    },
    async getRun(projectId: string, diagnosisId: string, signal?: AbortSignal) {
      const run = await request<DiagnosisRun>(`${runPath(projectId)}/${encodeURIComponent(diagnosisId)}`, { signal });
      if (run.id !== diagnosisId) throw createUiError('web.errors.diagnosis.apiResponseError.3', 'WEB_API_RESPONSE_ERROR');
      return run;
    },
    async list(projectId: string, executionId?: string, signal?: AbortSignal) {
      const items: DiagnosisRun[] = [], seen = new Set<string>();
      let cursor: string | undefined;
      do {
        const query = new URLSearchParams({ limit: '100' });
        if (executionId) query.set('executionId', executionId);
        if (cursor) query.set('cursor', cursor);
        const page = await request<{ items: DiagnosisRun[]; nextCursor?: string }>(runPath(projectId) + '?' + query, { signal });
        if (!Array.isArray(page.items) || page.nextCursor !== undefined && typeof page.nextCursor !== 'string')
          throw createUiError('web.errors.diagnosis.apiResponseError.3', 'WEB_API_RESPONSE_ERROR');
        items.push(...page.items); cursor = page.nextCursor;
        if (cursor && seen.has(cursor)) throw createUiError('web.errors.diagnosis.apiResponseError.3', 'WEB_API_RESPONSE_ERROR');
        if (cursor) seen.add(cursor);
      } while (cursor);
      return items;
    },
    remove(projectId: string, ids: string[], signal?: AbortSignal) {
      return request<{ deletedIds: string[] }>(runPath(projectId), { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }), signal });
    },
    resume(projectId: string, id: string, key: string, signal?: AbortSignal) {
      return post<{ id: string }>(runPath(projectId) + '/' + encodeURIComponent(id) + '/resume', {}, key, signal);
    },
    stop(projectId: string, id: string, signal?: AbortSignal) {
      return request<DiagnosisRun>(runPath(projectId) + '/' + encodeURIComponent(id) + '/stop', { method: 'POST', signal });
    },
    async artifact<T>(projectId: string, id: string, key: string, signal?: AbortSignal) {
      const response = await requestResponse(transport, runPath(projectId) + '/' + encodeURIComponent(id) + '/artifacts/' + encodeURIComponent(key), signal);
      return response.json().catch(error => {
        if (signal?.aborted) throw error;
        throw createUiError('web.errors.diagnosis.apiResponseError.3', 'WEB_API_RESPONSE_ERROR');
      }) as Promise<T>;
    },
  };
}
