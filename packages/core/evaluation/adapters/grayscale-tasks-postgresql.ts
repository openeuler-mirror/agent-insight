import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { ReadSession, TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import { requestError } from '../validation/evaluation-request-input';
import type { GrayscaleTaskDefinition, GrayscaleTaskRepository } from '../interfaces/internal/grayscale-tasks';

type Owner = { projectId: string; workspaceId: string; ownerId: string };
type Lookup = Owner & { id: string };
type Operation = Owner & { key: string; fingerprint: string };
type Row = { task_id: string; definition_json: string; request_digest: string; task_name: string; task_description: string | null; created_at: Date };
const scope = (ctx: WorkspaceContext): Owner => ({ projectId: ctx.projectId, workspaceId: ctx.workspaceId, ownerId: ctx.principalId });
const args = (q: Owner) => [q.projectId, q.workspaceId, q.ownerId];
const owned = 'project_id=$1 AND workspace_id=$2 AND owner_id=$3';
const keyed = owned + ' AND task_id=$4';
const idArgs = (q: Lookup) => [...args(q), q.id];
const read = statement<'read', Lookup, Row>('read', 'evaluation.grayscale-get', 'SELECT * FROM evaluation_grayscale_tasks WHERE ' + keyed, idArgs);
const list = statement<'read', Owner, Row>('read', 'evaluation.grayscale-list',
  'SELECT * FROM evaluation_grayscale_tasks WHERE ' + owned + ' ORDER BY created_at DESC,task_id DESC LIMIT 100', args);
const previous = statement<'read', Operation, Row>('read', 'evaluation.grayscale-replay',
  'SELECT * FROM evaluation_grayscale_tasks WHERE ' + owned + ' AND operation_key=$4', q => [...args(q), q.key]);
const insert = statement<'write', Operation & { definition: GrayscaleTaskDefinition }, Row>('write', 'evaluation.grayscale-create',
  `INSERT INTO evaluation_grayscale_tasks(project_id,workspace_id,owner_id,task_id,operation_key,request_digest,definition_json,task_name,task_description)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING *`,
  q => [...args(q), q.definition.id, q.key, q.fingerprint, JSON.stringify(q.definition),
    q.definition.taskName, q.definition.taskDescription ?? null]);
const rename = statement<'write', Lookup & { name: string; description?: string }, Row>('write', 'evaluation.grayscale-rename',
  'UPDATE evaluation_grayscale_tasks SET task_name=$5,task_description=COALESCE($6,task_description) WHERE ' + keyed + ' RETURNING *',
  q => [...idArgs(q), q.name, q.description ?? null]);
function unpack(row: Row): GrayscaleTaskDefinition {
  return { ...JSON.parse(row.definition_json) as GrayscaleTaskDefinition, taskName: row.task_name,
    taskDescription: row.task_description ?? undefined, createdAt: new Date(row.created_at).toISOString() };
}

export function createGrayscaleTaskRecords(runner: TransactionRunner<WorkspaceContext>): GrayscaleTaskRepository {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.grayscale');
  const replayCreateOperation = storage.snapshot('replay-create',
    (db, context, key: string, fingerprint: string) =>
      replay(db, { ...scope(context), key, fingerprint }));
  const getOperation = storage.snapshot('get', async (db, context, id: string) => {
    const [row] = await db.query(read, { ...scope(context), id });
    return row && unpack(row);
  });
  const listOperation = storage.snapshot('list', async (db, context) => (await db.query(list, scope(context))).map(unpack));
  const createOperation = storage.transaction('create',
    async (db, context, definition: GrayscaleTaskDefinition, key: string, fingerprint: string) => {
      const query = { ...scope(context), definition, key, fingerprint };
      const [row] = (await db.execute(insert, query)).rows;
      if (row) return unpack(row);
      const prior = await replay(db, query);
      if (!prior) throw new Error('Grayscale task id was not unique');
      return prior;
    });
  const renameOperation = storage.transaction('rename',
    async (db, context, id: string, name: string, description: string | undefined) => {
      const [row] = (await db.execute(rename, { ...scope(context), id, name, description })).rows;
      return row && unpack(row);
    });

  async function replay(db: ReadSession, query: Operation) {
    const [row] = await db.query(previous, query);
    if (!row) return;
    if (row.request_digest !== query.fingerprint) throw requestError('EVALUATION_REQUEST_CONFLICT', 'conflict', '幂等键已用于其他任务。');
    return unpack(row);
  }
  return {
    previous: replayCreateOperation,
    get: getOperation,
    list: listOperation,
    create: createOperation,
    rename: renameOperation,
  };
}
