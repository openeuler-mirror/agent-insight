export const experimentCasePageSizes: readonly number[] = [10, 20, 50, 100];

export interface ExperimentCasePage {
  focus?: string;
  cursors: string[];
  limit?: number;
}

export type ExperimentCasePageQuery = {
  focusCaseId?: string | string[];
  caseCursor?: string | string[];
  caseLimit?: string | string[];
  casePageSize?: string | string[];
};

export function experimentCasePage({ focusCaseId, caseCursor, caseLimit, casePageSize }: ExperimentCasePageQuery): ExperimentCasePage {
  const cursors = Array.isArray(caseCursor) ? caseCursor : caseCursor ? [caseCursor] : [];
  const rawLimit = caseLimit ?? casePageSize;
  const limit = typeof rawLimit === 'string' ? Number(rawLimit) : 0;
  return {
    focus: typeof focusCaseId === 'string' && focusCaseId.length <= 300 ? focusCaseId : undefined,
    cursors: cursors.slice(0, 50).filter(cursor => cursor && cursor.length <= 512),
    limit: experimentCasePageSizes.includes(limit) ? limit : undefined,
  };
}

export function casePageParams(page: ExperimentCasePage): URLSearchParams {
  const query = new URLSearchParams();
  if (page.focus) query.set('focusCaseId', page.focus);
  if (page.limit) query.set('caseLimit', String(page.limit));
  for (const cursor of page.cursors) query.append('caseCursor', cursor);
  return query;
}
