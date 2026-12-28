import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import type { ExperimentListQuery } from '../interfaces/experiment-service';

interface ListSelector extends ExperimentListQuery {
  projectId: string; workspaceId: string; principalId: string; includeBenchmark: boolean; includeWorkbench: boolean;
}
interface ListIndexRow { experiment_id: string; source: string; total: string }
const owner = 'project_id=$1 AND workspace_id=$2 AND owner_id=$3';
const experiments = [
  "SELECT experiment_id, created_at, 'ordinary' AS source, name, NULL AS skill, NULL AS task,",
  " CASE WHEN view_plan_json::json->>'mode'='score_only' THEN 'trace' ELSE 'dataset' END AS kind",
  ' FROM evaluation_experiments WHERE ' + owner + ' AND deleted_at IS NULL',
  ' UNION ALL',
  " SELECT experiment_id, created_at, 'benchmark', record_json::json->'experiment'->>'name', NULL, NULL, 'dataset'",
  ' FROM benchmark_native_experiments WHERE ' + owner + " AND $4::boolean AND (record_json::jsonb->>'deletedAt') IS NULL",
  " AND (record_json::jsonb->'experiment'->'plan'->'agentSkill') IS NULL",
  ' UNION ALL',
  " SELECT experiment_id, created_at, 'workbench', body_json::json->>'name', body_json::json->'asset'->>'name',",
  " body_json::json->'optimization'->>'taskId', CASE WHEN body_json::json->'draft'->>'traceSource'='existing'",
  " THEN 'trace' ELSE 'dataset' END FROM evaluation_workbench_experiments WHERE " + owner + ' AND $5::boolean',
  " AND COALESCE(CAST(body_json::json->>'deleted' AS text),'false') IN ('false','0')",
].join('\n');
const filtered = [
  'SELECT *, ROW_NUMBER() OVER (PARTITION BY CASE WHEN $9::boolean THEN COALESCE(task,experiment_id) ELSE experiment_id END',
  ' ORDER BY created_at DESC, experiment_id DESC) AS task_position FROM (' + experiments + ') AS all_experiments',
  " WHERE ($6='' OR lower(name) LIKE $6 ESCAPE '!' OR lower(skill) LIKE $6 ESCAPE '!' OR lower(task) LIKE $6 ESCAPE '!')",
  " AND ($7='' OR kind=$7 OR ($7='benchmark' AND source='benchmark')",
  " OR ($7='skill' AND skill IS NOT NULL) OR ($7='optimization' AND task IS NOT NULL))",
  " AND ($8='' OR task=$8)",
].join('\n');
const values = (s: ListSelector) => [s.projectId, s.workspaceId, s.principalId, s.includeBenchmark, s.includeWorkbench,
  s.search ? '%' + s.search.toLowerCase().replace(/[!%_]/g, '!$&') + '%' : '', s.kind ?? '', s.taskId ?? '', s.group === 'task'];
const list = statement<'read', ListSelector, ListIndexRow>('read', 'evaluation.experiment-list-index',
  'SELECT experiment_id, source, count(*) OVER() AS total FROM (' + filtered + ') AS candidates WHERE task_position=1' +
  ' ORDER BY created_at DESC, experiment_id DESC OFFSET $10 LIMIT $11',
  selector => [...values(selector), selector.offset, selector.limit]);
const count = statement<'read', ListSelector, { total: string }>('read', 'evaluation.experiment-list-count',
  'SELECT count(*) AS total FROM (' + filtered + ') AS candidates WHERE task_position=1', values);

export function createExperimentListIndex(runner: TransactionRunner<WorkspaceContext>, includeBenchmark: boolean, includeWorkbench = false) {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.experiment-list-index');
  return storage.snapshot('page', async (session, context, page: ExperimentListQuery) => {
    const selector = { ...context, includeBenchmark, includeWorkbench, ...page };
    const entries = await session.query(list, selector);
    const total = entries[0]?.total ?? (page.offset ? (await session.query(count, selector))[0]?.total : 0);
    return { entries: entries.map(({ experiment_id, source }) => ({
      id: experiment_id, benchmark: source === 'benchmark', workbench: source === 'workbench',
    })), total: Number(total ?? 0) };
  });
}
