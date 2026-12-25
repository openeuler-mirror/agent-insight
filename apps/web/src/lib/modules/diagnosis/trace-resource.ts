import { requestResponse } from '../../api/shared/json-request';
import { buildTracePortrait } from './trace-portrait';
import { signalNames, type Artifacts } from './presentation';
import type { TraceBundleV1 } from './portable-trace';
/** Reads standardized frozen trace artifacts for the shared trace view. */
export async function fetchDiagnosisTraceData(input: string, init?: RequestInit): Promise<Response> {
    const url = new URL(input, 'http://platform.local');
    const base = url.pathname;
    async function artifact<T>(key: string): Promise<T> {
        return (await requestResponse(fetch, base + '/artifacts/' + encodeURIComponent(key), init?.signal ?? undefined)).json();
    }
    const source = await artifact<TraceBundleV1>('source');
    let data: unknown;
    if (url.searchParams.has('tree')) {
        data = { executionId: source.rootExecutionId, source: { timestamp: source.executions[0]?.execution.timestamp }, sourceExecutionIds: source.executions.map(n => n.execution.id),
            interactions: source.executions.flatMap(n => (n.session?.interactions ?? []).map(raw => ({ ...raw as object, ...(n.execution.id !== source.rootExecutionId && { subagent_session_id: n.execution.taskId }) }))) };
    }
    else {
        const trajectory = await artifact<NonNullable<Artifacts['trajectory']>>('trajectory');
        const nodes = await artifact<{
            steps: Parameters<typeof buildTracePortrait>[2];
        }>('nodes').catch(() => null);
        data = { ...buildTracePortrait(source, trajectory.events, nodes?.steps ?? null), signalNames };
    }
    return new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
}
