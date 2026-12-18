import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { defineStatement } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import type { CodingDemoRecords } from '../interfaces/internal/coding-demo-records';
import type { DemoSessionView } from '../interfaces/types';

type Key = { project: string; workspace: string; owner: string; id: string };
type Row = { payload_json: string };
type Stored = Key & { session: DemoSessionView };
const keys = ({ project, workspace, owner, id }: Key) => [project, workspace, owner, id];
const scope = 'project_id=$1 AND workspace_id=$2 AND owner_id=$3';
const select = 'SELECT payload_json FROM coding_demo_sessions WHERE ' + scope;
const active = defineStatement<'read', Key, Row>('read', 'coding-demo.active', select + ' AND active', key => keys(key).slice(0, 3));
const read = defineStatement<'read', Key, Row>('read', 'coding-demo.read', select + ' AND session_id=$4', keys);
const lock = defineStatement<'lock', Key, Row>('lock', 'coding-demo.lock', select + ' AND session_id=$4', keys);
const insert = defineStatement<'write', Stored, never>('write', 'coding-demo.insert',
  'INSERT INTO coding_demo_sessions(project_id,workspace_id,owner_id,session_id,payload_json) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
  input => [...keys(input), JSON.stringify(input.session)]);
const update = defineStatement<'write', Stored, never>('write', 'coding-demo.update',
  'UPDATE coding_demo_sessions SET payload_json=$5,active=$6 WHERE ' + scope + ' AND session_id=$4',
  input => [...keys(input), JSON.stringify(input.session), input.session.status !== 'reset']);
const key = (context: WorkspaceContext, id = ''): Key => ({
  project: context.projectId, workspace: context.workspaceId, owner: context.principalId, id,
});
function decode(row?: Row): DemoSessionView | undefined {
  return row && JSON.parse(row.payload_json) as DemoSessionView;
}

export function createCodingDemoRecords(runner: TransactionRunner<WorkspaceContext>): CodingDemoRecords {
  const host = registerTransactions(runner, 'workspace', 'coding-demo');
  return {
    current: host.snapshot('current', async (db, context) => decode((await db.query(active, key(context)))[0])),
    get: host.snapshot('get', async (db, context, id: string) => decode((await db.query(read, key(context, id)))[0])),
    create: host.transaction('create', async (db, context, session: DemoSessionView) => {
      await db.execute(insert, { ...key(context, session.id), session });
      return decode((await db.query(active, key(context)))[0])!;
    }),
    change: host.transaction('change', async (db, context, id: string, change: (session: DemoSessionView) => DemoSessionView) => {
      const scoped = key(context, id);
      const current = decode((await db.lockRows(lock, scoped, 'exclusive'))[0]);
      if (!current) return undefined;
      const next = change(current);
      if (next !== current) await db.execute(update, { ...scoped, session: next });
      return next;
    }),
  };
}
