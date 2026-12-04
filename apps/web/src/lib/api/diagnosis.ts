import { createUiError } from '../../i18n/client-message';
import { ApiRequestError, type ApiError } from '../errors/api-request';
import type { CaseDiagnosisPreview } from './case-diagnosis';
import type { AgentDebugReport, DebugProgress } from './agent-debug';

interface AssetRef {
  id: string;
  revision: string;
  digest: string;
}

export interface DiagnosisEvidence {
  artifact: AssetRef;
  traceId?: string;
}

export interface DiagnosisSkillBaseline {
  name: string;
  version: number;
  digest?: string;
}

export interface DiagnosisRun {
  id: string;
  createdAt?: string;
  state: 'queued' | 'running' | 'completed' | 'failed';
  analyzer?: { key: string; version: string };
  evidence?: DiagnosisEvidence[];
  report?: AssetRef;
  debugReport?: AgentDebugReport;
  debugProgress?: DebugProgress;
  caseSnapshot?: CaseDiagnosisPreview['snapshot'] & { experimentId: string; caseId: string; inputHash: string };
  progress?: { module: 'evaluation' | 'trace' | 'benchmark' | 'report'; state: 'running' | 'completed' | 'failed'; updatedAt?: string }[];
  skills?: DiagnosisSkillBaseline[];
  findings?: { code: string; explanation: string; evidence: DiagnosisEvidence[]; skill?: DiagnosisSkillBaseline }[];
  failure?: ApiError;
}

function isApiError(value: unknown): value is ApiError {
  const error = value as Partial<ApiError> | null | undefined;
  return typeof error?.code === 'string' && typeof error.error_id === 'string' &&
    typeof error.request_id === 'string' && typeof error.message === 'string' && typeof error.retryable === 'boolean';
}

export function createDiagnosisClient(transport: typeof fetch = fetch) {
  const projectPath = (projectId: string) => `/v1/projects/${encodeURIComponent(projectId)}`;
  const runPath = (projectId: string) => `${projectPath(projectId)}/diagnosis/runs`;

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
      if (isApiError(body)) throw new ApiRequestError(response.status, body);
      const error = createUiError("web.errors.diagnosis.apiResponseError", "WEB_API_RESPONSE_ERROR", { status: response.status });
      throw Object.assign(error, { status: response.status });
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw createUiError("web.errors.diagnosis.apiResponseError.3", "WEB_API_RESPONSE_ERROR");
    }
    return body as T;
  }

  function post<T extends object>(path: string, data: object, key: string, signal?: AbortSignal) {
    return request<T>(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify(data), signal,
    });
  }

  return {
    async startForTrace(projectId: string, traceId: string, revision: string, key: string, signal?: AbortSignal) {
      const snapshotPath = `${projectPath(projectId)}/observation/traces/${encodeURIComponent(traceId)}/snapshots`;
      const snapshot = await post<{ traceId: string; revision: string; artifact: AssetRef }>(snapshotPath, { revision }, key, signal);
      if (snapshot.traceId !== traceId || snapshot.revision !== revision ||
          !snapshot.artifact?.id || !snapshot.artifact.revision || !snapshot.artifact.digest) {
        throw createUiError("web.errors.diagnosis.diagnosisEvidenceMismatch", "WEB_DIAGNOSIS_EVIDENCE_MISMATCH");
      }
      const { id, revision: artifactRevision, digest } = snapshot.artifact;
      const run = await post<{ id: string }>(runPath(projectId), {
        evidence: [{ traceId, artifact: { id, revision: artifactRevision, digest } }],
      }, key, signal);
      if (!run.id || typeof run.id !== 'string') throw createUiError("web.errors.diagnosis.apiResponseError.5", "WEB_API_RESPONSE_ERROR");
      return run;
    },
    async getRun(projectId: string, diagnosisId: string, signal?: AbortSignal) {
      const run = await request<DiagnosisRun>(`${runPath(projectId)}/${encodeURIComponent(diagnosisId)}`, { signal });
      if (run.id !== diagnosisId) throw createUiError('web.errors.diagnosis.apiResponseError.3', 'WEB_API_RESPONSE_ERROR');
      return run;
    },
  };
}
