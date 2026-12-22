import { createUiError } from '../../../../i18n/client-message';
import type { EvaluatorRef } from './evaluation';
import { ApiRequestError, type ApiError } from '../../../shared/errors/api-request';

export interface StaticEvaluation {
  evaluationId: string;
  ranAt: string;
  status: string;
  issuesCount: number;
  severityHistogram: Record<'high' | 'medium' | 'low', number>;
  generator?: string | null;
  l2Scores?: { scores?: Record<string, number>; comments?: Record<string, string>; maximum?: 5 | 100 } | null;
}

export interface TriggerSetInfo {
  id: string;
  version: number;
  createdAt: string;
  description: string;
  status: 'drafting' | 'ready' | 'failed';
  versionSource?: 'manual' | 'user-upload' | 'llm-draft';
  versionNote?: string | null;
  itemCount?: number;
}

export interface TriggerItemInput {
  id?: string;
  query: string;
  shouldTrigger: boolean;
  rationale?: string;
  source?: 'llm-draft' | 'user-added' | 'user-edited' | 'trace-mined';
}

export interface TriggerSet extends TriggerSetInfo {
  items: (TriggerItemInput & { id: string })[];
}

export interface TriggerRun {
  id: string;
  createdAt: string;
  status: 'running' | 'done' | 'failed' | 'cancelled';
  skillVersion: number;
  passRate: number | null;
  truePositiveRate: number | null;
  falsePositiveRate: number | null;
  results: {
    itemId: string; query: string; shouldTrigger: boolean; runsTriggered: number; runsTotal: number; pass: boolean;
  }[];
  errorCode?: string;
  errorId?: string;
  error?: ApiError;
}

interface TriggerStart {
  skillVersion: number;
  triggerSetId: string;
  runsPerQuery: number;
  triggerThreshold: number;
  timeoutMs?: number;
  concurrency?: number;
  modelConfigId?: string;
}

interface GrayCaseSide {
  status: 'pending' | 'running' | 'executed' | 'evaluating' | 'pass' | 'fail';
  score?: number;
  output?: string;
  traceIds?: string[];
  runIndex?: number;
  error?: ApiError;
}

export interface GrayscaleSetup {
  taskName: string;
  taskDescription?: string;
  skillName: string;
  versionA: number | null;
  versionB: number;
  evaluators: EvaluatorRef[];
  autoEval: boolean;
  source: { kind: 'dataset'; dataset: { id: string; revision: string; digest: string }; executionTarget: string }
    | { kind: 'trace'; traces: { traceId: string; revision: string }[] };
}

export type GrayscaleCommand =
  | { action: 'start' | 'evaluate'; caseIds: string[] }
  | { action: 'retry-run' | 'retry-execution'; caseId: string; side: 'a' | 'b'; runIndex: number }
  | { action: 'abort' };

export interface GrayscaleTask {
  kind: 'grayscale';
  id: string;
  taskName: string;
  skillName: string;
  skillVersion: number;
  createdAt: string;
  activeRun: { runId: string; status: 'running' | 'evaluating' } | null;
  error?: ApiError;
  configJson: { taskDescription?: string; sourceMode?: 'dataset' | 'trace'; inputs?: { id: string; label: string }[] };
}

export function createSpecializedEvaluationApi(transport: typeof fetch = fetch) {
  async function request<T>(projectId: string, resource: string, init: RequestInit = {}): Promise<T> {
    let response: Response;
    try {
      response = await transport('/v1/projects/' + encodeURIComponent(projectId) + '/' + resource, {
        ...init, cache: 'no-store', credentials: 'same-origin',
      });
    } catch (error) {
      if (init.signal?.aborted) throw error;
      throw createUiError("web.errors.specializedEvaluation.networkUnavailable", "WEB_NETWORK_UNAVAILABLE");
    }
    const body = await response.json().catch(() => undefined);
    if (!response.ok) {
      const error: Partial<ApiError> | undefined = body;
      if (typeof error?.code === 'string' && typeof error.error_id === 'string' &&
          typeof error.request_id === 'string' && typeof error.message === 'string') {
        throw ApiRequestError.fromResponse(response.status, error as ApiError, init.signal);
      }
      throw createUiError('web.errors.specialized-evaluation.httpFailure', 'WEB_API_RESPONSE_ERROR', { status: response.status });
    }
    if (!body || typeof body !== 'object') throw createUiError("web.errors.specializedEvaluation.apiResponseError", "WEB_API_RESPONSE_ERROR");
    return body as T;
  }

  const staticPath = (name: string, version: number) => 'evaluation/skills/' + encodeURIComponent(name) + '/versions/' + version;
  const triggerPath = (skill: string) => 'evaluation/skill-eval/trigger/' + encodeURIComponent(skill);
  return {
    staticSummary(projectId: string, name: string, version: number, signal?: AbortSignal) {
      return request<{ latest: StaticEvaluation | null; history: StaticEvaluation[] }>(
        projectId, staticPath(name, version) + '/evaluation-summary', { signal },
      );
    },
    runStatic(projectId: string, name: string, version: number, key: string, signal?: AbortSignal) {
      return request<{ evaluationId: string }>(projectId, staticPath(name, version) + '/evaluate', {
        method: 'POST', headers: { 'Idempotency-Key': key }, signal,
      });
    },
    triggerSets(projectId: string, name: string, versionId?: string, signal?: AbortSignal) {
      return request<{ set: TriggerSet | null; versions: TriggerSetInfo[] }>(
        projectId, triggerPath(name) + (versionId ? '?' + new URLSearchParams({ versionId }) : ''), { signal },
      );
    },
    saveTriggerSet(projectId: string, name: string, input: { versionId?: string; description: string; items: TriggerItemInput[] }, key: string, signal?: AbortSignal) {
      return request<{ set: TriggerSet }>(projectId, triggerPath(name), {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(input), signal,
      });
    },
    uploadTriggerSet(projectId: string, name: string, items: TriggerItemInput[], note: string, key: string, signal?: AbortSignal) {
      return request<{ set: TriggerSet }>(projectId, triggerPath(name) + '/upload', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify({ items, note }), signal,
      });
    },
    draftTriggerSet(projectId: string, name: string, modelConfigId: string | undefined, key: string, signal?: AbortSignal) {
      return request<{ set: TriggerSet }>(projectId, triggerPath(name) + '/draft', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify({ modelConfigId }), signal,
      });
    },
    deleteTriggerSets(projectId: string, name: string, signal?: AbortSignal) {
      return request<{ success: true }>(projectId, triggerPath(name), { method: 'DELETE', signal });
    },
    cancelTriggerRun(projectId: string, name: string, id: string, signal?: AbortSignal) {
      return request<{ run: TriggerRun }>(projectId, triggerPath(name) + '/run/' + encodeURIComponent(id) + '/cancel', { method: 'POST', signal });
    },
    triggerRuns(projectId: string, name: string, version?: number, signal?: AbortSignal) {
      const params = new URLSearchParams({ limit: '50' });
      if (version !== undefined) params.set('skillVersion', String(version));
      return request<{ runs: TriggerRun[] }>(projectId, triggerPath(name) + '/runs?' + params, { signal });
    },
    startTrigger(projectId: string, name: string, options: TriggerStart, key: string, signal?: AbortSignal) {
      return request<{ run: TriggerRun }>(projectId, triggerPath(name) + '/run', {
        method: 'POST', signal,
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify(options),
      });
    },
    createGrayscaleTask(projectId: string, setup: GrayscaleSetup, key: string, signal?: AbortSignal) {
      return request<GrayscaleTask>(projectId, 'diagnosis/grayscale-tasks', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(setup), signal,
      });
    },
    updateGrayscaleTask(projectId: string, id: string, input: { taskName: string; taskDescription?: string }, signal?: AbortSignal) {
      return request<GrayscaleTask>(projectId, 'diagnosis/grayscale-tasks/' + encodeURIComponent(id), {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal,
      });
    },
    submitGrayscaleTask(projectId: string, id: string, input: GrayscaleCommand, key: string, signal?: AbortSignal) {
      return request<{ id: string; state: 'queued' | 'running' | 'cancelled' }>(
        projectId, 'diagnosis/grayscale-tasks/' + encodeURIComponent(id), {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(input), signal,
        },
      );
    },
    grayscaleTasks(projectId: string, signal?: AbortSignal) {
      return request<{ items: GrayscaleTask[] }>(projectId, 'diagnosis/debug-tasks?kind=grayscale', { signal });
    },
    grayscaleTask(projectId: string, id: string, signal?: AbortSignal) {
      return request<GrayscaleTask & { caseStatesJson: Record<string, { a?: GrayCaseSide; b?: GrayCaseSide }> }>(
        projectId, 'diagnosis/grayscale-tasks/' + encodeURIComponent(id), { signal },
      );
    },
  };
}
