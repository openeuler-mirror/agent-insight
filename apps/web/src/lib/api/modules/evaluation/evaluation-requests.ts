import { experimentAgentName } from '../../../../../../../packages/core/evaluation/interfaces/experiment-agent-identity';
import { experimentAgentKey, experimentCandidateHarness, experimentHarness } from '../../../modules/evaluation/experiment-agent-choices';
import { createUiError } from '../../../../i18n/client-message';
import { requestJson, requestResponse } from '../../shared/json-request';
import { traceFilterParams } from '../observation/trace-operations';
import type { TraceExecutionFilters } from '../observation/trace-operations';
import type { TraceSummary } from '../observation/observation';
import type { ApiError } from '../../../shared/errors/api-request';
import type { AgentSummary } from '../observation/agent-overview';
import type { TraceCaseSource } from './dataset-backflow';

export interface DeviceSelection {
  clientId: string;
  platform: string;
  agent: string;
  model?: string;
}

export interface ExperimentAgentTarget extends DeviceSelection {
  targetKey: string;
  hostname?: string | null;
  host?: string;
  models: { id: string; label: string }[];
  supportsGenericTrace: boolean;
  teamSync?: import('../../../../../../../packages/core/evaluation/interfaces/experiment-service').TeamCatalogSync;
  teamQuota?: import('../../../../../../../packages/core/evaluation/interfaces/experiment-service').TeamQuota;
  teamAssets?: readonly import('../../../../../../../packages/core/evaluation/interfaces/experiment-service').TeamAsset[];
  supportsSkillSnapshot?: boolean;
  supportsMultiTurn?: boolean;
  supportsFaultInjection?: boolean;
}

export interface ExperimentAgent {
  name: string;
  platform?: string;
  traceAgentName?: string;
  hasHistory?: boolean;
  label?: string;
  traces?: number;
  frameworks: string[];
  executable: boolean;
  targets: ExperimentAgentTarget[];
}
export interface ExperimentAgents {
  agents: ExperimentAgent[];
  traceGenerationDiagnostics?: { clientId?: string; host?: string; platform?: string; code: string; message: string }[];
}

export interface ExperimentTrace extends TraceSummary {
  model?: string;
  output?: string;
  ok?: boolean;
}

export interface PendingExperimentCancellation {
  id: string;
  experimentId: string;
  experimentDeleted?: boolean;
  caseId?: string;
  state: 'pending' | 'retry_needed';
  error?: ApiError;
  updatedAt: string;
}

export interface EvaluationJobStatus {
  id: string;
  state: 'queued' | 'running' | 'cancel_requested' | 'cancelled' | 'succeeded' | 'failed';
  completedCases: number;
  totalCases: number;
  error?: ApiError;
  source?: 'trace_rejudge' | 'upload' | 'direct';
}

export type EvaluationJobResult = { caseId: string; evaluator: { key: string; version: string } } &
  ({ score: number; minimum: number; maximum: number; evidence?: Record<string, unknown> } | { error: ApiError });

export function mergeExperimentAgents(devices: readonly ExperimentAgent[],
  history?: ReadonlyMap<string, { name: string; platform: string; traceCount?: number }>) {
  const candidates = new Map<string, ExperimentAgent>();
  for (const device of devices) {
    const platform = experimentCandidateHarness(device);
    const name = experimentAgentName(platform, device.name);
    const id = experimentAgentKey(platform, name);
    const label = platform === 'xiaoo' && name === 'xiaoo' ? name : device.label;
    candidates.set(id, { ...device, ...(label && { label }), name, platform, frameworks: platform ? [platform] : [], hasHistory: false });
  }
  const aliases = new Map<string, string[]>();
  for (const [id, candidate] of candidates) {
    if (!candidate.traceAgentName) continue;
    const alias = experimentAgentKey(candidate.platform, candidate.traceAgentName);
    if (alias === id) continue;
    const owners = aliases.get(alias) ?? [];
    owners.push(id);
    aliases.set(alias, owners);
  }
  for (const [alias, ids] of aliases) {
    const personalJiuwen = alias === experimentAgentKey('openjiuwen', 'jiuwenswarm');
    if (ids.length === 1 && !candidates.has(alias) && !personalJiuwen) continue;
    aliases.delete(alias);
    for (const id of ids) {
      const candidate = candidates.get(id)!;
      candidates.set(id, { ...candidate, traceAgentName: undefined });
    }
  }
  for (const [identity, { name, platform, traceCount }] of history ?? []) {
    const id = aliases.get(identity)?.[0] ?? identity;
    const candidate = candidates.get(id);
    candidates.set(id, { name, platform, executable: false, targets: [], frameworks: platform ? [platform] : [],
      ...candidate, ...(traceCount !== undefined && { traces: (candidate?.hasHistory ? candidate.traces ?? 0 : 0) + traceCount }), hasHistory: true });
  }
  return [...candidates.values()].sort((a, b) => a.name.localeCompare(b.name) ||
    (a.platform ?? '').localeCompare(b.platform ?? ''));
}

export function createEvaluationRequests(transport: typeof fetch = fetch) {
  const project = (projectId: string) => '/v1/projects/' + encodeURIComponent(projectId);
  const evaluation = (projectId: string) => project(projectId) + '/evaluation';
  const jobs = (projectId: string) => evaluation(projectId) + '/jobs';
  const job = (projectId: string, id: string) => {
    if (!id.trim() || id === '.' || id === '..') throw createUiError("web.errors.evaluationRequests.evaluationJobId", "WEB_EVALUATION_JOB_ID");
    return jobs(projectId) + '/' + encodeURIComponent(id);
  };
  const apiError = () => createUiError("web.errors.evaluationRequests.apiResponseError", "WEB_API_RESPONSE_ERROR");

  function page<T>(data: unknown): { items: T[]; nextCursor?: string } {
    const page = data as { items?: T[]; nextCursor?: string } | undefined;
    if (!Array.isArray(page?.items) || (page.nextCursor !== undefined && typeof page.nextCursor !== 'string')) throw apiError();
    return { items: page.items, nextCursor: page.nextCursor };
  }
  async function write(path: string, init: RequestInit, signal?: AbortSignal) {
    const response = await requestResponse(transport, path, signal, init);
    return response.json().catch(() => undefined) as Promise<unknown>;
  }

  async function agents(projectId: string, signal?: AbortSignal): Promise<ExperimentAgents> {
    const result = await requestJson(transport, evaluation(projectId) + '/execution-targets?view=agents', signal) as ExperimentAgents | undefined;
    if (!Array.isArray(result?.agents)) throw apiError();
    return result;
  }

  async function observedAgents(projectId: string, signal?: AbortSignal) {
    const observed = new Map<string, { name: string; platform: string; traceCount?: number }>();
    const cursors = new Set<string>();
    const query = new URLSearchParams({ agentType: 'main', sort: 'nameAsc' });
    let cursor: string | undefined;
    do {
      if (cursor) query.set('cursor', cursor);
      const result = page<Pick<AgentSummary, 'name' | 'platform' | 'traceCount'>>(await requestJson(transport,
        project(projectId) + '/observation/agents?' + query, signal));
      for (const { name, platform, traceCount } of result.items) {
        if (typeof name !== 'string' || !name.trim() || name.trim().toLowerCase() === 'unknown') continue;
        const harness = experimentHarness(typeof platform === 'string' ? platform : undefined);
        if (harness === 'evaluator') continue;
        const id = experimentAgentKey(harness, name);
        observed.set(id, { name: experimentAgentName(harness, name), platform: harness,
          ...(traceCount !== undefined && { traceCount: (observed.get(id)?.traceCount ?? 0) + traceCount }) });
      }
      cursor = result.nextCursor;
      if (cursor) {
        if (cursors.has(cursor)) throw apiError();
        cursors.add(cursor);
      }
    } while (cursor);
    return observed;
  }

  return {
    agents,
    observedAgents,
    async wizardAgents(projectId: string, signal?: AbortSignal) {
      const [devices, history] = await Promise.allSettled([agents(projectId, signal), observedAgents(projectId, signal)]);
      signal?.throwIfAborted();
      return { agents: mergeExperimentAgents(devices.status === 'fulfilled' ? devices.value.agents : [],
        history.status === 'fulfilled' ? history.value : undefined),
        errors: [devices, history].flatMap(source => source.status === 'rejected' ? [source.reason as unknown] : []) };
    },
    async traces(projectId: string, filters: TraceExecutionFilters & { model?: string; ok?: boolean }, cursor?: string, signal?: AbortSignal) {
      const query = traceFilterParams(filters);
      query.set('view', 'experiment');
      query.set('scope', 'main');
      if (filters.model) query.set('model', filters.model);
      if (filters.ok !== undefined) query.set('ok', String(filters.ok));
      if (cursor) query.set('cursor', cursor);
      const data = page<{
        traceId?: string; traceRevision?: string; timestamp: string; spanCount?: number; name?: string; input?: string;
        model?: string; output?: string; ok?: boolean;
      }>(await requestJson(transport, project(projectId) + '/observation/observation-data?' + query, signal));
      const items = data.items.flatMap((item): ExperimentTrace[] => item.traceId && item.traceRevision
        ? [{ traceId: item.traceId, revision: item.traceRevision, startedAt: item.timestamp, name: item.name ?? item.input ?? item.traceId,
          spanCount: item.spanCount ?? 0, model: item.model, output: item.output, ok: item.ok }]
        : []);
      return { items, nextCursor: data.nextCursor };
    },
    async pendingCancellations(projectId: string, cursor?: string, signal?: AbortSignal) {
      const query = new URLSearchParams(cursor ? { cursor } : {});
      return page<PendingExperimentCancellation>(await requestJson(transport,
        evaluation(projectId) + '/experiments/cancellations' + (query.size ? '?' + query : ''), signal));
    },
    async submitRejudge(projectId: string, trace: TraceCaseSource, key: string, signal?: AbortSignal) {
      const result = await write(jobs(projectId), {
        method: 'POST', headers: { 'content-type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify({ mode: 'trace_rejudge', trace }),
      }, signal) as { id?: string } | undefined;
      if (typeof result?.id !== 'string') throw apiError();
      return result.id;
    },
    async evaluationJobs(projectId: string, traceId: string, signal?: AbortSignal) {
      return page<EvaluationJobStatus>(await requestJson(transport,
        jobs(projectId) + '?' + new URLSearchParams({ traceId, state: 'active' }), signal));
    },
    async getJob(projectId: string, id: string, signal?: AbortSignal): Promise<EvaluationJobStatus> {
      const result = await requestJson(transport, job(projectId, id), signal) as EvaluationJobStatus | undefined;
      if (result?.id !== id || typeof result.completedCases !== 'number' || typeof result.totalCases !== 'number') throw apiError();
      return result;
    },
    async cancel(projectId: string, id: string, signal?: AbortSignal) {
      const result = await write(job(projectId, id) + '/cancellation', { method: 'PUT' }, signal) as
        { state?: 'cancel_requested' | 'cancelled' | 'already_terminal' } | undefined;
      if (!result?.state) throw apiError();
      return result.state;
    },
    async results(projectId: string, id: string, cursor?: string, signal?: AbortSignal) {
      const query = new URLSearchParams(cursor ? { cursor } : {});
      return page<EvaluationJobResult>(await requestJson(transport,
        job(projectId, id) + '/results' + (query.size ? '?' + query : ''), signal));
    },
  };
}
