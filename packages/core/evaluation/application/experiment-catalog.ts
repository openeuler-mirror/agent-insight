import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { BenchmarkService } from '../interfaces/benchmark-service';
import { experimentError } from '../validation/experiment-input';
import type { ExperimentCatalogService, ExperimentListQuery, ExperimentService } from '../interfaces/experiment-service';

export type ExperimentListIndex = (context: WorkspaceContext, query: ExperimentListQuery) => Promise<{
  readonly entries: readonly { id: string; benchmark: boolean }[];
  readonly total: number;
}>;

export function createExperimentCatalog(
  experiments: Pick<ExperimentService, 'list'>,
  benchmark?: Pick<BenchmarkService, 'listExperiments'>,
  index?: ExperimentListIndex,
): ExperimentCatalogService {
  return {
    async listExperiments(context, query) {
      if (query && (!Number.isSafeInteger(query.offset) || query.offset < 0 ||
          !Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > 100)) {
        throw experimentError('EXPERIMENT_PAGE_INVALID', 'invalid-input', '实验列表分页参数无效。');
      }
      if (query && index) {
        const { entries, total } = await index(context, query);
        const ordinaryIds = entries.filter(entry => !entry.benchmark).map(entry => entry.id);
        const benchmarkIds = entries.filter(entry => entry.benchmark).map(entry => entry.id);
        const [ordinary, benchmarks] = await Promise.all([
          ordinaryIds.length ? experiments.list(context, ordinaryIds) : [],
          benchmarkIds.length ? benchmark?.listExperiments(context, benchmarkIds) ?? [] : [],
        ]);
        const byId = new Map([...ordinary, ...benchmarks].map(item => [item.id, item]));
        return { items: entries.flatMap(entry => byId.get(entry.id) ?? []), total };
      }

      const [ordinary, benchmarks] = await Promise.all([experiments.list(context), benchmark?.listExperiments(context) ?? []]);
      const items = [...benchmarks, ...ordinary];
      if (!query) return { items };
      items.sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id));
      return { items: items.slice(query.offset, query.offset + query.limit), total: items.length };
    },
  };
}
