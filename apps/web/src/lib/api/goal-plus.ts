import { createUiError } from '../../i18n/client-message';
import { requestJson } from './json-request';

export interface GoalPlusSource {
  sourceId: string;
  label?: string | null;
  lastSeenAt: string;
}

export interface GoalPlusCompleteness {
  status: 'collecting' | 'complete' | 'partial' | 'unsupported';
  expectedNativeExecutions: number;
  linkedNativeExecutions: number;
  expectedIterations: number;
  observedIterations: number;
  semanticCheckpointCaughtUp: boolean;
  missingCategories: string[];
  timingFidelity: string;
  contentFidelity: string;
}

interface GoalPlusHeader {
  goalPlusId: string;
  boundedGoal?: string | null;
  status: string;
  phase: string;
  currentRevision: number;
  observedAt: string;
  completeness: GoalPlusCompleteness;
}

export interface GoalPlusSummary extends GoalPlusHeader {
  source: { sourceId: string; label?: string | null };
  runs: { runId: string; state: string; candidateCount: number }[];
}

export interface GoalPlusTraceLink {
  role: string;
  linkMethod: string;
  linkState: string;
  execution: {
    id: string;
    traceId?: string;
    taskId?: string | null;
    agentName?: string | null;
    subagentName?: string | null;
    framework?: string | null;
  };
}

interface GoalPlusWorkItem {
  workItemId?: string;
  id?: string;
  title?: string;
  objective?: string;
  route?: string;
  dependsOn?: string[];
  status?: string;
}

interface GoalPlusIteration {
  id: string;
  iteration: number;
  score?: number | null;
  disposition?: string | null;
  failureClass?: string | null;
  selectedModel?: string | null;
  changedFiles?: string[];
  summary?: string | null;
  hypothesis?: string | null;
}

interface GoalPlusCandidate {
  candidateId: string;
  status: string;
  selectedModel?: string | null;
  bestScore?: number | null;
  iterations: GoalPlusIteration[];
  links: GoalPlusTraceLink[];
}

interface GoalPlusRun {
  runId: string;
  state: string;
  strategy?: string | null;
  metricName?: string | null;
  metricDirection?: string | null;
  bestScore?: number | null;
  links: GoalPlusTraceLink[];
  candidates: GoalPlusCandidate[];
  agentSessions: { agentSessionId: string; links: GoalPlusTraceLink[] }[];
}

export interface GoalPlusRunTrace {
  runId: string;
  state: string;
  executions: GoalPlusTraceLink[];
}

export interface GoalPlusDetail extends GoalPlusHeader {
  workItems: GoalPlusWorkItem[];
  finalChecks: unknown[];
  runs: GoalPlusRun[];
  links: GoalPlusTraceLink[];
}

export function createGoalPlusClient(transport: typeof fetch = fetch) {
  const base = (projectId: string) => `/v1/projects/${encodeURIComponent(projectId)}/observation/goal-plus`;
  return {
    async sources(projectId: string, signal?: AbortSignal) {
      const data = await requestJson(transport, `${base(projectId)}/sources`, signal) as { sources: GoalPlusSource[] } | undefined;
      if (!Array.isArray(data?.sources)) throw createUiError("web.errors.goalPlus.apiResponseError", "WEB_API_RESPONSE_ERROR");
      return data.sources;
    },
    async goals(projectId: string, sourceId?: string, signal?: AbortSignal) {
      const query = sourceId ? `?${new URLSearchParams({ sourceId })}` : '';
      const data = await requestJson(transport, `${base(projectId)}/goals${query}`, signal) as { goals: GoalPlusSummary[] } | undefined;
      if (!Array.isArray(data?.goals)) throw createUiError("web.errors.goalPlus.apiResponseError.2", "WEB_API_RESPONSE_ERROR");
      return data.goals;
    },
    async runTrace(projectId: string, runId: string, sourceId: string, signal?: AbortSignal) {
      const path = `${base(projectId)}/runs/${encodeURIComponent(runId)}/trace?${new URLSearchParams({ sourceId })}`;
      const data = await requestJson(transport, path, signal) as { trace?: GoalPlusRunTrace } | undefined;
      if (data?.trace?.runId !== runId || !Array.isArray(data.trace.executions)) {
        throw createUiError("web.errors.goalPlus.apiResponseError.3", "WEB_API_RESPONSE_ERROR");
      }
      return data.trace;
    },
    async detail(projectId: string, goalId: string, sourceId: string, signal?: AbortSignal) {
      const url = `${base(projectId)}/goals/${encodeURIComponent(goalId)}?${new URLSearchParams({ sourceId })}`;
      const data = await requestJson(transport, url, signal) as { goal: GoalPlusDetail } | undefined;
      const goal = data?.goal;
      if (goal?.goalPlusId !== goalId || !goal.completeness || !Array.isArray(goal.runs) || !Array.isArray(goal.links) ||
          !Array.isArray(goal.workItems) || !Array.isArray(goal.finalChecks)) {
        throw createUiError("web.errors.goalPlus.apiResponseError.4", "WEB_API_RESPONSE_ERROR");
      }
      return goal;
    },
  };
}
