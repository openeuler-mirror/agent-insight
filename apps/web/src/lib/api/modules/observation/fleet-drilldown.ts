import { createUiError } from '../../../../i18n/client-message';
import type { FleetWindow } from './agent-overview';
import { requestJson } from '../../shared/json-request';

interface CountBucket { label: string; count: number }
interface SlowRun {
  taskId: string; traceId?: string; executionId?: string; query: string; latency: number;
  avgLlmMs: number | null; ok: boolean;
}
export interface FleetBreakdowns {
  performance: { latHist: CountBucket[]; latP50: number; latP95: number; ctxHist: CountBucket[]; slowTraces: SlowRun[] };
  model: {
    callRank: { model: string; calls: number }[];
    tokenComp: { model: string; input: number; output: number }[];
    costRank: { model: string; cost: number }[];
    latRank: { model: string; calls: number; coveredN: number; avgMs: number | null; p50Ms: number | null; p95Ms: number | null; p99Ms: number | null }[];
    box: { model: string; p10: number | null; p25: number | null; p50: number | null; p75: number | null; p90: number | null }[];
    trend: { label: string; avgMs: number | null; tokPerSec: number | null }[];
    pricingMissingModels: string[];
  };
  tool: {
    trend: { label: string; calls: number; successRate: number; avgMs: number | null }[];
    rank: { tool: string; calls: number; coveredN: number; successRate: number; avgMs: number | null; p50Ms: number | null; p95Ms: number | null; p99Ms: number | null }[];
  };
  agent: {
    trend: { label: string; avgTools: number; avgModels: number; avgSteps: number | null }[];
    tokenRank: { name: string; tokens: number }[];
    callRank: { name: string; traces: number }[];
    unitTokenRank: { name: string; traces: number; avgTokens: number }[];
    skillRank: { skill: string; calls: number }[];
  };
  orchestration: {
    complexityHist: CountBucket[];
    collab: { nodes: { id: string; degree: number }[]; edges: { from: string; to: string; weight: number }[]; traceCount: number; truncated: boolean };
  };
}

export interface FleetReliability {
  filters: { platforms: string[]; agents: string[] };
  kpi: { totalTraces: number; faultTraces: number; faultRate: number; recoveredTraces: number; recoveryRate: number; unrecoveredTraces: number };
  trend: { label: string; faults: number; recovered: number }[];
  severity: CountBucket[];
  modes: { kind: string; total: number; recovered: number; unrecovered: number }[];
  agents: { name: string; platform: string; traces: number; faults: number; faultRate: number; recoveryRate: number }[];
  failureSupplement: {
    failAgents: { name: string; total: number; fail: number; errorRate: number }[];
    errTypes: { tool: CountBucket[]; judge: CountBucket[] };
  };
  recentFaultTraces: {
    taskId: string; executionId: string; traceId?: string; agent: string; platform: string;
    faultMode: string; recoveryStatus: 'recovered' | 'unrecovered'; ts: string;
  }[];
}

export interface FleetAgent {
  name: string;
  found: boolean;
  currency: string;
  stats: { traces: number; successRate: number; totalTokens: number; p95Latency: number; cost: number; toolCalls: number; toolErrorRate: number; llmCalls: number };
  trend: { label: string; calls: number; tokens: number; latencyP95: number; cost: number; avgTools: number | null; avgModels: number | null; avgSteps: number | null }[];
  topModels: { model: string; calls: number; tokens: number }[];
  toolMix: { tool: string; calls: number; errN: number }[];
  errTypes: { tool: CountBucket[]; judge: CountBucket[] };
  slowTraces: SlowRun[];
}

export function createFleetDrilldown(transport: typeof fetch = fetch) {
  async function read<T>(projectId: string, action: string, params: URLSearchParams, signal?: AbortSignal) {
    const payload = await requestJson(transport,
      `/v1/projects/${encodeURIComponent(projectId)}/observation/fleet/${action}?${params}`, signal);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw createUiError("web.errors.fleetDrilldown.apiResponseError", "WEB_API_RESPONSE_ERROR");
    }
    return payload as T;
  }

  return {
    breakdowns(projectId: string, window: FleetWindow, signal?: AbortSignal) {
      return read<FleetBreakdowns>(projectId, 'breakdowns', new URLSearchParams({ window }), signal);
    },
    reliability(projectId: string, window: FleetWindow, platform?: string, agent?: string, signal?: AbortSignal) {
      const params = new URLSearchParams({ window });
      if (platform) params.set('platform', platform);
      if (agent) params.set('agent', agent);
      return read<FleetReliability>(projectId, 'reliability', params, signal);
    },
    agent(projectId: string, window: FleetWindow, name: string, signal?: AbortSignal) {
      return read<FleetAgent>(projectId, 'agent', new URLSearchParams({ window, name }), signal);
    },
  };
}
