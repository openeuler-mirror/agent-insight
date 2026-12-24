import { createUiError } from '../../../../i18n/client-message';
import { requestResponse } from '../../shared/json-request';

export type TrajectoryBackend = 'experiment' | 'independent';
export type TrajectoryStatus = 'pending' | 'running' | 'done' | 'failed' | 'cancelled';

export interface TrajectoryDatasetRef {
  id: string;
  revision: string;
  digest: string;
}

export type TrajectoryPair = { caseId: string } & ({ taskId: string; executionId?: never } | { executionId: string; taskId?: never });

export type TrajectoryInput =
  | { mode: 'traces'; taskIds: string[]; referenceDatasets?: TrajectoryDatasetRef[] }
  | { mode: 'pairs'; dataset: TrajectoryDatasetRef; pairs: TrajectoryPair[] }
  | { mode: 'empty'; watchedAgent?: string };

export interface TrajectoryDraft {
  taskTitle: string;
  taskDescription?: string;
  skillName?: string;
  skillVersion?: number;
  evaluators: string[];
  input: TrajectoryInput;
}

export interface TrajectoryRun {
  runId: string;
  taskTitle: string;
  taskDescription?: string;
  skillName?: string;
  skillVersion?: number | null;
  evaluatorIds: string[];
  executionAgent?: string;
  watchedAgent?: string;
  autoWatch?: boolean;
  source: 'standalone' | 'grayscale-ab';
  traceCount: number;
  doneCount: number;
  runningCount: number;
  failedCount: number;
  avgScore: number | null;
  createdAt: string;
}

export interface TrajectoryResult {
  id: string;
  evaluatorRunId: string;
  datasetId?: string | null;
  caseId?: string | null;
  executionId?: string | null;
  taskId?: string | null;
  traceId?: string | null;
  traceInput?: string | null;
  traceOutput?: string | null;
  traceAgentName?: string | null;
  watchPlaceholder?: boolean;
  status: TrajectoryStatus;
  trajectoryScore?: number | null;
  resultEvaluationScore?: number | null;
  customEvaluationScore?: number | null;
  errorMessage?: string | null;
  dimensionScores?: Record<string, number> | null;
  deviationSteps?: unknown[];
  rootCauseStep?: number | string | null;
  reasonText?: string | null;
  diagnostic?: {
    errorCode: string;
    errorId?: string;
    requestId?: string;
    userMessage: string;
    reason?: string;
    nextAction?: string;
    retryable?: boolean;
  } | null;
  customEvaluations?: {
    evaluatorId: string;
    evaluatorName?: string;
    evaluationTraceId?: string;
    executionFailed?: boolean;
    errorCode?: string;
    score: number | null;
    reason?: string;
    output?: { summary?: string; verdict?: 'pass' | 'warn' | 'fail'; points?: { label: string; score?: number }[];
      evidence?: { md: string } | { json: unknown } };
    points?: { label: string; score: number; reason: string }[];
  }[];
  rawAnalysis?: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface TrajectoryRunQuery {
  skillName?: string;
  skillVersion?: number;
  offset?: number;
  includeRunId?: string;
  autoWatchOnly?: boolean;
  latestByCase?: boolean;
}
export interface TrajectoryResultQuery {
  runId?: string;
  taskId?: string;
  executionId?: string;
  datasetId?: string;
  latestByCase?: boolean;
  limit?: number;
}

const unreadable = () => createUiError("web.errors.trajectoryEvaluation.apiResponseError", "WEB_API_RESPONSE_ERROR");

export function createTrajectoryEvaluationApi(transport: typeof fetch = fetch) {
  const base = (projectId: string) => '/v1/projects/' + encodeURIComponent(projectId) + '/evaluation';
  const resources = (backend: TrajectoryBackend) => backend === 'experiment'
    ? { runs: '/experiments/eval-runs', results: '/experiments/eval-results', start: '/experiments/eval-traces' }
    : { runs: '/trajectory/runs', results: '/trajectory/results', start: '/trajectory/run' };
  const search = (params: Record<string, string | number | boolean | undefined>) =>
    new URLSearchParams(Object.entries(params).flatMap(([name, value]) =>
      value === undefined || value === '' ? [] : [[name, String(value)]]));

  async function read<T>(path: string, signal?: AbortSignal, init?: RequestInit) {
    const response = await requestResponse(transport, path, signal, init);
    const value: unknown = await response.json().catch(() => undefined);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw unreadable();
    return value as T;
  }

  function json(method: 'POST' | 'PATCH', data: unknown, key?: string): RequestInit {
    return {
      method, body: JSON.stringify(data), headers: {
        'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}),
      },
    };
  }

  return {
    async runs(projectId: string, backend: TrajectoryBackend, query: TrajectoryRunQuery, signal?: AbortSignal) {
      const { offset, skillName, skillVersion, includeRunId, autoWatchOnly, latestByCase } = query;
      const params = search({
        offset, skillName, skillVersion, scope: skillName && skillVersion !== undefined ? 'skill-case-analysis' : undefined,
        excludeGrayscale: true, includeRunId, autoWatchOnly: backend === 'independent' ? autoWatchOnly : undefined,
        latestByCase: backend === 'independent' ? latestByCase : undefined,
      });
      const result = await read<{ runs: TrajectoryRun[]; hasMore: boolean; nextOffset: number | null }>(
        base(projectId) + resources(backend).runs + '?' + params, signal,
      );
      if (!Array.isArray(result.runs)) throw unreadable();
      return result;
    },
    async results(projectId: string, backend: TrajectoryBackend, query: TrajectoryResultQuery, signal?: AbortSignal) {
      const params = search(query as Record<string, string | boolean | number | undefined>);
      const body = await read<{ results: TrajectoryResult[] }>(
        base(projectId) + resources(backend).results + '?' + params, signal,
      );
      if (!Array.isArray(body.results)) throw unreadable();
      return body.results;
    },
    result(projectId: string, resultId: string, signal?: AbortSignal) {
      return read<TrajectoryResult>(base(projectId) + '/trajectory/results/' + encodeURIComponent(resultId), signal);
    },
    async start(projectId: string, backend: TrajectoryBackend, input: TrajectoryDraft, key: string, appendRunId?: string, signal?: AbortSignal) {
      const reference = backend === 'experiment' ? { experimentId: appendRunId } : { evaluatorRunId: appendRunId };
      const response = await read<{ success: true; evaluatorRunId?: string; experimentId?: string }>(
        base(projectId) + resources(backend).start, signal, json('POST', { ...input, ...reference }, key),
      );
      const id = backend === 'experiment' ? response.experimentId : response.evaluatorRunId;
      if (response.success !== true || typeof id !== 'string' || !id) throw unreadable();
      return id;
    },
    watch(projectId: string, runId: string, autoWatch: boolean, signal?: AbortSignal) {
      return read<{ success: true; evaluatorRunId: string; autoWatch: boolean; watchedAgent: string }>(
        base(projectId) + '/trajectory/run', signal, json('PATCH', { evaluatorRunId: runId, autoWatch }),
      );
    },
    deleteRun(projectId: string, runId: string, signal?: AbortSignal) {
      return read<{ deletedResults: number; deletedEvaluations: number; deletedSkillIssues: number }>(
        base(projectId) + '/trajectory/runs?' + new URLSearchParams({ runId }), signal, { method: 'DELETE' },
      );
    },
    deleteResult(projectId: string, runId: string, resultId: string, signal?: AbortSignal) {
      return read<{ deleted: number }>(base(projectId) + '/trajectory/results?' + new URLSearchParams({ runId, resultId }), signal, { method: 'DELETE' });
    },
    stopOwnedEvaluations(projectId: string, signal?: AbortSignal) {
      return read<{ ok: true; killedOpencode: number; cancelledEvalRows: number; abortedEvalRuns: number; abortedBatchRuns: number; resetCases: number }>(
        base(projectId) + '/terminate-all', signal, { method: 'POST' },
      );
    },
  };
}
