import { createUiError } from '../../i18n/client-message';
import { requestJson, requestResponse } from './json-request';

export interface BenchmarkColumn {
  path: string;
  label: string;
  type: 'text' | 'code' | 'number' | 'boolean';
  truncate?: number;
}

export interface BenchmarkPresentation {
  execution?: { notice?: string };
  evaluator?: { displayName: string; description: string; runMode: string; outputDescription: string };
  caseTable: { searchPaths: string[]; searchPlaceholder?: string; columns: BenchmarkColumn[] };
  referencePanel?: { title: string; description: string };
}

export interface BenchmarkDataset {
  adapterKey: string;
  evaluatorKey: string;
  displayName: string;
  status: string;
  supportsAdditionalEvaluators?: boolean;
  uniformAgentTimeoutSeconds?: number;
  mixedAgentTimeouts?: boolean;
  profileKey?: string;
  presentation?: BenchmarkPresentation;
}

type RuntimeValue = string | number | boolean;
type Json = null | RuntimeValue | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

export interface BenchmarkRuntimeParameter {
  key: string;
  label: string;
  type: 'integer' | 'number' | 'string' | 'boolean' | 'enum';
  description?: string;
  required?: boolean;
  default?: RuntimeValue;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  choices?: RuntimeValue[];
}

export interface BenchmarkRuntimeDefinition {
  runtimeKey: string;
  displayName: string;
  definitionDigest: string;
  targets: { platform: string; agent: string }[];
  parameters: BenchmarkRuntimeParameter[];
  presets: { key: string; label: string; values: JsonObject }[];
  configuration?: { version: 2; defaults: JsonObject };
}

export interface BenchmarkAgentOptions {
  version?: 2;
  runtimeKey: string;
  definitionDigest: string;
  values: JsonObject;
}

export interface BenchmarkTarget {
  clientId: string;
  name: string;
  hostname: string | null;
  platform: string;
  agents: string[];
  models: string[];
  agentModels?: Record<string, string[]>;
  ready: boolean;
  canPrepare: boolean;
  unavailableReasons: string[];
  missingCapabilities: string[];
  parameterDefinitions: BenchmarkRuntimeDefinition[];
  executionProfile?: { key: string; definitionDigest: string; label?: string };
}

export interface BenchmarkCatalogItem {
  id: string;
  name: string;
  state: 'available' | 'importing' | 'retrying' | 'ready' | 'unavailable';
  datasetId?: string;
  caseCount?: number;
}

export interface BenchmarkSelection {
  caseIds: string[];
  clientId: string;
  platform: string;
  agent: string;
  model: string;
  timeoutSeconds?: number;
  concurrency: number;
  executionProfileDigest?: string;
  agentOptions?: BenchmarkAgentOptions;
}

export interface BenchmarkDatasetRevision {
  id: string;
  revision: string;
  digest: string;
}

export interface PreparationReference {
  taskId: string;
  contextDigest: string;
}

export interface EnvironmentTask extends PreparationReference {
  state: 'checking' | 'preparing' | 'ready' | 'needs_action' | 'failed';
  phase?: 'queued' | 'checking';
  message: string;
  issues: { code: string; message: string }[];
  durationHint?: 'first_install_minutes' | 'minutes';
}

export interface BenchmarkPlan extends BenchmarkSelection {
  agentLabel?: string;
  mode: 'benchmark';
  dataset: BenchmarkDatasetRevision;
  adapterKey: string;
  evaluatorKey: string;
  environment?: PreparationReference;
  additionalEvaluators?: { key: string; version: string }[];
}

export interface BenchmarkArtifact {
  artifactId: string;
  name: string;
  mediaType: string;
  sha256: string;
  sizeBytes: number;
  kind?: string;
  evidenceSource?: string | null;
}

export const benchmarkCaseStates = [
  'pending', 'dispatching', 'dispatch_unknown', 'running_agent', 'collecting', 'uploading', 'cleaning',
  'submitted', 'evaluated', 'evaluation_failed', 'submission_invalid', 'execution_failed', 'dispatch_failed', 'blocked', 'cancelled',
] as const;
export type BenchmarkCaseState = typeof benchmarkCaseStates[number];
export type BenchmarkVerdict = 'pass' | 'warn' | 'fail' | 'unknown';

export interface BenchmarkCaseResult {
  caseId: string;
  externalCaseId: string | null;
  instruction?: string;
  canRerun?: boolean;
  canRetryEvaluation?: boolean;
  trialStarted?: boolean;
  scoringStartedAt?: number;
  agentIssue?: 'tool_timeout' | 'interrupted';
  cancelledFrom?: BenchmarkCaseState;
  timing?: { startedAt: number; stageStartedAt: number; finishedAt?: number };
  traceStatus?: 'missing_key' | 'missing_atif' | 'missing_trace' | 'conversion_failed' | 'upload_failed' | 'awaiting_jiuwen' | 'queued';
  metricDefinitions?: Record<string, { label?: string; format?: string; scale?: number; precision?: number; unit?: string;
    trueValue?: unknown; falseValue?: unknown; trueLabel?: string; falseLabel?: string }>;
  runStatus: BenchmarkCaseState;
  outcome: BenchmarkVerdict | null;
  score: number | null;
  summary: string | null;
  primaryMetric: { key: string; value: number | boolean | null } | null;
  nativeMetrics: Json;
  execution: { runId: string; submissionSource: string | null; traceId: string | null };
  submissions: BenchmarkArtifact[];
  evaluation: { evaluationId: string; status: string } | null;
  evidenceArtifacts: BenchmarkArtifact[];
  failure: { code: string; message: string | null } | null;
}

export interface BenchmarkReport {
  experimentId: string;
  status: string;
  benchmark: { key: string; displayName: string; evaluatorKey: string; presentation?: BenchmarkPresentation | null };
  progress: { total: number; completed: number; pending: number; coverageRate: number };
  traceLinksPending?: boolean;
  outcomes: Record<BenchmarkVerdict, number>;
  metrics: {
    primary: { key: string; value: number | null; numerator?: number; denominator: number } | null;
    averageScore: { value: number | null; count: number };
  };
  cases: BenchmarkCaseResult[];
  pagination: { page: number; pageSize: number; total: number };
}

export interface FaultMode {
  id: string;
  name: string;
  nameEn?: string;
  description: string;
  supportedPlatforms: string[];
  parameters: { key: string; label: string; type: 'integer' | 'number' | 'string' | 'boolean'; required?: boolean; min?: number; max?: number; unit?: string }[];
  submodes: { id: string; name: string; description: string }[];
  injectionMethod?: string;
  injectionMethodLabel?: string;
}

export interface SkillBenchmarkResult {
  skill: { id: string; name: string; version: number };
  generator_skills: string[];
  created: { routing: { id: string; query: string }[]; outcome: { id: string; query: string }[] };
  skipped: { routingDuplicates: string[]; outcomeAlreadyExists: boolean };
  inventory: { routingCount: number; outcomeCount: number };
}

export function harborTimeoutOverride(input: string, uniformSeconds?: number): number | undefined {
  if (input === '' || (uniformSeconds !== undefined && input === String(uniformSeconds))) return;
  if (!/^\d+$/.test(input)) return NaN;
  const seconds = Number(input);
  return seconds === uniformSeconds ? undefined : seconds;
}

export function buildBenchmarkPlan(
  dataset: BenchmarkDatasetRevision,
  adapterKey: string,
  evaluatorKey: string,
  selection: BenchmarkSelection,
  environment?: PreparationReference,
): BenchmarkPlan {
  if (!selection.caseIds.length || selection.caseIds.some(id => !id) ||
      new Set(selection.caseIds).size !== selection.caseIds.length) {
    throw createUiError("web.errors.benchmark.benchmarkCases", "WEB_BENCHMARK_CASES");
  }
  if (!selection.clientId || !selection.platform || !selection.agent || !adapterKey || !evaluatorKey) {
    throw createUiError("web.errors.benchmark.benchmarkTarget", "WEB_BENCHMARK_TARGET");
  }
  const { timeoutSeconds } = selection;
  const validTimeout = timeoutSeconds === undefined ? adapterKey === 'harbor' :
    Number.isInteger(timeoutSeconds) && timeoutSeconds >= 30 && timeoutSeconds <= (adapterKey === 'harbor' ? 86_400 : 3600);
  if (!validTimeout ||
      !Number.isInteger(selection.concurrency) || selection.concurrency < 1 || selection.concurrency > 1024) {
    throw createUiError("web.errors.benchmark.benchmarkExecutionLimits", "WEB_BENCHMARK_EXECUTION_LIMITS");
  }
  return {
    mode: 'benchmark', dataset: { id: dataset.id, revision: dataset.revision, digest: dataset.digest },
    adapterKey, evaluatorKey, ...selection,
    ...(environment && { environment: { taskId: environment.taskId, contextDigest: environment.contextDigest } }),
  };
}

export function sameBenchmarkPreparation(left: BenchmarkSelection, right: BenchmarkSelection) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function benchmarkPreparationReference(
  preparation: { selection: BenchmarkSelection; task: EnvironmentTask } | undefined,
  selection: BenchmarkSelection,
): PreparationReference | undefined {
  if (preparation?.task.state !== 'ready' || !sameBenchmarkPreparation(preparation.selection, selection)) return undefined;
  const { taskId, contextDigest } = preparation.task;
  return { taskId, contextDigest };
}

export function createBenchmarkClient(transport: typeof fetch = fetch) {
  const identifier = (value: string) => {
    if (!value.trim() || value === '.' || value === '..') {
      throw createUiError("web.errors.benchmark.benchmarkResource", "WEB_BENCHMARK_RESOURCE");
    }
    return encodeURIComponent(value);
  };
  const evaluation = (projectId: string) => `/v1/projects/${identifier(projectId)}/evaluation`;
  const preparations = (projectId: string) => evaluation(projectId) + '/experiments/environment-preparations';
  async function read<T>(path: string, signal?: AbortSignal): Promise<T> {
    const data = await requestJson(transport, path, signal);
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw createUiError("web.errors.benchmark.apiResponseError", "WEB_API_RESPONSE_ERROR");
    }
    return data as T;
  }
  async function post<T>(path: string, data: unknown, signal?: AbortSignal): Promise<T> {
    const response = await requestResponse(transport, path, signal, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
    });
    const body = await response.json().catch(() => undefined);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw createUiError("web.errors.benchmark.apiResponseError.6", "WEB_API_RESPONSE_ERROR");
    }
    return body as T;
  }
  return {
    catalog(projectId: string, signal?: AbortSignal) {
      return read<{ items: BenchmarkCatalogItem[] }>(evaluation(projectId) + '/benchmark/dataset-catalog', signal);
    },
    importDataset(projectId: string, id: string, signal?: AbortSignal) {
      return post<{ accepted: true }>(evaluation(projectId) + '/benchmark/dataset-catalog/' + identifier(id) + '/import', {}, signal);
    },
    targets(projectId: string, dataset: BenchmarkDatasetRevision, signal?: AbortSignal) {
      return read<{ benchmarkKey: string; items: BenchmarkTarget[] }>('/v1/platform/execution-targets?' +
        new URLSearchParams({ projectId, datasetId: dataset.id, revision: dataset.revision }), signal);
    },
    prepare(projectId: string, dataset: BenchmarkDatasetRevision, selection: BenchmarkSelection, requestId: string, signal?: AbortSignal) {
      return post<EnvironmentTask>(preparations(projectId), {
        requestId, datasetId: dataset.id, datasetRevision: dataset.revision, datasetDigest: dataset.digest,
        clientId: selection.clientId, platform: selection.platform, agent: selection.agent, model: selection.model,
        caseIds: selection.caseIds, mode: 'generate', timeoutSeconds: selection.timeoutSeconds, concurrency: selection.concurrency,
        ...(selection.agentOptions && { agentOptions: selection.agentOptions }),
      }, signal);
    },
    prepareReuse(projectId: string, sourceExperimentId: string, requestId: string, signal?: AbortSignal) {
      return post<EnvironmentTask | { state: 'skipped' }>(preparations(projectId), { sourceExperimentId, requestId }, signal);
    },
    preparation(projectId: string, taskId: string, signal?: AbortSignal) {
      return read<EnvironmentTask>(preparations(projectId) + '/' + identifier(taskId), signal);
    },
    report(projectId: string, experimentId: string, filter: {
      page: number; pageSize: number; status?: BenchmarkCaseState; verdict?: BenchmarkVerdict; caseId?: string;
    }, signal?: AbortSignal) {
      const query = new URLSearchParams({ page: String(filter.page), pageSize: String(filter.pageSize) });
      if (filter.status) query.set('status', filter.status);
      if (filter.verdict) query.set('verdict', filter.verdict);
      if (filter.caseId) query.set('caseId', filter.caseId);
      return read<BenchmarkReport>(evaluation(projectId) + '/benchmark/experiments/' + identifier(experimentId) + '?' + query, signal);
    },
    artifact(projectId: string, artifactId: string, evaluationId?: string, signal?: AbortSignal) {
      const scope = evaluationId ? '/evaluations/' + identifier(evaluationId) : '';
      return requestResponse(transport,
        evaluation(projectId) + '/benchmark' + scope + '/artifacts/' + identifier(artifactId) + '/content', signal);
    },
    faultModes(projectId: string, platform?: string, signal?: AbortSignal) {
      const query = new URLSearchParams({ projectId });
      if (platform) query.set('platform', platform);
      return read<{ items: FaultMode[]; registryVersion: string }>('/v1/platform/reliability/fault-modes?' + query, signal);
    },
    generateSkillData(projectId: string, name: string, options: {
      version: number; includeRouting: boolean; includeOutcome: boolean; routingCount?: number;
    }, signal?: AbortSignal) {
      return post<SkillBenchmarkResult>(evaluation(projectId) + '/skills/' + identifier(name) + '/benchmark-generate', options, signal);
    },
  };
}

export function benchmarkColumnText(item: { id: string; input: string; externalCaseId?: string; values: Record<string, unknown> }, path: string) {
  const exposed = { id: item.id, input: item.input, externalCaseId: item.externalCaseId, values: item.values };
  let value: unknown = exposed;
  for (const part of path.split('.')) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, part)) return '';
    value = (value as Record<string, unknown>)[part];
  }
  if (value == null) return '';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}
