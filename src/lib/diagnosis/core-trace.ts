import { DiagnosisError } from '@/lib/diagnosis/contracts';
import { readTraceExecution } from '@/lib/storage-core/evidence';
import { requireCoreExperimentContext } from '@/lib/storage-core/experiments';
import type { CoreTraceRecorder } from '@/lib/engine/evaluation/evaluator-execution-recorder';
import { requestCore } from '@/lib/storage-core/server';
import type { AgentDebugWorkHandle } from './core-run';
import { TRACE_BUNDLE_MAX_BYTES, validateTraceBundle } from '@/lib/trace-transfer';

export function isUnavailableTrace(error: unknown) {
  return error !== null && typeof error === 'object' && 'status' in error && (error.status === 403 || error.status === 404);
}

export async function readAgentDebugExecution(ref: { executionId: string } | { taskId: string }) {
  const { request, options } = requireCoreExperimentContext();
  try {
    return (await readTraceExecution(request, ref, options)).evidence;
  } catch (error) {
    if (isUnavailableTrace(error)) throw new DiagnosisError('找不到轨迹', 404);
    throw error;
  }
}

export async function exportAgentDebugTraceBundle(executionId: string) {
  const { actor, options } = requireCoreExperimentContext();
  const params = new URLSearchParams({ workspace_id: actor.workspace, executionId });
  try {
    const { data } = await requestCore('/v1/compat/observe/traces/export?' + params,
      { token: actor.token, responseLimit: TRACE_BUNDLE_MAX_BYTES + 1024, timeoutMs: 120_000 }, options.fetcher || fetch);
    return validateTraceBundle(data.value);
  } catch (error) {
    if (isUnavailableTrace(error)) throw new DiagnosisError('找不到轨迹', 404);
    throw error;
  }
}

export function agentDebugTraceRecorder(parentTraceId: string, handle?: AgentDebugWorkHandle): CoreTraceRecorder {
  const { actor, options } = requireCoreExperimentContext();
  const query = new URLSearchParams({ workspace_id: actor.workspace });
  const context = handle ? {
    diagnosis_run_id: handle.diagnosis_id, diagnosis_attempt_id: handle.attempt_id,
    diagnosis_fence: handle.fence, diagnosis_lease_owner: handle.lease_owner,
  } : { parent_trace_id: parentTraceId };
  return async payload => {
    const { data } = await requestCore('/v1/compat/observe/agent-traces?' + query, {
      token: actor.token, method: 'POST', timeoutMs: 295_000, responseLimit: 1024 * 1024,
      body: JSON.stringify({ ...payload, context }),
    }, options.fetcher || fetch);
    const receipt = data.value as { state?: string; task_id?: string } | undefined;
    if (receipt?.state !== 'indexed' || receipt.task_id !== payload.record.task_id) {
      throw new DiagnosisError('诊断执行轨迹尚未入库', 503);
    }
  };
}
