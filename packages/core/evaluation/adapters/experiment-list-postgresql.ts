import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import type { ExperimentListQuery } from '../interfaces/experiment-service';

interface ListSelector { projectId: string; workspaceId: string; principalId: string; includeBenchmark: boolean }
interface ListIndexRow { experiment_id: string; benchmark: boolean; total: string }
const owner = 'project_id=$1 AND workspace_id=$2 AND owner_id=$3';
const experiments = `
  SELECT experiment_id, created_at, false AS benchmark FROM evaluation_experiments WHERE ${owner} AND deleted_at IS NULL
  UNION ALL
  SELECT experiment_id, created_at, true AS benchmark FROM benchmark_native_experiments
  WHERE ${owner} AND $4::boolean AND (record_json::jsonb->>'deletedAt') IS NULL
    AND (record_json::jsonb->'experiment'->'plan'->'agentSkill') IS NULL`;
const values = ({ projectId, workspaceId, principalId, includeBenchmark }: ListSelector) => [projectId, workspaceId, principalId, includeBenchmark];
const list = statement<'read', ListSelector & ExperimentListQuery, ListIndexRow>('read', 'evaluation.experiment-list-index', `
  SELECT experiment_id, benchmark, count(*) OVER() AS total FROM (${experiments}) AS candidates
  ORDER BY created_at DESC, experiment_id DESC, benchmark ASC OFFSET $5 LIMIT $6`,
selector => [...values(selector), selector.offset, selector.limit]);
const count = statement<'read', ListSelector, { total: string }>('read', 'evaluation.experiment-list-count',
  `SELECT count(*) AS total FROM (${experiments}) AS candidates`, values);

export function createExperimentListIndex(runner: TransactionRunner<WorkspaceContext>, includeBenchmark: boolean) {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.experiment-list-index');
  return storage.snapshot('page', async (session, context, page: ExperimentListQuery) => {
    const selector = { ...context, includeBenchmark };
    const entries = await session.query(list, { ...selector, ...page });
    const total = entries[0]?.total ?? (page.offset ? (await session.query(count, selector))[0]?.total : 0);
    return { entries: entries.map(({ experiment_id, benchmark }) => ({ id: experiment_id, benchmark })), total: Number(total ?? 0) };
  });
}
