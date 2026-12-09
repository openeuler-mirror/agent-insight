import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ObservationBrowserService } from '../../observation/interfaces/observation-browser-service';
import type { DiagnosisExecutionQueryService } from '../interfaces/diagnosis-execution-query-service';
import { diagnosisError } from '../validation/diagnosis-input';
export function createDiagnosisExecutionQueries(options: {
  browser: Pick<ObservationBrowserService, 'listExecutions' | 'getTraceListStatistics'>;
  reviewedExecutions(context: WorkspaceContext): Promise<readonly string[]>;
}): DiagnosisExecutionQueryService {
  return { async list(context, query) {
    const { diagnosis = 'all', ...filters } = query;
    if (!['all', 'unreviewed'].includes(diagnosis) || !Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > 200 ||
        query.page !== undefined && (!Number.isSafeInteger(query.page) || query.page < 1 || !Number.isSafeInteger(query.page * query.limit) || !!query.cursor))
      throw diagnosisError('DIAGNOSIS_INVALID_INPUT', 'invalid-input', 'Use a valid diagnosis filter and bounded page.');
    context.signal?.throwIfAborted();
    // This reads distinct keys only, never task documents or report bodies.
    const excludeExecutionIds = diagnosis === 'unreviewed' ? await options.reviewedExecutions(context) : undefined;
    const request = { ...filters, excludeExecutionIds };
    const [page, statistics] = await Promise.all([
      options.browser.listExecutions(context, request),
      options.browser.getTraceListStatistics(context, request, false),
    ]);
    return { ...page, total: statistics.total };
  } };
}
