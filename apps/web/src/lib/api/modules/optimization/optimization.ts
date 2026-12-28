import type { SourcePointRef, VerificationMode, VerificationSettings } from './skill-candidates';
import { createUiError } from '../../../../i18n/client-message';
import { ApiRequestError, type ApiError } from '../../../shared/errors/api-request';

export interface SkillRevision {
  id: string;
  revision: string;
  digest: string;
}

export function createCandidateRequestKey() {
  const bytes = globalThis.crypto?.getRandomValues(new Uint8Array(16));
  if (!bytes) throw createUiError('optimization.skillOptimization.yourBrowserCannotGenerateASubmissionId', 'WEB_CANDIDATE_KEY_UNAVAILABLE');
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

export type ExternalVerificationResult = 'passed' | 'failed';
export type ExternalSkillVerification =
  | { status: 'pending' }
  | { status: ExternalVerificationResult; verifiedAt: string; verifiedBy: string; note?: string };

export const verificationStatusLabel = {
  pending: 'optimization.skillCandidateRecords.externalVerificationPending',
  passed: 'optimization.skillCandidateRecords.externalVerificationPassed',
  failed: 'optimization.skillCandidateRecords.externalVerificationFailed',
} as const;

export interface SkillVersionSummary {
  version: number;
  createdAt: string;
  semanticVersion?: string | null;
  changeLog?: string;
  externalVerification?: ExternalSkillVerification;
  optimizationVerification?: VerificationMode;
}

export interface SkillLibraryFilters {
  search?: string;
  category?: string;
  source?: 'all' | 'uploaded' | 'generated';
  page?: number;
  pageSize?: number;
}

export interface SkillVersionStatistics extends SkillVersionSummary {
  author?: string | null;
  usage: { calls7d: number; agents: number; successRate: number | null; p95Latency: number | null };
  trend: number[];
  executions: {
    id: string; taskId?: string | null; time: string; agent?: string | null; agentId?: string | null;
    status: 'success' | 'failure'; latency?: number | null; input?: string | null; output?: string | null; traceId?: string | null;
  }[];
}

export interface OptimizationSkill {
  name: string;
  description: string;
  category?: string;
  sourceOwner?: string | null;
  tags?: string[];
  visibility?: string;
  author?: string | null;
  updatedAt?: string;
  activeVersion: number;
  canManage?: boolean;
  isUploaded?: boolean;
  versions: SkillVersionSummary[];
}

export interface SkillFileMetadata { path: string; size: number; executable: boolean }

export interface SkillVersionFiles {
  name?: string;
  activeVersion?: number;
  version?: number;
  fileContents?: Record<string, string>;
  skill: SkillRevision;
  content: string;
  files: string[];
}

export type SkillFile = { size: number } & (
  | { isText: true; content: string; truncated: boolean }
  | { isText: false }
);

export type TeamPlan = {
  id: string; name: string; version: number; updatedAt: string; skill: SkillRevision;
  selection: { findings: number[]; constraints?: string };
};

export function createOptimizationClient(transport: typeof fetch = fetch) {
  async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    let response: Response;
    try {
      response = await transport(path, { ...init, credentials: 'same-origin', cache: 'no-store' });
    } catch (error) {
      if (init.signal?.aborted) throw error;
      throw createUiError("web.errors.optimization.networkUnavailable", "WEB_NETWORK_UNAVAILABLE");
    }
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const details = body as Partial<ApiError> | undefined;
      if (typeof details?.code === 'string' && typeof details.error_id === 'string' &&
          typeof details.request_id === 'string' && typeof details.message === 'string' &&
          typeof details.retryable === 'boolean') {
        throw ApiRequestError.fromResponse(response.status, details as ApiError, init.signal);
      }
      throw createUiError("web.errors.optimization.apiResponseError", "WEB_API_RESPONSE_ERROR", { status: response.status });
    }
    if (!body || typeof body !== 'object') throw createUiError("web.errors.optimization.apiResponseError.3", "WEB_API_RESPONSE_ERROR");
    return body as T;
  }

  const base = (projectId: string) => `/v1/projects/${encodeURIComponent(projectId)}/optimization`;
  const versionPath = (projectId: string, name: string, version: number) =>
    `${base(projectId)}/skills/${encodeURIComponent(name)}/versions/${version}`;

  return {
    listSkills(projectId: string, signal?: AbortSignal, cursor?: string, filters: SkillLibraryFilters = {}) {
      const query = new URLSearchParams();
      if (cursor) query.set('cursor', cursor);
      for (const [key, value] of Object.entries(filters)) if (value !== undefined && value !== '') query.set(key, String(value));
      return request<{ items: OptimizationSkill[]; nextCursor?: string; total?: number; page?: number; pageSize?: number; pages?: number }>(
        base(projectId) + '/skills' + (query.size ? '?' + query : ''), { signal },
      );
    },
    getVersion(projectId: string, name: string, version: number, signal?: AbortSignal, includeFiles = false) {
      return request<SkillVersionFiles>(versionPath(projectId, name, version) + (includeFiles ? '?includeFiles=true' : ''), { signal });
    },
    listVersionStatistics(projectId: string, name: string, signal?: AbortSignal) {
      return request<{ versions: SkillVersionStatistics[] }>(
        `${base(projectId)}/skills/${encodeURIComponent(name)}/versions`, { signal },
      );
    },
    async getFile(projectId: string, name: string, version: number, path: string, signal?: AbortSignal, sourceOwner?: string | null) {
      if (/[\\\u0000-\u001f\u007f]/.test(path) || path.split('/').some(part => !part || part === '.' || part === '..')) {
        throw createUiError("web.errors.optimization.invalidFilePath", "WEB_INVALID_FILE_PATH");
      }
      const query = sourceOwner === undefined ? '' : '?' + new URLSearchParams({ sourceOwner: sourceOwner ?? '' });
      return request<SkillFile>(versionPath(projectId, name, version) + '/files/' + encodeURIComponent(path) + query, { signal });
    },
    proposeFromExperiments(projectId: string, skill: SkillRevision, sourcePoints: SourcePointRef[],
      key: string, constraints?: string, signal?: AbortSignal, verificationMode?: VerificationMode) {
      return request<{ id: string }>(base(projectId) + '/candidates', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify({ skill, sourcePoints, constraints, verificationMode }), signal,
      });
    },
    verifySources(projectId: string, id: string, settings: VerificationSettings, key: string,
      files?: Record<string, string>, signal?: AbortSignal) {
      return request<{ id: string }>(base(projectId) + '/candidates/' + encodeURIComponent(id) + '/retests', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify({ plan: { ...settings, mode: 'source_experiments' }, files }), signal,
      });
    },
    listTeamPlans(projectId: string, diagnosisId: string, signal?: AbortSignal) {
      return request<{ plans: TeamPlan[] }>(base(projectId) + '/team-plans?' + new URLSearchParams({ diagnosisId }), { signal });
    },
    saveTeamPlan(projectId: string, diagnosisId: string, skill: SkillRevision, selection: TeamPlan['selection'], signal?: AbortSignal) {
      return request<{ id: string }>(base(projectId) + '/team-plans', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ diagnosisId, skill, selection }), signal,
      });
    },
    proposeCandidate(projectId: string, diagnosisId: string, skill: SkillRevision, key: string,
      selection?: { findings: number[]; constraints?: string }, signal?: AbortSignal) {
      return request<{ id: string }>(base(projectId) + '/candidates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify({ diagnosisId, skill, ...(selection && { selection }) }),
        signal,
      });
    },
  };
}
