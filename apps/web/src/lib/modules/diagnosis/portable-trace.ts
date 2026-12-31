import type { LangfuseTraceNode } from './trace-display/request-messages';
const TRACE_BUNDLE_FORMAT = 'agent-insight.trace-bundle' as const;
const TRACE_BUNDLE_VERSION = 1 as const;
export interface PortableTraceExecution {
    id: string;
    teamAgent?: boolean;
    coverage?: 'native' | 'history' | 'conflict' | 'trace';
    nativeTraceId?: string;
    taskId: string | null;
    query: string | null;
    framework: string | null;
    tokens: number | null;
    cost: number | null;
    latency: number | null;
    toolCallCount: number | null;
    llmCallCount: number | null;
    inputTokens: number | null;
    outputTokens: number | null;
    toolCallErrorCount: number | null;
    cacheReadInputTokens: number | null;
    cacheCreationInputTokens: number | null;
    maxSingleCallTokens: number | null;
    reasoningTokens: number | null;
    timestamp: string;
    model: string | null;
    endpoint: string | null;
    agentName: string | null;
    finalResult: string | null;
    skill: string | null;
    skills: string[];
    invokedSkills: Array<{ name: string; version: number | null }>;
    skillVersion: number | null;
    label: string | null;
    observedAgents: string[];
    parentExecutionId: string | null;
    rootExecutionId: string | null;
    agentSessionId: string | null;
    subagentType: string | null;
    subagentName: string | null;
    isSubagent: boolean;
}

export interface PortableTraceSession {
    taskId: string;
    label: string | null;
    query: string | null;
    startTime: string;
    endTime: string | null;
    interactions: unknown[];
    langfuseTraceNodes?: LangfuseTraceNode[];
    model: string | null;
}

export interface TraceBundleNodeV1 {
    execution: PortableTraceExecution;
    session: PortableTraceSession | null;
}

export interface TraceBundleV1 {
    format: typeof TRACE_BUNDLE_FORMAT;
    version: typeof TRACE_BUNDLE_VERSION;
    exportedAt: string;
    rootExecutionId: string;
    executions: TraceBundleNodeV1[];
}

/** Keep per-execution interaction offsets in the same order as the saved source. */
export function diagnosisTreeSnapshot(bundle: TraceBundleV1) {
    const root = bundle.executions.find(n => n.execution.id === bundle.rootExecutionId)?.execution;
    const team = root?.teamAgent;
    const interactions = bundle.executions.flatMap(({ execution, session }) =>
        (session?.interactions ?? []).map(raw => ({
            ...raw as object,
            ...(execution.id !== bundle.rootExecutionId && { subagent_session_id: execution.taskId }),
            ...(team && execution.teamAgent && {
                teamAgent: true, agent: execution.agentName, teamRoot: root.agentName,
                teamChild: execution.parentExecutionId === bundle.rootExecutionId,
            }),
        })));
    return {
        executionId: bundle.rootExecutionId, source: { timestamp: root?.timestamp },
        sourceExecutionIds: bundle.executions.map(n => n.execution.id), interactions,
        ...(team && { team: { agents: bundle.executions.filter(n => n.execution.teamAgent).length,
            models: bundle.executions.reduce((sum, n) => sum + (n.execution.llmCallCount ?? 0), 0),
            coverage: root.coverage, nativeTraceId: root.nativeTraceId } }),
    };
}
