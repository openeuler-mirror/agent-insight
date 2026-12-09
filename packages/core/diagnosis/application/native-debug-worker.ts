import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { Logger } from '../../foundation/common/logging/logger';
import type { ApiError } from '../../foundation/common/errors/safe-error';
import type { TraceDiagnosisRecords, NativeDebugKind, StoredNativeDebugJob } from '../adapters/trace-diagnosis-run-records';

export interface NativeDebugModel {
  (context: WorkspaceContext, prompt: string): Promise<{ text: string; modelLabel?: string } | undefined>;
}
export interface NativeDebugReporter {
  (error: unknown, context: WorkspaceContext, jobId?: string): ApiError;
}
export interface ReadDebugSkill {
  (context: WorkspaceContext, name: string, version?: number): Promise<{ content: string }>;
}

export function createNativeDebugWorker(
  records: TraceDiagnosisRecords, kinds: NativeDebugKind[], reportError: NativeDebugReporter,
  execute: (context: WorkspaceContext, job: StoredNativeDebugJob) => Promise<unknown>,
  diagnostics?: { logger: Logger; instanceId: string },
) {
  const leaseMs = 15_000;
  return async (context: WorkspaceContext): Promise<boolean> => {
    const job = await records.claim(context, kinds, leaseMs);
    if (!job) return false;
    const fields = { requestId: job.requestId, jobId: job.id, module: 'diagnosis', instanceId: diagnostics?.instanceId };
    diagnostics?.logger.log('info', 'Diagnosis job claimed', fields, { operation: 'diagnosis.claim' });
    const lost = new AbortController();
    const signal = context.signal ? AbortSignal.any([context.signal, lost.signal]) : lost.signal;
    const owner = { ...context, principalId: job.ownerId, requestId: job.requestId, signal };
    async function recordLostLease(operation: 'diagnosis.renew' | 'diagnosis.settle') {
      // The cancellation signal belongs to the attempt; read persisted state with a bounded independent signal.
      const current = await records.job({ ...owner, signal: AbortSignal.timeout(2000) }, job.kind, job.id).catch(() => undefined);
      const cancelled = current?.status === 'skipped';
      diagnostics?.logger.log(cancelled ? 'info' : 'warn', cancelled ? 'Diagnosis job cancelled' : 'Diagnosis lease lost',
        { ...fields, ...(!cancelled && { code: 'TRACE_DIAGNOSIS_LEASE_LOST' }) }, { operation: cancelled ? 'diagnosis.cancelled' : operation });
    }
    let renewal: Promise<void> = Promise.resolve();
    let renewing = false;
    const timer = setInterval(() => {
      if (renewing || signal.aborted) return;
      renewing = true;
      renewal = records.renew(owner, job, leaseMs).then(async ok => {
        if (!ok) {
          lost.abort();
          await recordLostLease('diagnosis.renew');
        }
      }, () => {
        diagnostics?.logger.log('warn', 'Diagnosis lease renewal failed', { ...fields, code: 'TRACE_DIAGNOSIS_LEASE_RENEW_FAILED' }, { operation: 'diagnosis.renew' });
        lost.abort();
      }).finally(() => { renewing = false; });
    }, 2000);
    timer.unref();
    try {
      const result = await execute(owner, job);
      clearInterval(timer);
      await renewal;
      if (!signal.aborted) {
        const saved = await records.settle(owner, job, result);
        if (saved) diagnostics?.logger.log('info', 'Diagnosis result saved', fields, { operation: 'diagnosis.settle' });
        else await recordLostLease('diagnosis.settle');
      }
    } catch (error) {
      clearInterval(timer);
      await renewal;
      if (!signal.aborted) await records.settle(owner, job, undefined, reportError(error, owner, job.id));
    }
    return true;
  };
}
