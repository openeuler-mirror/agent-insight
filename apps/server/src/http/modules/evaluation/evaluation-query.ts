import { experimentError } from '../../../../../../packages/core/evaluation/validation/experiment-input';
import type { ExperimentListQuery } from '../../../../../../packages/core/evaluation/interfaces/experiment-service';

export function experimentListQuery(query: URLSearchParams): ExperimentListQuery | undefined {
  const limit = query.get('limit');
  const offset = query.get('offset');
  const search = query.get('search')?.trim();
  const kind = query.get('kind');
  const taskId = query.get('taskId');
  const group = query.get('group');
  if ((search && search.length > 128) || (taskId && !/^[a-zA-Z0-9_-]{1,128}$/.test(taskId)) ||
      (kind && !['dataset', 'trace', 'benchmark', 'skill', 'optimization'].includes(kind)) ||
      (group && group !== 'task') || (taskId && group)) {
    throw experimentError('EXPERIMENT_FILTER_INVALID', 'invalid-input', '实验列表筛选项无效。');
  }
  if (limit === null && offset === null && !search && !kind && !group && !taskId) return undefined;
  if ((limit !== null && !/^\d+$/.test(limit)) || (offset !== null && !/^\d+$/.test(offset))) {
    throw experimentError('EXPERIMENT_PAGE_INVALID', 'invalid-input', '实验列表分页参数无效。');
  }
  return { limit: Number(limit ?? 20), offset: Number(offset ?? 0),
    ...(search && { search }), ...(taskId && { taskId }), ...(group && { group: 'task' }),
    ...(kind && { kind: kind as ExperimentListQuery['kind'] }) };
}

export function experimentReportOptions(query: URLSearchParams) {
  const includeBaseline = query.get('includeBaseline');
  if (includeBaseline !== null && includeBaseline !== 'true' && includeBaseline !== 'false') {
    throw experimentError('EXPERIMENT_REPORT_QUERY_INVALID', 'invalid-input', '实验报告的基线趋势参数无效。');
  }
  return { includeBaseline: includeBaseline === 'true' };
}
