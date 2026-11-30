import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ApiError } from '../../foundation/common/errors/safe-error';
import type { AgentDebugRecords, NativeDebugKind, StoredNativeDebugJob } from '../adapters/agent-debug-records';

export interface NativeDebugModel {
  (context: WorkspaceContext, prompt: string): Promise<{ text: string; modelLabel?: string } | undefined>;
}
export interface NativeDebugReporter {
  (error: unknown, context: WorkspaceContext): ApiError;
}
export interface ReadDebugSkill {
  (context: WorkspaceContext, name: string, version?: number): Promise<{ content: string }>;
}

export function createNativeDebugWorker(
  records: AgentDebugRecords, kinds: NativeDebugKind[], reportError: NativeDebugReporter,
  execute: (context: WorkspaceContext, job: StoredNativeDebugJob) => Promise<unknown>,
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
