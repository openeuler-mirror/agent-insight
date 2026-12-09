import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ErrorReporter } from '../../foundation/common/errors/app-error';
import type { ClaimedEvaluationTask, EvaluationTaskRecords } from '../interfaces/internal/evaluation-task-records';

export function createEvaluationTaskWorker(records: EvaluationTaskRecords, reporter: ErrorReporter, leaseMs: number,
  handlers: Readonly<Record<string, (context: WorkspaceContext, task: ClaimedEvaluationTask) => Promise<unknown>>>) {
  return async (context: WorkspaceContext) => {
    const task = await records.claim(context, Object.keys(handlers), leaseMs);
    if (!task) return false;
    const cancel = new AbortController();
    const signal = context.signal ? AbortSignal.any([context.signal, cancel.signal]) : cancel.signal;
    let renewing: Promise<void> | undefined;
    const interval = setInterval(() => {
      if (renewing || signal.aborted) return;
      renewing = records.renew(context, task, leaseMs).then(active => { if (!active) cancel.abort(); })
        .catch(() => cancel.abort()).finally(() => { renewing = undefined; });
    }, Math.max(1, Math.floor(leaseMs / 3)));
    try {
      const result = await handlers[task.kind]({ ...context, signal }, task);
      if (!signal.aborted) await records.finish(context, task, { result });
    } catch (error) {
      if (!signal.aborted) {
        const { response } = reporter.capture(error, { requestId: context.requestId, module: task.kind, jobId: task.id });
        await records.finish(context, task, { error: response });
      }
    } finally {
      clearInterval(interval);
      await renewing;
    }
    return true;
  };
}
