import type { ExperimentListSummary, SkillExperimentComparison } from '../../../../../../../packages/core/evaluation/interfaces/experiment-service';
import type { ExperimentTraceAgent, ExperimentWatchScope } from '../../../../../../../packages/core/evaluation/interfaces/experiment-agent-identity';
import { createUiError } from '../../../../i18n/client-message';
import { ApiRequestError } from '../../../shared/errors/api-request';
import type { ApiError } from '../../../shared/errors/api-request';
import type { DeviceSelection } from './evaluation-requests';
import type { BenchmarkDataset, BenchmarkPlan } from './benchmark';
import type { AgentEvaluationVersionRef } from './agent-evaluation-versions';

type WritableDatasetKind = 'ideal_output' | 'trajectory' | 'reliability';
type DatasetKind = WritableDatasetKind | 'benchmark';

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
  readOnly?: boolean;
  benchmark?: BenchmarkDataset;
  generationSource?: 'manual' | 'trace';
  generationStatus?: 'generating' | 'failed' | 'published';
  caseCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface DatasetVersion extends DatasetSummary {
  itemsView?: true;
  revisions?: string[];
  fields: { key: string; label: string; type: 'text' | 'number' | 'boolean' | 'json' }[];
  cases: {
    id: string;
    input: string;
    externalCaseId?: string;
    expectedOutput: string;
    evaluationFocus: string;
    tags: string[];
    trajectory: string;
    rootCauses?: unknown;
    rootCauseMeta?: unknown;
    traceSource?: { taskId: string; traceId: string; revision: string; spanId?: string };
    values: Record<string, unknown>;
  }[];
}

export interface DatasetDraft {
  name: string;
  description?: string;
  targetAgent?: string;
  targetSkill?: string;
  tags?: string[];
  datasetKind?: WritableDatasetKind;
  fields?: unknown[];
  cases?: unknown[];
}

export interface EvaluatorDescriptor {
  key: string;
  version: string;
  required: string[];
  name?: string;
  description?: string;
  source?: 'custom';
  benchmarkDataset?: { id: string; name: string };
}

export interface EvaluatorRef {
  key: string;
  version: string;
}

export interface EvaluatorRunSettings extends EvaluatorRef {
  timeoutSeconds?: number;
  maxRetries?: number;
  matching?: Record<string, boolean | number | string>;
}

export interface ExperimentEvidence {
  caseId: string;
  traceId: string;
  revision: string;
  spanId: string;
  executionSpanId?: string;
  referenceOutput?: string;
  contextSource?: { dataset: { id: string; revision: string; digest: string }; caseId: string };
  inputSource?: { dataset: { id: string; revision: string; digest: string }; caseId: string };
  comparisonSide?: 'a' | 'b';
  comparisonCaseId?: string;
}

export interface ExperimentComparisonPair {
  id: string;
  input: string;
  status: 'paired' | 'unpaired' | 'incomparable';
  traceA?: string;
  traceB?: string;
  caseA?: string;
  caseB?: string;
  reason?: 'skill' | 'skill_version' | 'output';
}

interface ExperimentPlanBase {
  evaluators: EvaluatorRef[];
  evaluatorSettings?: readonly EvaluatorRunSettings[];
  readonly evaluatorDefaults?: Pick<EvaluatorRunSettings, 'timeoutSeconds' | 'maxRetries'>;
}

type ExperimentDatasetRef = { id: string; revision: string; digest: string };
type ExperimentExecutionPlan = { concurrency?: number; agentTimeoutSeconds?: number; dataset: ExperimentDatasetRef; executionTarget: string; caseIds?: readonly string[] };

export type ExperimentPlan = BenchmarkPlan | (ExperimentPlanBase & (
  | ({ mode: 'score_only'; evidence: ExperimentEvidence[] } & (
      { dataset?: ExperimentDatasetRef; sourceAgent?: ExperimentTraceAgent; watch?: never; comparison?: never; comparisonPairs?: never }
      | { dataset?: never; sourceAgent?: never; watch: ExperimentWatchScope; comparison?: never; comparisonPairs?: never }
      | { dataset?: ExperimentDatasetRef; sourceAgent?: never; watch?: never; comparison: ExperimentTraceAgent & { modelA: string; modelB: string }; comparisonPairs?: ExperimentComparisonPair[] }
    ))
  | (ExperimentExecutionPlan & { mode: 'execute_then_score' })
  | (ExperimentExecutionPlan & { mode: 'device_execute_then_score'; collaboration?: import('../../../../../../../packages/core/evaluation/interfaces/experiment-service').TeamExecution; deviceSelection: DeviceSelection; agentVersion?: AgentEvaluationVersionRef; agentLabel?: string })
));

export interface ExperimentDraft {
  name: string;
  plan: ExperimentPlan;
}

type JobState = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface Experiment extends ExperimentDraft {
  skill?: { disabled?: boolean; name: string; version: number; preset: 'use-case' | 'trigger' | 'skill-ab'; model?: string;
    failedCases?: number; draft?: Experiment['optimization'] };
  optimization?: { taskId: string; round: number; maxRounds: number; sourceExperimentId: string };
  id: string;
  createdAt: string;
  state: 'draft' | JobState;
  listSummary?: ExperimentListSummary;
}

export interface ExperimentJob {
  caseRetries?: Readonly<Record<string, import('../../../../../../../packages/core/evaluation/interfaces/experiment-retry-service').ExperimentRetryState>>;
  caseProgress?: Readonly<Record<string, import('../../../../../../../packages/core/evaluation/interfaces/experiment-service').OrdinaryCaseExecution>>;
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
  traceId?: string;
  evaluationTraceId?: string;
  actualOutput?: string;
  humanScore?: number | null;
}

export type ExperimentResult = ExperimentResultBase & (
  | { status: 'scored'; score: number; minimum: number; maximum: number }
  | { status: 'unscored'; reason: string; failureCode?: string }
);

export interface ExperimentBaselinePoint {
  experimentId: string;
  name: string;
  agentName?: string;
  agentVersion?: string;
  model?: string;
  createdAt: string;
  value: number;
  scoredCases: number;
  totalCases: number;
  isCurrent: boolean;
}

export interface ExperimentReport {
  cancellationPending?: boolean;
  traceLinksPending?: boolean;
  experiment: Experiment;
  job?: ExperimentJob;
  results: ExperimentResult[];
  baselineTrend?: ExperimentBaselinePoint[];
  skillComparison?: SkillExperimentComparison;
}

export { ordinaryExecutionLimits, legacyExecutionTimeoutSeconds } from '../../../../../../../packages/core/evaluation/interfaces/experiment-service';
export interface ExecutionLimits {
  defaultConcurrency: number;
  maxConcurrency: number;
  defaultTimeoutSeconds: number;
  minTimeoutSeconds: number;
  maxTimeoutSeconds: number;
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
      throw createUiError("web.errors.evaluation.networkUnavailable", "WEB_NETWORK_UNAVAILABLE");
    }
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const details = body as Partial<ApiError> | undefined;
      if (typeof details?.code === 'string' && typeof details.error_id === 'string' &&
          typeof details.request_id === 'string' && typeof details.message === 'string') {
        throw ApiRequestError.fromResponse(response.status, details as ApiError, init.signal);
      }
      throw createUiError("web.errors.evaluation.apiResponseError", "WEB_API_RESPONSE_ERROR", { status: response.status });
    }
    if (!body || typeof body !== 'object') throw createUiError("web.errors.evaluation.apiResponseError.3", "WEB_API_RESPONSE_ERROR");
    return body as T;
  }

  const base = (projectId: string) => `/v1/projects/${encodeURIComponent(projectId)}/evaluation/datasets`;
  const item = (projectId: string, id: string) => `${base(projectId)}/${encodeURIComponent(id)}`;
  const experiments = (projectId: string) => `/v1/projects/${encodeURIComponent(projectId)}/evaluation/experiments`;
  const experiment = (projectId: string, id: string) => `${experiments(projectId)}/${encodeURIComponent(id)}`;
  return {
    listExecutionTargets(projectId: string, signal?: AbortSignal) {
      return request<{ items: ExecutionTarget[]; limits?: ExecutionLimits }>(
        `/v1/projects/${encodeURIComponent(projectId)}/evaluation/execution-targets`, { signal },
      );
    },
    listExperiments(projectId: string, signal?: AbortSignal, page?: {
      limit: number; offset: number; search?: string; kind?: string; group?: 'task'; taskId?: string;
    }) {
      const query = page ? '?' + new URLSearchParams({ limit: String(page.limit), offset: String(page.offset),
        ...(page.search && { search: page.search }), ...(page.kind && { kind: page.kind }),
        ...(page.group && { group: page.group }), ...(page.taskId && { taskId: page.taskId }) }) : '';
      return request<{ items: Experiment[]; total?: number }>(experiments(projectId) + query, { signal });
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
    getExperimentReport(projectId: string, id: string, signal?: AbortSignal, options?: { includeBaseline?: boolean }) {
      return request<ExperimentReport>(experiment(projectId, id) + '/report' + (options?.includeBaseline ? '?includeBaseline=true' : ''), { signal });
    },
    cancelExperiment(projectId: string, id: string, signal?: AbortSignal) {
      return request<ExperimentReport>(experiment(projectId, id) + '/cancellation', { method: 'PUT', signal });
    },
    listEvaluators(projectId: string, signal?: AbortSignal, includeBenchmark = false, includeCustom = false) {
      const query = new URLSearchParams();
      if (includeBenchmark) query.set('includeBenchmark', '1');
      if (includeCustom) query.set('includeCustom', '1');
      return request<{ items: EvaluatorDescriptor[] }>(
        `/v1/projects/${encodeURIComponent(projectId)}/evaluation/evaluators` + (query.size ? '?' + query : ''), { signal },
      );
    },
    list(projectId: string, cursor?: string, signal?: AbortSignal, includeGeneration = false) {
      const query = new URLSearchParams({ ...(cursor && { cursor }), ...(includeGeneration && { includeGeneration: '1' }) });
      return request<{ items: DatasetSummary[]; nextCursor?: string }>(
        base(projectId) + (query.size ? '?' + query : ''), { signal },
      );
    },
    items(projectId: string, id: string, revision?: string, signal?: AbortSignal) {
      return request<DatasetVersion>(item(projectId, id) + '?' + new URLSearchParams({ view: 'items', ...(revision && { revision }) }), { signal });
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
    importDataset(projectId: string, file: File, key: string, signal?: AbortSignal) {
      return request<DatasetVersion>(base(projectId), {
        method: 'POST', headers: { 'Content-Type': 'application/x-ndjson', 'Idempotency-Key': key },
        body: file, signal,
      });
    },
    replaceGeneratedMetadata(projectId: string, id: string, revision: string, metadata: { name: string; description?: string },
      key: string, signal?: AbortSignal) {
      return request<DatasetVersion>(item(projectId, id) + '?view=metadata', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key, 'If-Match': `"${revision}"` },
        body: JSON.stringify(metadata), signal,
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
