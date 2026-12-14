import { compatibleRequest } from '@/lib/storage-core/compat';
import { getCoreExperimentContext, requireCoreExperimentContext } from '@/lib/storage-core/experiments';
import { readAgentDebugExecution, exportAgentDebugTraceBundle } from '@/lib/diagnosis/core-trace';

export async function demoTraceRequest(target: string, method = 'GET', body?: unknown, query: Record<string, string> = {}) {
  const context = requireCoreExperimentContext();
  const url = new URL(context.request.url);
  url.search = new URLSearchParams({ ...query, workspace_id: context.actor.workspace }).toString();
  const response = await compatibleRequest(new Request(url, {
    method, headers: context.request.headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), target, Object.keys(query), context.options);
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(value.error || '示例 Trace 请求失败'), { status: response.status });
  return value;
}

export async function demoExecution(ref: { taskId: string } | { executionId: string }) {
  if (!getCoreExperimentContext()) return null;
  try { return (await readAgentDebugExecution(ref)).execution; }
  catch (error) {
    const { status, code } = error as { status?: number; code?: string };
    if ([403, 404].includes(status || 0)
      || (status === 409 && code === 'TRACE_READ_CHANGED')
      || (status === 503 && ['TRACE_INDEXING', 'CORE_BUSY'].includes(code || ''))) return null;
    throw error;
  }
}

export async function demoTraceCount() {
  const { actor } = requireCoreExperimentContext();
  const value = await demoTraceRequest('/v1/compat/observe/data', 'GET', undefined, {
    traceUser: actor.username,
    paginated: '1',
    listPart: 'stats',
  });
  const count = value?.stats?.total;
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
    throw Object.assign(new Error('无法读取示例 Trace 数量'), { status: 503 });
  }
  return count;
}

export { exportAgentDebugTraceBundle };
