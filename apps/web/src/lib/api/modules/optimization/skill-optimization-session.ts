import { createUiError } from '../../../../i18n/client-message';
import { readServerEvents } from '../../shared/event-stream';
import { requestResponse } from '../../shared/json-request';
import { ApiRequestError, type ApiError } from '../../../shared/errors/api-request';

export const skillOptimizationFeedbackLimit = 8192;

// Workbench repair sessions expose read-only history and a retestable candidate.
export function isRepairSession(id: string) {
  return id.startsWith('wb-native-repair-') || id.startsWith('workbench-mock-repair-');
}

export interface OptimizationSessionSummary {
  id: string;
  title: string;
  skillName: string;
  baseVersion: number;
  updatedAt: string;
}

export interface OptimizationDraft {
  summary: string;
  files: Record<string, string>;
  resolvedIssueIds?: string[];
  appliedPlanItemIds?: string[];
}

export interface OptimizationDraftVerification {
  restoredPaths: string[];
  missingReferences: string[];
  blockingFindings: number;
}

export interface GeneratedOptimizationDraft extends OptimizationDraft {
  verification?: OptimizationDraftVerification;
}

export function isDraftVerification(value: unknown): value is OptimizationDraftVerification {
  const verification = value as Partial<OptimizationDraftVerification> | null;
  return Boolean(verification && typeof verification.blockingFindings === 'number' &&
    Number.isSafeInteger(verification.blockingFindings) && verification.blockingFindings >= 0 &&
    Array.isArray(verification.restoredPaths) && verification.restoredPaths.every(path => typeof path === 'string') &&
    Array.isArray(verification.missingReferences) && verification.missingReferences.every(path => typeof path === 'string'));
}

export interface OptimizationIteration extends OptimizationDraft {
  draftNumber: number;
}

export type DiagnosisBehaviorEvent =
  | { kind: 'behavior'; sequence: number; status: 'running' }
  | { kind: 'behavior'; sequence: number; status: 'completed'; result: import('./skill-candidates').CandidateRetest }
  | { kind: 'behavior'; sequence: number; status: 'skipped'; reason: 'no-source' | 'static-check-failed' | 'team-required' }
  | { kind: 'behavior'; sequence: number; status: 'failed'; error: ApiError };

export type DiagnosisRunEvent =
  | { kind: 'tool'; sequence: number; tool: string; path?: string; status: 'completed' | 'error' }
  | { kind: 'files'; sequence: number; files: { path: string; change: 'added' | 'updated' | 'removed' }[] }
  | { kind: 'verification'; sequence: number; verification: OptimizationDraftVerification }
  | DiagnosisBehaviorEvent;

export interface DiagnosisOptimizationRun {
  id: string;
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  events: DiagnosisRunEvent[];
  candidateId?: string;
  error?: ApiError;
}

export interface OptimizationSession extends OptimizationSessionSummary {
  messages: { id: string; role: 'user' | 'agent'; content: string; verification?: OptimizationDraftVerification }[];
  iterations: OptimizationIteration[];
  diagnosisSource?: { id: string; workbenchId: string; constraints?: string; experimentId?: string };
  diagnosisRun?: DiagnosisOptimizationRun;
}

export type PlanItemRoute = 'core' | 'reference' | 'backlog';
export type PlanItemUpdate = {
  route?: PlanItemRoute;
  status?: 'pending' | 'dismissed' | 'deferred';
  conflictResolution?: string;
};
export interface OptimizationPlanItem {
  id: string;
  rank: number;
  title: string;
  rationale?: string;
  conflictNote?: string | null;
  route: PlanItemRoute;
  status: 'pending' | 'dismissed' | 'deferred' | 'conflict' | 'applied';
  targetFile?: string | null;
  sourceFinding?: { index: number; code?: string; evidence?: { traceId?: string; artifact: { id: string } }[] };
}
export interface OptimizationPlan {
  id: string;
  status: 'running' | 'draft' | 'failed' | 'confirmed' | 'applied';
  items: OptimizationPlanItem[];
  error?: ApiError;
}

function pathSegment(value: string) {
  if (!value || value === '.' || value === '..') throw createUiError("web.errors.skillOptimizationSession.invalidSessionId", "WEB_INVALID_SESSION_ID");
  return encodeURIComponent(value);
}

function invalid() {
  return createUiError("web.errors.skillOptimizationSession.apiResponseError", "WEB_API_RESPONSE_ERROR");
}

function draftValue(value: unknown): GeneratedOptimizationDraft {
  const draft = value as GeneratedOptimizationDraft | null;
  if (!draft || typeof draft.summary !== 'string' || !draft.files || Array.isArray(draft.files) ||
      typeof draft.files !== 'object' || !Object.values(draft.files).every(item => typeof item === 'string') ||
      (draft.verification !== undefined && !isDraftVerification(draft.verification))) throw invalid();
  return draft;
}

export function createSkillOptimizationSessionApi(transport: typeof fetch = fetch) {
  const base = (projectId: string) => `/v1/projects/${encodeURIComponent(projectId)}/optimization`;
  const opt = (projectId: string) => base(projectId) + '/skill-opt';
  const sessionPath = (projectId: string, id: string) => opt(projectId) + '/sessions/' + pathSegment(id);

  async function read<T>(path: string, signal?: AbortSignal, init?: RequestInit): Promise<T> {
    const response = await requestResponse(transport, path, signal, init);
    const body: unknown = await response.json().catch(() => null);
    if (!body || typeof body !== 'object') throw invalid();
    return body as T;
  }

  function payload(method: 'POST' | 'PATCH', body: object): RequestInit {
    return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  }

  return {
    list(projectId: string, skillName: string, baseVersion: number, signal?: AbortSignal) {
      const query = new URLSearchParams({ kind: 'opt', skillName, baseVersion: String(baseVersion) });
      return read<{ kind: 'opt'; sessions: OptimizationSessionSummary[] }>(base(projectId) + '/skill-sessions?' + query, signal);
    },
    detail(projectId: string, id: string, signal?: AbortSignal) {
      return read<{ session: OptimizationSession }>(sessionPath(projectId, id), signal);
    },
    create(projectId: string, skillName: string, baseVersion: number, signal?: AbortSignal) {
      return read<{ session: OptimizationSession }>(opt(projectId) + '/sessions', signal, payload('POST', { skillName, baseVersion }));
    },
    rename(projectId: string, id: string, title: string, signal?: AbortSignal) {
      return read<{ session: OptimizationSession }>(sessionPath(projectId, id), signal, payload('PATCH', { title }));
    },
    async remove(projectId: string, id: string, signal?: AbortSignal): Promise<void> {
      const response = await requestResponse(transport, sessionPath(projectId, id), signal, { method: 'DELETE' });
      if (response.status !== 204) throw invalid();
    },
    getPlan(projectId: string, sessionId: string, signal?: AbortSignal) {
      return read<{ plan: OptimizationPlan | null }>(opt(projectId) + '/plan?' + new URLSearchParams({ sessionId }), signal);
    },
    createPlan(projectId: string, sessionId: string, skillName: string, baseVersion: number, signal?: AbortSignal) {
      return read<{ plan: OptimizationPlan | null }>(
        opt(projectId) + '/plan', signal, payload('POST', { sessionId, skillName, baseVersion }),
      );
    },
    updatePlanItem(projectId: string, id: string, input: PlanItemUpdate, signal?: AbortSignal) {
      return read<{ item: OptimizationPlanItem }>(
        opt(projectId) + '/plan/items/' + pathSegment(id), signal, payload('PATCH', input),
      );
    },
    async chat(projectId: string, input: {
      threadId: string; skillName: string; baseVersion: number; userFeedback: string; planId?: string;
    }, onText: (delta: string) => void, signal?: AbortSignal): Promise<GeneratedOptimizationDraft | undefined> {
      const response = await requestResponse(transport, opt(projectId) + '/chat', signal, payload('POST', input));
      const interruption = () => createUiError('web.errors.skill-optimization-session.streamInterrupted', 'WEB_SKILL_OPT_STREAM_INTERRUPTED');
      for await (const event of readServerEvents(response, interruption().message, signal)) {
        let data: { mode?: string; payload?: unknown };
        try {
          data = JSON.parse(event.data);
          if (!data || typeof data !== 'object') throw invalid();
        } catch {
          throw invalid();
        }
        if (data.mode === 'text' && typeof data.payload === 'string') onText(data.payload);
        if (data.mode === 'done') {
          const draft = (data.payload as { draft?: unknown } | undefined)?.draft;
          return draft === undefined ? undefined : draftValue(draft);
        }
        if (data.mode === 'cancelled') throw createUiError("web.errors.skillOptimizationSession.skillOptCancelled", "WEB_SKILL_OPT_CANCELLED");
        if (data.mode === 'error') {
          const error = data.payload as Partial<ApiError> | undefined;
          if (typeof error?.code === 'string' && typeof error.message === 'string' && typeof error.error_id === 'string' &&
              typeof error.request_id === 'string' && typeof error.retryable === 'boolean') {
            throw new ApiRequestError(500, error as ApiError);
          }
          throw createUiError("web.errors.skillOptimizationSession.skillOptFailed", "WEB_SKILL_OPT_FAILED");
        }
      }
      throw interruption();
    },
    saveDraft(projectId: string, id: string, draft: OptimizationDraft, signal?: AbortSignal) {
      return read<{ iteration: OptimizationIteration }>(
        sessionPath(projectId, id) + '/iterations', signal, payload('POST', {
          summary: draft.summary, files: draft.files, resolvedIssueIds: draft.resolvedIssueIds, appliedPlanItemIds: draft.appliedPlanItemIds,
        }),
      );
    },
    applyDraft(projectId: string, id: string, draftNumber: number, signal?: AbortSignal) {
      return read<{ skill: { name: string }; version: { version: number } }>(
        sessionPath(projectId, id) + '/iterations/' + draftNumber + '/apply', signal, payload('POST', {}),
      );
    },
    resolvePoints(projectId: string, name: string, ids: string[], threadId: string, signal?: AbortSignal) {
      const path = base(projectId) + '/skill-library/' + pathSegment(name) + '/optimization-points/resolve';
      return read<{ resolvedCount: number }>(path, signal, payload('PATCH', { ids, threadId }));
    },
  };
}
