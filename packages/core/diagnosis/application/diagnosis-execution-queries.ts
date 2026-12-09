import { createHash } from 'node:crypto';
import type { TraceDiagnosisRecords } from '../interfaces/internal/trace-diagnosis-records';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ObservationBrowserService } from '../../observation/interfaces/observation-browser-service';
import type { DiagnosisExecutionQueryService } from '../interfaces/diagnosis-execution-query-service';
import { diagnosisError } from '../validation/diagnosis-input';
export function createDiagnosisExecutionQueries(options: {
  browser: Pick<ObservationBrowserService, 'listExecutions' | 'getTraceListStatistics' | 'executionSets'>;
  records: Pick<TraceDiagnosisRecords,'executionIndexBatch'|'acknowledgeExecutionIndex'>;
  analyzerKeys(context: WorkspaceContext): Promise<readonly string[]>;
}): DiagnosisExecutionQueryService {
  const setKey=(key:string)=>'diagnosis:'+createHash('sha256').update(key).digest('hex');
  async function selection(context:WorkspaceContext) {
    const index=options.browser.executionSets;
    if(!index) throw diagnosisError('DIAGNOSIS_INDEX_UNAVAILABLE','unavailable','The diagnosis execution index is unavailable.',true);
    // Batches and checkpoints are persisted: another server can continue after a crash.
    // Acknowledge only after an idempotent analytical append succeeds.
    for(let batch=0;batch<64;batch++) {
      context.signal?.throwIfAborted();
      const next=await options.records.executionIndexBatch(context,256);
      if(next.entries.length) {
        await index.append(context,next.entries.map(entry=>({...entry,key:setKey(entry.key)})));
        await options.records.acknowledgeExecutionIndex(context,next.from,next.to);
      }
      if(next.to===next.revision) return {keys:(await options.analyzerKeys(context)).map(setKey),revision:next.to};
    }
    throw diagnosisError('DIAGNOSIS_INDEX_CATCHING_UP','unavailable','The diagnosis execution index is catching up. Please retry shortly.',true);
  }
  return { async list(context, query) {
    const { diagnosis = 'all', ...filters } = query;
    if (!['all', 'unreviewed'].includes(diagnosis) || !Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > 200 ||
        query.page !== undefined && (!Number.isSafeInteger(query.page) || query.page < 1 || !Number.isSafeInteger(query.page * query.limit) || !!query.cursor))
      throw diagnosisError('DIAGNOSIS_INVALID_INPUT', 'invalid-input', 'Use a valid diagnosis filter and bounded page.');
    context.signal?.throwIfAborted();
    const excludeExecutionSets = diagnosis === 'unreviewed' ? await selection(context) : undefined;
    const request = { ...filters, excludeExecutionSets };
    const [page, statistics] = await Promise.all([
      options.browser.listExecutions(context, request),
      options.browser.getTraceListStatistics(context, request, false),
    ]);
    return { ...page, total: statistics.total };
  } };
}
