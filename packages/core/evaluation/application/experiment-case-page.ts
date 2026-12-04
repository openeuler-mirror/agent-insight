import { experimentError } from '../validation/experiment-input';

import type { ExperimentCasePageInfo, ExperimentCaseQuery } from '../interfaces/experiment-management-service';

export function selectExperimentCasePage<T extends { readonly id: string }>(
  cases: readonly T[], request?: ExperimentCaseQuery,
): { rows: readonly T[]; pagination: ExperimentCasePageInfo } {
  const caseTotal = cases.length;
  if (!request) return { rows: cases, pagination: { caseTotal } };
  const { cursor, limit, page, focusCaseId } = request;
  const index = focusCaseId ? cases.findIndex(row => row.id === focusCaseId) : -1;
  const numbered = page !== undefined || focusCaseId !== undefined;
  const casePage = numbered
    ? index >= 0 ? Math.floor(index / limit) + 1 : Math.min(page ?? 1, Math.max(1, Math.ceil(caseTotal / limit)))
    : undefined;
  const offset = casePage !== undefined ? (casePage - 1) * limit
    : cursor ? cases.findIndex(row => row.id === cursor) + 1 : 0;
  if (cursor && offset === 0) throw experimentError('EXPERIMENT_CASE_CURSOR_INVALID', 'invalid-input', '无效的实验用例分页游标。');
  const rows = cases.slice(offset, offset + limit);
  return { rows, pagination: { caseTotal, ...(casePage !== undefined && { casePage }),
    ...(offset + rows.length < caseTotal && { nextCursor: rows.at(-1)?.id }) } };
}
