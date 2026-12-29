import { createUiError } from '../../../../i18n/client-message';
import { requestJson, requestResponse } from '../../shared/json-request';
import type { ApiError } from '../../../shared/errors/api-request';
import { isDraftVerification, type OptimizationDraftVerification } from '../../../modules/optimization/draft-verification';

export type SkillCandidateStatus = 'optimizing' | 'pending_retest' | 'retesting' | 'retest_passed' | 'retest_failed' | 'manual_verified' |
  'retest_cancelled' | 'published' | 'abandoned' | 'optimization_failed' | 'optimization_cancelled';
export type VerificationMode = 'manual' | 'platform';

export type SourcePointRef = { diagnosisId: string; findingIndex: number };

export interface SourceFinding {
  team?: { member: string; traceId: string; spanId: string; executionSpanId?: string; subjectId?: string;
    rootTraceId?: string; revision?: string; caseCount?: number };
  experimentId?: string;
  diagnosisId?: string;
  findingIndex?: number;
  traceIds?: string[];
  basis?: string;
  reviewedAt?: string;
  traceSource?: 'existing' | 'generate';
  id: string;
  title: string;
  caseIds: string[];
  change: string;
  category: string;
  experimentName?: string;
  digest: string;
}
export interface TraceVerificationTarget {
  sourceExperimentId: string;
  agent: string;
  executionTarget: string;
  model?: string;
  agentTimeoutSeconds: number;
}
export interface VerificationSettings {
  sources: string[];
  traceTargets?: TraceVerificationTarget[];
  maxRounds: number;
  scoreThreshold?: number;
  goal: number;
  early: boolean;
  patience: number;
  protect: boolean;
}
export interface VerificationScore {
  failedCaseIds?: string[];
  protectedDrops?: number;
  total: number;
  initial: number;
  passed: number;
  regressed: number;
  improved: number;
}
export interface VerificationRound extends VerificationScore {
  summary: string;
  round: number;
  experiments: (VerificationScore & { sourceExperimentId: string; experimentId: string; protectedCaseIds?: string[] })[];
}
export interface ExperimentOptimization {
  points: SourceFinding[];
  settings?: VerificationSettings;
  rounds: VerificationRound[];
  bestRound?: number;
  stop?: 'limit' | 'goal' | 'stalled';
  current?: { round: number; ids: string[] };
}

export interface SkillCandidate {
  workflow?: ExperimentOptimization;
  verificationMode?: VerificationMode;
  manuallyVerifiedAt?: string;
  canConfirmManually?: boolean;
  canRetryVerification?: boolean;
  id: string;
  baseVersion: number;
  createdAt?: string;
  candidateVersionLabel: string;
  status: SkillCandidateStatus;
  summary: string;
  sourceDiagnosisId?: string;
  verification?: OptimizationDraftVerification;
  sourceExperimentId?: string | null;
  retestExperimentId?: string | null;
  retest?: CandidateRetest;
  publishedVersion?: number | null;
  hasRetestableSource: boolean;
  requiresTeamRetest?: boolean;
  diff?: { path: string; before?: string | null; after?: string | null }[];
  error?: ApiError;
}

export interface CandidateRetest {
  blockingIssues?: { path: string; summary: string }[];
  rulesRegressed?: boolean;
  experimentId: string | null;
  sourceScore: number;
  candidateScore: number;
  passed: boolean;
}

function isRetestOutcome(value: unknown): value is CandidateRetest {
  const outcome = value as Partial<CandidateRetest> | null | undefined;
  return Boolean(outcome && (typeof outcome.experimentId === 'string' || outcome.experimentId === null) &&
    (outcome.blockingIssues === undefined || Array.isArray(outcome.blockingIssues) &&
      outcome.blockingIssues.every(item => typeof item?.path === 'string' && typeof item?.summary === 'string')) &&
    (outcome.rulesRegressed === undefined || typeof outcome.rulesRegressed === 'boolean') &&
    typeof outcome.passed === 'boolean' && typeof outcome.sourceScore === 'number' && Number.isFinite(outcome.sourceScore) &&
    typeof outcome.candidateScore === 'number' && Number.isFinite(outcome.candidateScore));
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
    async diagnosisPoints(projectId: string, name: string, version: number, signal?: AbortSignal): Promise<SourceFinding[]> {
      const query = new URLSearchParams({ version: String(version), diagnosisPoints: 'true' });
      const points: SourceFinding[] = [];
      const seen = new Set<string>();
      for (;;) {
        const page = await requestJson(transport, path(projectId, name) + '?' + query, signal) as
          { points?: SourceFinding[]; nextCursor?: string } | null;
        if (!Array.isArray(page?.points) || page.points.some(p => !p?.diagnosisId || !Number.isInteger(p.findingIndex) ||
          p.findingIndex! < 0 || p.category !== 'diagnosis' || !Array.isArray(p.caseIds))) throw responseError();
        points.push(...page.points);
        if (!page.nextCursor) return points;
        if (seen.has(page.nextCursor)) throw responseError();
        seen.add(page.nextCursor);
        query.set('cursor', page.nextCursor);
      }
    },
    async list(projectId: string, name: string, version: number, filter: { diagnosisId?: string } = {},
      signal?: AbortSignal): Promise<SkillCandidate[]> {
      const { diagnosisId } = filter;
      const query = new URLSearchParams({ version: String(version), ...(diagnosisId && { diagnosisId }) });
      const body = await requestJson(transport, path(projectId, name) + '?' + query, signal) as { records?: SkillCandidate[] } | null;
      if (!Array.isArray(body?.records) || body.records.some(record => typeof record?.id !== 'string' ||
          record.baseVersion !== version || typeof record.hasRetestableSource !== 'boolean' ||
          (record.createdAt !== undefined && (typeof record.createdAt !== 'string' || !Number.isFinite(Date.parse(record.createdAt)))) ||
          (record.sourceDiagnosisId !== undefined && (typeof record.sourceDiagnosisId !== 'string' || !record.sourceDiagnosisId.trim())) ||
          (record.verification !== undefined && !isDraftVerification(record.verification)) ||
          (record.retest !== undefined && !isRetestOutcome(record.retest)))) throw responseError();
      return body.records;
    },
    async download(projectId: string, name: string, version: number,
      source: { candidateId: string }, signal?: AbortSignal) {
      const query = new URLSearchParams({ version: String(version), downloadCandidate: source.candidateId });
      const response = await requestResponse(transport, path(projectId, name) + '?' + query, signal);
      if (!response.headers.get('Content-Type')?.toLowerCase().startsWith('application/zip')) throw responseError();
      return response.blob();
    },
    async retest(projectId: string, name: string, recordId: string, signal?: AbortSignal): Promise<CandidateRetest> {
      const result = await post(projectId, name, recordId, 'retest', {}, signal);
      if (!isRetestOutcome(result)) throw responseError();
      return result;
    },
    async confirmManual(projectId: string, name: string, recordId: string, signal?: AbortSignal): Promise<SkillCandidate> {
      const body = await post(projectId, name, recordId, 'confirm-manual', { confirmed: true }, signal) as { record?: SkillCandidate } | null;
      const record = body?.record;
      if (record?.id !== recordId || record.status !== 'manual_verified' || record.verificationMode !== 'manual') throw responseError();
      return record;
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
