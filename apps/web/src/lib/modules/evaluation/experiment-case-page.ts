import { benchmarkCaseStates, benchmarkVerdicts, type BenchmarkCaseState, type BenchmarkVerdict } from '../../api/modules/evaluation/benchmark';

export const experimentCasePageSizes: readonly number[] = [10, 20, 50, 100];

export interface ExperimentCasePage {
  focus?: string;
  cursors: string[];
  limit?: number;
  page?: number;
  caseStatus?: BenchmarkCaseState;
  caseVerdict?: BenchmarkVerdict;
}

export type ExperimentCaseLocation = { id: string; caseId: string; returnPage?: ExperimentCasePage };

export function experimentCaseHref(id: string, caseId: string, casePage = '') {
  return '/experiments/' + encodeURIComponent(id) + '/cases/' + encodeURIComponent(caseId) + (casePage ? '?' + casePage : '');
}

export function experimentBackLink(fromCase?: ExperimentCaseLocation) {
  if (!fromCase) return { href: '/experiments', labelKey: 'evaluation.experimentNavigation.backToList' } as const;
  const query = casePageParams({ cursors: [], ...fromCase.returnPage, focus: fromCase.caseId });
  return {
    href: '/experiments/' + encodeURIComponent(fromCase.id) + '?' + query,
    labelKey: 'evaluation.experimentNavigation.backToDetails',
  } as const;
}

export type ExperimentCasePageQuery = {
  focusCaseId?: string | string[];
  caseCursor?: string | string[];
  caseLimit?: string | string[];
  casePageSize?: string | string[];
  casePage?: string | string[];
  caseStatus?: string | string[];
  caseVerdict?: string | string[];
};

export function experimentCasePage({ focusCaseId, caseCursor, caseLimit, casePageSize, casePage, caseStatus, caseVerdict }: ExperimentCasePageQuery): ExperimentCasePage {
  const cursors = Array.isArray(caseCursor) ? caseCursor : caseCursor ? [caseCursor] : [];
  const rawLimit = caseLimit ?? casePageSize;
  const limit = typeof rawLimit === 'string' ? Number(rawLimit) : 0;
  const page = typeof casePage === 'string' && /^\d+$/.test(casePage) ? Number(casePage) : 0;
  const status = benchmarkCaseStates.find(value => value === caseStatus);
  const verdict = benchmarkVerdicts.find(value => value === caseVerdict);
  return {
    focus: typeof focusCaseId === 'string' && focusCaseId.length <= 300 ? focusCaseId : undefined,
    cursors: cursors.slice(0, 50).filter(cursor => cursor && cursor.length <= 512),
    limit: Number.isSafeInteger(limit) && limit >= 1 && limit <= 100 ? limit : undefined,
    ...(Number.isSafeInteger(page) && page >= 1 && { page }),
    ...(status && { caseStatus: status }),
    ...(verdict && { caseVerdict: verdict }),
  };
}

export function casePageParams(page: ExperimentCasePage): URLSearchParams {
  const query = new URLSearchParams();
  if (page.focus) query.set('focusCaseId', page.focus);
  if (page.page !== undefined) query.set('casePage', String(page.page));
  if (page.limit) query.set(page.page === undefined ? 'caseLimit' : 'casePageSize', String(page.limit));
  if (page.caseStatus) query.set('caseStatus', page.caseStatus);
  if (page.caseVerdict) query.set('caseVerdict', page.caseVerdict);
  for (const cursor of page.cursors) query.append('caseCursor', cursor);
  return query;
}
