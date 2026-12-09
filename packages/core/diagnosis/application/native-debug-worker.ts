import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { AgentDebugRecords, NativeDebugKind } from '../interfaces/internal/agent-debug-records';
import type { ExecuteNativeDebugJob, NativeDebugReporter } from '../interfaces/internal/native-debug';

export function createNativeDebugWorker(
  records: AgentDebugRecords, kinds: NativeDebugKind[], reportError: NativeDebugReporter,
  execute: ExecuteNativeDebugJob,
) {
  const leaseMs = 15_000;
  return async (context: WorkspaceContext): Promise<boolean> => {
    const job = await records.claim(context, kinds, leaseMs);
    if (!job) return false;
    const lost = new AbortController();
    const signal = context.signal ? AbortSignal.any([context.signal, lost.signal]) : lost.signal;
    const owner = { ...context, principalId: job.ownerId, requestId: job.requestId, signal };
    let renewal: Promise<void> = Promise.resolve();
    let renewing = false;
    const timer = setInterval(() => {
      if (renewing || signal.aborted) return;
      renewing = true;
      renewal = records.renew(owner, job, leaseMs).then(ok => {
        if (!ok) lost.abort();
      }, () => { lost.abort(); }).finally(() => { renewing = false; });
    }, 2000);
    timer.unref();
    try {
      const result = await execute(owner, job);
      clearInterval(timer);
      await renewal;
      if (!signal.aborted) await records.settle(owner, job, result);
    } catch (error) {
      clearInterval(timer);
      await renewal;
      if (!signal.aborted) await records.settle(owner, job, undefined, reportError(error, owner));
    }
    return true;
  };
}
