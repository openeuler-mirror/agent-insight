import type { BenchmarkService } from '../interfaces/benchmark-service';
import { experimentError } from '../validation/experiment-input';
import type { ExperimentCatalogService, ExperimentService } from '../interfaces/experiment-service';
import type { ExperimentListIndex } from '../interfaces/internal/experiment-catalog';

export function createExperimentCatalog(
  experiments: Pick<ExperimentService, 'list'>,
  benchmark?: Pick<BenchmarkService, 'listExperiments'>,
  index?: ExperimentListIndex,
  workbench?: ExperimentService['list'],
): ExperimentCatalogService {
  return {
    async listExperiments(context, query) {
      if (query && (!Number.isSafeInteger(query.offset) || query.offset < 0 ||
          !Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > 100)) {
        throw experimentError('EXPERIMENT_PAGE_INVALID', 'invalid-input', '实验列表分页参数无效。');
      }
      if (query && index) {
        const { entries, total } = await index(context, query);
        const ordinaryIds = entries.filter(entry => !entry.benchmark && !entry.workbench).map(entry => entry.id);
        const benchmarkIds = entries.filter(entry => entry.benchmark).map(entry => entry.id);
        const skillIds = entries.filter(entry => entry.workbench).map(entry => entry.id);
        const [ordinary, benchmarks, skills] = await Promise.all([
          ordinaryIds.length ? experiments.list(context, ordinaryIds) : [],
          benchmarkIds.length ? benchmark?.listExperiments(context, benchmarkIds) ?? [] : [],
          skillIds.length ? workbench?.(context, skillIds) ?? [] : [],
        ]);
        const byId = new Map([...ordinary, ...benchmarks, ...skills].map(item => [item.id, item]));
        return { items: entries.flatMap(entry => byId.get(entry.id) ?? []), total };
      }

      const [ordinary, benchmarks, skills] = await Promise.all([
        experiments.list(context), benchmark?.listExperiments(context) ?? [], workbench?.(context) ?? [],
      ]);
      const items = [...benchmarks.filter(item => !item.plan.agentSkill), ...ordinary, ...skills];
      if (!query) return { items };
      const search = query.search?.toLowerCase();
      const tasks = new Set<string>();
      const filtered = items.sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id))
        .filter(item => {
          const skill = 'skill' in item ? item.skill : undefined;
          const task = 'optimization' in item ? item.optimization : undefined;
          if (query.taskId && task?.taskId !== query.taskId) return false;
          const kind = item.plan.mode === 'score_only' ? 'trace' : 'dataset';
          if ((query.kind === 'dataset' || query.kind === 'trace') && query.kind !== kind) return false;
          if (query.kind === 'benchmark' && item.plan.mode !== 'benchmark') return false;
          if (query.kind === 'skill' && !skill) return false;
          if (query.kind === 'optimization' && !task) return false;
          if (search && ![item.name, skill?.name, task?.taskId].some(s => s?.toLowerCase().includes(search))) return false;
          if (query.group && task) {
            if (tasks.has(task.taskId)) return false;
            tasks.add(task.taskId);
          }
          return true;
        });
      return { items: filtered.slice(query.offset, query.offset + query.limit), total: filtered.length };
    },
  };
}
