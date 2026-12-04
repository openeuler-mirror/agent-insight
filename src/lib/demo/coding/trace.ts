import { compatibleRequest } from '@/lib/storage-core/compat';
import { getCoreExperimentContext, requireCoreExperimentContext } from '@/lib/storage-core/experiments';
import { readAgentDebugExecution, exportAgentDebugTraceBundle } from '@/lib/diagnosis/core-trace';
import { requestCore } from '@/lib/storage-core/server';

export async function demoTraceRequest(target: string, method = 'GET', body?: unknown, query: Record<string, string> = {}) {
  const context = requireCoreExperimentContext();
  const url = new URL(context.request.url);
  url.search = new URLSearchParams(query).toString();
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
  const { actor, options } = requireCoreExperimentContext();
  let cursor: string | undefined;
  let count = 0;
  const seen = new Set<string>();
  do {
    const query = new URLSearchParams({ workspace_id: actor.workspace, limit: '200', ...(cursor ? { cursor } : {}) });
    const { data } = await requestCore('/v1/traces?' + query,
      { token: actor.token, responseLimit: 4 * 1024 * 1024, timeoutMs: 65_000 }, options.fetcher || fetch);
    if (!Array.isArray(data.items)) throw Object.assign(new Error('无法读取示例 Trace 数量'), { status: 503 });
    for (const row of data.items as Array<{ attributes_json?: string }>) {
      const attributes = row.attributes_json ? JSON.parse(row.attributes_json) as Record<string, unknown> : {};
      if (!attributes.is_subagent && !attributes.isSubagent) count++;
    }
    const next = data.next_cursor;
    if (next !== null && next !== undefined && (typeof next !== 'string' || !next || seen.has(next))) {
      throw Object.assign(new Error('Trace 分页游标无效'), { status: 503 });
    }
    cursor = typeof next === 'string' ? next : undefined;
    if (cursor) seen.add(cursor);
  } while (cursor);
  return count;
}

export { exportAgentDebugTraceBundle };
