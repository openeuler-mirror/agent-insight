import { ApiRequestError } from './observation';
import type { ApiError } from './observation';

type DatasetKind = 'ideal_output' | 'trajectory';

export interface DatasetSummary {
  id: string;
  revision: string;
  digest: string;
  name: string;
  description: string;
  targetAgent: string;
  targetSkill: string;
  tags: string[];
  datasetKind: DatasetKind;
  caseCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface DatasetVersion extends DatasetSummary {
  fields: { key: string; label: string; type: 'text' | 'number' | 'boolean' | 'json' }[];
  cases: {
    id: string;
    input: string;
    expectedOutput: string;
    evaluationFocus: string;
    tags: string[];
    trajectory: string;
    values: Record<string, unknown>;
  }[];
}

export interface DatasetDraft {
  name: string;
  description?: string;
  targetAgent?: string;
  targetSkill?: string;
  tags?: string[];
  datasetKind?: DatasetKind;
  fields?: unknown[];
  cases?: unknown[];
}

export interface EvaluatorDescriptor {
  key: string;
  version: string;
  required: string[];
}

export interface EvaluatorRef {
  key: string;
  version: string;
}

export interface ExperimentEvidence {
  caseId: string;
  traceId: string;
  revision: string;
  spanId: string;
}

interface ExperimentPlanBase {
  dataset: { id: string; revision: string; digest: string };
  evaluators: EvaluatorRef[];
}

export type ExperimentPlan = ExperimentPlanBase & (
  | { mode: 'score_only'; evidence: ExperimentEvidence[] }
  | { mode: 'execute_then_score'; executionTarget: string }
);

export interface ExperimentDraft {
  name: string;
  plan: ExperimentPlan;
}

type JobState = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface Experiment extends ExperimentDraft {
  id: string;
  createdAt: string;
  state: 'draft' | JobState;
}

export interface ExperimentJob {
  id: string;
  state: JobState;
  completedCases: number;
  totalCases: number;
  errorCode?: string;
  errorId?: string;
}

interface ExperimentResultBase {
  caseId: string;
  evaluator: EvaluatorRef;
  evidence?: Record<string, unknown>;
}

export type ExperimentResult = ExperimentResultBase & (
  | { status: 'scored'; score: number; minimum: number; maximum: number }
  | { status: 'unscored'; reason: string }
);

export interface ExperimentReport {
  experiment: Experiment;
  job?: ExperimentJob;
  results: ExperimentResult[];
}

export interface ExecutionTarget {
  key: string;
  version: string;
}

export function createEvaluationClient(transport: typeof fetch = fetch) {
  async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    let response;
    try {
      response = await transport(path, { ...init, credentials: 'same-origin', cache: 'no-store' });
    } catch (error) {
      if (init.signal?.aborted) throw error;
      throw new Error('连接服务失败，请检查网络后重试。 · WEB_NETWORK_UNAVAILABLE');
    }
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const details = body as Partial<ApiError> | undefined;
      if (typeof details?.code === 'string' && typeof details.error_id === 'string' &&
          typeof details.request_id === 'string' && typeof details.message === 'string') {
        throw new ApiRequestError(response.status, details as ApiError);
      }
      throw new Error(`评测服务请求失败（HTTP ${response.status}）。 · WEB_API_RESPONSE_ERROR`);
    }
    if (!body || typeof body !== 'object') throw new Error('无法读取评测数据。 · WEB_API_RESPONSE_ERROR');
    return body as T;
  }

  const base = (projectId: string) => `/v1/projects/${encodeURIComponent(projectId)}/evaluation/datasets`;
  const item = (projectId: string, id: string) => `${base(projectId)}/${encodeURIComponent(id)}`;
  const experiments = (projectId: string) => `/v1/projects/${encodeURIComponent(projectId)}/evaluation/experiments`;
  const experiment = (projectId: string, id: string) => `${experiments(projectId)}/${encodeURIComponent(id)}`;
  return {
    listExecutionTargets(projectId: string, signal?: AbortSignal) {
      return request<{ items: ExecutionTarget[] }>(
        `/v1/projects/${encodeURIComponent(projectId)}/evaluation/execution-targets`, { signal },
      );
    },
    listExperiments(projectId: string, signal?: AbortSignal) {
      return request<{ items: Experiment[] }>(experiments(projectId), { signal });
    },
    createExperiment(projectId: string, draft: ExperimentDraft, key: string, signal?: AbortSignal) {
      return request<Experiment>(experiments(projectId), {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify(draft), signal,
      });
    },
    startExperiment(projectId: string, id: string, key: string, signal?: AbortSignal) {
      return request<{ id: string }>(experiment(projectId, id) + '/runs', {
        method: 'POST', headers: { 'Idempotency-Key': key }, signal,
      });
    },
    getExperimentReport(projectId: string, id: string, signal?: AbortSignal) {
      return request<ExperimentReport>(experiment(projectId, id) + '/report', { signal });
    },
    cancelExperiment(projectId: string, id: string, signal?: AbortSignal) {
      return request<ExperimentReport>(experiment(projectId, id) + '/cancellation', { method: 'PUT', signal });
    },
    listEvaluators(projectId: string, signal?: AbortSignal) {
      return request<{ items: EvaluatorDescriptor[] }>(
        `/v1/projects/${encodeURIComponent(projectId)}/evaluation/evaluators`, { signal },
      );
    },
    list(projectId: string, cursor?: string, signal?: AbortSignal) {
      return request<{ items: DatasetSummary[]; nextCursor?: string }>(
        base(projectId) + (cursor ? '?' + new URLSearchParams({ cursor }) : ''), { signal },
      );
    },
    get(projectId: string, id: string, revision?: string, signal?: AbortSignal) {
      return request<DatasetVersion>(
        item(projectId, id) + (revision ? '?' + new URLSearchParams({ revision }) : ''), { signal },
      );
    },
    create(projectId: string, draft: DatasetDraft, key: string, signal?: AbortSignal) {
      return request<DatasetVersion>(base(projectId), {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify(draft), signal,
      });
    },
    replace(projectId: string, id: string, revision: string, draft: DatasetDraft, key: string, signal?: AbortSignal) {
      return request<DatasetVersion>(item(projectId, id), {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key, 'If-Match': `"${revision}"` },
        body: JSON.stringify(draft), signal,
      });
    },
  };
}
