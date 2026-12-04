import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { ReadSession, TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import { requestError } from '../validation/evaluation-request-input';
import type { TriggerSet } from '../interfaces/specialized-evaluation-service';

type Scope = { projectId: string; workspaceId: string; ownerId: string; skillId: string };
type Operation = Scope & { key: string; fingerprint: string };
type Row = { payload_json: string; request_digest?: string };
const scope = (ctx: WorkspaceContext, skillId: string): Scope =>
  ({ projectId: ctx.projectId, workspaceId: ctx.workspaceId, ownerId: ctx.principalId, skillId });
const args = (a: Scope) => [a.projectId, a.workspaceId, a.ownerId, a.skillId];
const opArgs = (a: Operation) => [...args(a), a.key];
const where = 'project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND skill_id=$4';
const reserve = statement<'write', Scope, never>('write', 'evaluation.trigger-sets-reserve',
  'INSERT INTO evaluation_trigger_sets(project_id,workspace_id,owner_id,skill_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING', args);
const lock = statement<'lock', Scope, { next_version: number }>('lock', 'evaluation.trigger-sets-lock',
  'SELECT next_version FROM evaluation_trigger_sets WHERE ' + where, args);
const version = statement<'write', Scope, never>('write', 'evaluation.trigger-sets-next-version',
  'UPDATE evaluation_trigger_sets SET next_version=next_version+1 WHERE ' + where, args);
const list = statement<'read', Scope, Row>('read', 'evaluation.trigger-sets-list',
  'SELECT payload_json FROM evaluation_trigger_set_versions WHERE ' + where + ' AND deleted_at IS NULL ORDER BY version DESC LIMIT 100', args);
const get = statement<'read', Scope & { setId: string }, Row>('read', 'evaluation.trigger-sets-get',
  'SELECT payload_json FROM evaluation_trigger_set_versions WHERE ' + where + ' AND set_id=$5 AND deleted_at IS NULL',
  a => [...args(a), a.setId]);
const replay = statement<'read', Operation, Row>('read', 'evaluation.trigger-set-replay',
  'SELECT payload_json,request_digest FROM evaluation_trigger_set_operations WHERE ' + where + ' AND operation_key=$5', opArgs);
const saveOp = statement<'write', Operation & { value: TriggerSet }, never>('write', 'evaluation.trigger-set-save-operation',
  'INSERT INTO evaluation_trigger_set_operations(project_id,workspace_id,owner_id,skill_id,operation_key,request_digest,payload_json) ' +
    'VALUES ($1,$2,$3,$4,$5,$6,$7)', a => [...opArgs(a), a.fingerprint, JSON.stringify(a.value)]);
const insert = statement<'write', Scope & { value: TriggerSet }, never>('write', 'evaluation.trigger-sets-insert',
  'INSERT INTO evaluation_trigger_set_versions(project_id,workspace_id,owner_id,skill_id,set_id,version,payload_json) VALUES($1,$2,$3,$4,$5,$6,$7)',
  a => [...args(a), a.value.id, a.value.version, JSON.stringify(a.value)]);
const update = statement<'write', Scope & { value: TriggerSet }, never>('write', 'evaluation.trigger-sets-update',
  'UPDATE evaluation_trigger_set_versions SET payload_json=$6 WHERE ' + where + ' AND set_id=$5 AND deleted_at IS NULL',
  a => [...args(a), a.value.id, JSON.stringify(a.value)]);
const remove = statement<'write', Scope, never>('write', 'evaluation.trigger-sets-delete',
  'UPDATE evaluation_trigger_set_versions SET deleted_at=clock_timestamp() WHERE ' + where + ' AND deleted_at IS NULL', args);

function unpack(row: Row | undefined) { return row ? JSON.parse(row.payload_json) as TriggerSet : undefined; }
const conflict = () => requestError('SKILL_EVALUATION_CONFLICT', 'conflict', '评测集版本或操作编号已变更。');

export function createTriggerSetRecords(runner: TransactionRunner<WorkspaceContext>) {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.trigger-set');
  const previousOperation = storage.snapshot('previous',
    (db, ctx, id: string, key: string, fingerprint: string) =>
      prior(db, { ...scope(ctx, id), key, fingerprint }));
  const listOperation = storage.snapshot('list',
    async (db, ctx, id: string) =>
      (await db.query(list, scope(ctx, id))).map(row => unpack(row)!));
  const getOperation = storage.snapshot('get',
    async (db, ctx, id: string, setId: string) =>
      unpack((await db.query(get, { ...scope(ctx, id), setId }))[0]));
  const saveOperation = storage.transaction('save',
    async (
      db, _context,
      selection: Scope,
      key: string,
      fingerprint: string,
      replaceId: string | undefined,
      make: (version: number, latest?: TriggerSet) => TriggerSet,
    ) => {
      await db.execute(reserve, selection);
      const [head] = await db.lockRows(lock, selection, 'exclusive');
      const operation = { ...selection, key, fingerprint };
      const saved = await prior(db, operation);
      if (saved) return saved;
      const last = replaceId === undefined ? undefined : unpack((await db.query(list, selection))[0]);
      if (replaceId !== undefined && (!last || last.id !== replaceId)) throw conflict();
      const value = make(head.next_version, last);
      if (last) await db.execute(update, { ...selection, value });
      else {
        await db.execute(insert, { ...selection, value });
        await db.execute(version, selection);
      }
      await db.execute(saveOp, { ...operation, value });
      return value;
    });
  const removeOperation = storage.transaction('remove', async (db, _context, selection: Scope) => {
    await db.execute(reserve, selection);
    await db.lockRows(lock, selection, 'exclusive');
    await db.execute(remove, selection);
  });

  async function prior(db: ReadSession, key: Operation) {
    const [saved] = await db.query(replay, key);
    if (saved && saved.request_digest !== key.fingerprint) throw conflict();
    return unpack(saved);
  }
  return {
    previous: previousOperation,
    list: listOperation,
    get: getOperation,
    async save(ctx: WorkspaceContext, id: string, key: string, fingerprint: string,
      make: (version: number, latest?: TriggerSet) => TriggerSet, replaceId?: string) {
      const selection = scope(ctx, id);
      return saveOperation(ctx, selection, key, fingerprint, replaceId, make);
    },
    remove: async (ctx: WorkspaceContext, id: string) => {
      const selection = scope(ctx, id);
      await removeOperation(ctx, selection);
    },
  };
}
