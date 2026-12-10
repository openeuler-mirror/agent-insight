import { createHash } from 'node:crypto';
import type { TraceDiagnosisRecords } from '../interfaces/internal/trace-diagnosis-records';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ObservationBrowserService } from '../../observation/interfaces/observation-browser-service';
import type { DiagnosisExecutionQueryService } from '../interfaces/diagnosis-execution-query-service';
import { diagnosisError } from '../validation/diagnosis-input';
// Observation owns its opaque page cursor. Diagnosis only pins the membership
// version around it; Observation still checks query parameters and caller scope.
function executionCursor(cursor: string): { revision: string; cursor: string } {
  try {
    if (!/^[A-Za-z0-9_-]{1,16384}$/.test(cursor)) throw Error();
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!value || value.version !== 1 || typeof value.revision !== 'string' ||
        !/^(0|[1-9]\d{0,19})$/.test(value.revision) || BigInt(value.revision) > 18446744073709551615n ||
        typeof value.cursor !== 'string' || !value.cursor || value.cursor.length > 8192) throw Error();
    return { revision: value.revision, cursor: value.cursor };
  } catch {
    throw diagnosisError('DIAGNOSIS_INVALID_INPUT', 'invalid-input', 'The diagnosis cursor is invalid for this query.');
  }
}
export function createDiagnosisExecutionQueries(options: {
  browser: Pick<ObservationBrowserService, 'listExecutions' | 'getTraceListStatistics' | 'executionSets'>;
  records: Pick<TraceDiagnosisRecords,'executionIndexBatch'|'acknowledgeExecutionIndex'>;
  analyzerKeys(context: WorkspaceContext): Promise<readonly string[]>;
}): DiagnosisExecutionQueryService {
  const setKey=(key:string)=>'diagnosis:'+createHash('sha256').update(key).digest('hex');
  async function selection(context:WorkspaceContext, revision?:string) {
    const index=options.browser.executionSets;
    if(!index) throw diagnosisError('DIAGNOSIS_INDEX_UNAVAILABLE','unavailable','The diagnosis execution index is unavailable.',true);
    if(revision !== undefined) return {keys:(await options.analyzerKeys(context)).map(setKey),revision};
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
    const pinned = diagnosis === 'unreviewed' && filters.cursor !== undefined ? executionCursor(filters.cursor) : undefined;
    const excludeExecutionSets = diagnosis === 'unreviewed' ? await selection(context, pinned?.revision) : undefined;
    const request = { ...filters, ...(pinned && {cursor:pinned.cursor}), excludeExecutionSets };
    const [page, statistics] = await Promise.all([
      options.browser.listExecutions(context, request),
      options.browser.getTraceListStatistics(context, request, false),
    ]);
    const nextCursor = excludeExecutionSets && page.nextCursor
      ? Buffer.from(JSON.stringify({version:1,revision:excludeExecutionSets.revision,cursor:page.nextCursor})).toString('base64url')
      : page.nextCursor;
    return { ...page, ...(nextCursor && {nextCursor}), total: statistics.total };
  } };
}
