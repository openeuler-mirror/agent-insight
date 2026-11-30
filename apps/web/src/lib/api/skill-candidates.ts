import { createUiError } from '../../i18n/client-message';
import { requestJson, requestResponse } from './json-request';
import type { ApiError } from './observation';

export type SkillCandidateStatus = 'optimizing' | 'pending_retest' | 'retesting' | 'retest_passed' | 'retest_failed' |
  'retest_cancelled' | 'published' | 'abandoned' | 'optimization_failed' | 'optimization_cancelled';

export interface SkillCandidate {
  id: string;
  baseVersion: number;
  candidateVersionLabel: string;
  status: SkillCandidateStatus;
  summary: string;
  sourceExperimentId?: string | null;
  retestExperimentId?: string | null;
  publishedVersion?: number | null;
  hasRetestableSource: boolean;
  diff?: { path: string; before?: string | null; after?: string | null }[];
  error?: ApiError;
}

export interface CandidateRetest {
  experimentId: string | null;
  sourceScore: number;
  candidateScore: number;
  passed: boolean;
}

function segment(value: string) {
  if (!value || value === '.' || value === '..') throw createUiError("web.errors.skillCandidates.invalidCandidateRef", "WEB_INVALID_CANDIDATE_REF");
  return encodeURIComponent(value);
}

export function createSkillCandidateClient(transport: typeof fetch = fetch) {
  const path = (projectId: string, name: string) =>
    `/v1/projects/${encodeURIComponent(projectId)}/optimization/skill-workbench/skills/${segment(name)}/optimizations`;
  const responseError = () => createUiError("web.errors.skillCandidates.apiResponseError", "WEB_API_RESPONSE_ERROR");

  async function post(projectId: string, name: string, recordId: string, action: string, data: object, signal?: AbortSignal) {
    const response = await requestResponse(transport, path(projectId, name) + '/' + segment(recordId) + '/' + action, signal, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    });
    return response.json().catch(() => null);
  }

  return {
    async list(projectId: string, name: string, version: number, sessionId?: string, signal?: AbortSignal): Promise<SkillCandidate[]> {
      const query = new URLSearchParams({ version: String(version), ...(sessionId && { sessionId }) });
      const body = await requestJson(transport, path(projectId, name) + '?' + query, signal) as { records?: SkillCandidate[] } | null;
      if (!Array.isArray(body?.records) || body.records.some(record => typeof record?.id !== 'string' ||
          record.baseVersion !== version || typeof record.hasRetestableSource !== 'boolean')) throw responseError();
      return body.records;
    },
    async retest(projectId: string, name: string, recordId: string, signal?: AbortSignal): Promise<CandidateRetest> {
      const result = await post(projectId, name, recordId, 'retest', {}, signal) as Partial<CandidateRetest> | null;
      if (!result || (typeof result.experimentId !== 'string' && result.experimentId !== null) ||
          typeof result.passed !== 'boolean' || typeof result.sourceScore !== 'number' ||
          typeof result.candidateScore !== 'number') throw responseError();
      return result as CandidateRetest;
    },
    async publish(projectId: string, name: string, recordId: string, signal?: AbortSignal): Promise<number> {
      const body = await post(projectId, name, recordId, 'publish',
        { confirmed: true, verificationMode: 'external', activate: false }, signal) as { version?: { version?: number } } | null;
      const version = body?.version?.version;
      if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) throw responseError();
      return version;
    },
    async abandon(projectId: string, name: string, recordId: string, signal?: AbortSignal): Promise<void> {
      const body = await post(projectId, name, recordId, 'abandon', {}, signal) as { record?: SkillCandidate } | null;
      if (body?.record?.id !== recordId || body.record.status !== 'abandoned') throw responseError();
    },
  };
}
