import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { defineStatement as stmt } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner, WriteSession } from '../../foundation/storage/interfaces/transactional/session';
import type { ExecutionAnnotation, ExecutionAnnotationPatch, ExecutionAnnotationStore } from '../application/execution-annotations';

type Scope = Pick<WorkspaceContext, 'projectId'|'workspaceId'|'principalId'>;
type Single = Scope & { executionId: string };
type Patch = Single & { patch: ExecutionAnnotationPatch };
type Row = { execution_id: string; query_text: string|null; label: string|null; feedback_json: string|null; final_result: string|null; rejudge_job_id: string|null };
const table = 'observation_execution_annotations';
const fields = 'execution_id,query_text,label,feedback_json,final_result,rejudge_job_id';
const scopeColumns = 'project_id,workspace_id,principal_id';
const where = 'project_id=$1 AND workspace_id=$2 AND principal_id=$3';
const scopeParams = (value: Scope) => [value.projectId,value.workspaceId,value.principalId];
const key = (value: Single) => [...scopeParams(value),value.executionId];

const byIds = stmt<'read', Scope & { executionIds: readonly string[] }, Row>('read', 'observation.annotations.by-execution',
  `SELECT ${fields} FROM ${table} WHERE ${where} AND execution_id=ANY($4::varchar[])`,
  value => [...scopeParams(value),[...value.executionIds]]);
const reserve = stmt<'write', Single, never>('write', 'observation.annotations.reserve',
  `INSERT INTO ${table} (${scopeColumns},execution_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, key);
const change = stmt<'write', Patch, Row>('write', 'observation.annotations.patch',
  `UPDATE ${table} SET query_text=COALESCE($5,query_text),label=COALESCE($6,label),feedback_json=COALESCE($7,feedback_json),
    final_result=COALESCE($8,final_result),rejudge_job_id=COALESCE($9,rejudge_job_id)
   WHERE ${where} AND execution_id=$4 RETURNING ${fields}`,
  value => [...key(value), 'query' in value.patch ? value.patch.query : null, 'label' in value.patch ? value.patch.label : null,
    'userFeedback' in value.patch ? JSON.stringify(value.patch.userFeedback) : null,
    'finalResult' in value.patch ? value.patch.finalResult : null,
    'rejudgeJobId' in value.patch ? value.patch.rejudgeJobId : null]);

const decode = (row: Row): ExecutionAnnotation => ({
  query: row.query_text ?? undefined, label: row.label ?? undefined,
  finalResult: row.final_result ?? undefined, rejudgeJobId: row.rejudge_job_id ?? undefined,
  userFeedback: row.feedback_json === null ? undefined : JSON.parse(row.feedback_json),
});

export function createExecutionAnnotationRecords(db: TransactionRunner<WorkspaceContext>): ExecutionAnnotationStore & { patchIn: typeof patchIn } {
  const operations = registerTransactions(db, 'workspace', 'observation.annotations');
  const runList = operations.snapshot('list', (storage, context, executionIds: readonly string[]) => storage.query(byIds, { ...context, executionIds }));
  const runPatch = operations.transaction('patch', (storage, context, executionId: string, patch: ExecutionAnnotationPatch) => patchIn(storage, context, executionId, patch));

  async function patchIn(storage: WriteSession, context: WorkspaceContext, executionId: string, patch: ExecutionAnnotationPatch) {
    const input = { ...context, executionId, patch };
    await storage.execute(reserve, input);
    const [row] = (await storage.execute(change, input)).rows;
    return decode(row);
  }

  return {
    patchIn,
    async list(context, executionIds) {
      if (!executionIds.length) return new Map();
      const rows = await runList(context, executionIds);
      return new Map(rows.map(row => [row.execution_id,decode(row)]));
    },
    patch: (context, executionId, patch) => runPatch(context, executionId, patch),
  };
}
