import { notifyWork } from '../../foundation/storage/runtime/work-notifications';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { ReadSession, TransactionRunner, WriteSession } from '../../foundation/storage/interfaces/transactional/session';
import type { WorkbenchAsset, WorkbenchSession } from '../interfaces/workbench-evaluation-service';
import { nextWorkbenchWork } from '../application/workbench-native-records';
import type {
  NativeWorkbenchExperiment, WorkbenchClaim, WorkbenchOperation, WorkbenchTransactionalRecords,
} from '../interfaces/internal/workbench-native-records';
import { workbenchError } from '../validation/workbench-evaluation-input';

interface Owner { projectId: string; workspaceId: string; ownerId: string }
interface Row { body_json: string }
type Key = Owner & { id: string };
type StoredOp = Owner & WorkbenchOperation;
type StoredExperiment = Key & { experiment: NativeWorkbenchExperiment };
const owned = 'project_id=$1 AND workspace_id=$2 AND owner_id=$3';
const owner = (context: WorkspaceContext): Owner =>
  ({ projectId: context.projectId, workspaceId: context.workspaceId, ownerId: context.principalId });
const ownedValues = (key: Owner) => [key.projectId, key.workspaceId, key.ownerId];
const keyValues = (key: Key) => [...ownedValues(key), key.id];
const opValues = (key: StoredOp) => [...ownedValues(key), key.key];
const missing = () => workbenchError('WORKBENCH_RESOURCE_NOT_FOUND', 'Workbench resource not found.', 'not-found');
const conflict = () => workbenchError('WORKBENCH_IDEMPOTENCY_CONFLICT', 'The operation key was used with a different request.', 'conflict');

const sessions = 'evaluation_workbench_sessions';
const experiments = 'evaluation_workbench_experiments';
const operations = 'evaluation_workbench_operations';
const ownedSession = 'SELECT body_json FROM ' + sessions + ' WHERE ' + owned + ' AND session_id=$4';
const readSession = statement<'read', Key, Row>('read', 'workbench.get-session', ownedSession, keyValues);
const lockSession = statement<'lock', Key, Row>('lock', 'workbench.lock-session', ownedSession, keyValues);
const sessionList = statement<'read', Owner & { diagnosisId?: string }, Row>('read', 'workbench.list-sessions',
  'SELECT body_json FROM ' + sessions + ' WHERE ' + owned +
  " AND ($4::text IS NULL OR body_json::jsonb->>'diagnosisId'=$4) ORDER BY updated_at DESC,session_id DESC LIMIT 200",
  query => [...ownedValues(query), query.diagnosisId ?? null]);
const createSession = statement<'write', Key & { session: WorkbenchSession }, never>('write', 'workbench.create-session',
  'INSERT INTO ' + sessions + '(project_id,workspace_id,owner_id,session_id,body_json) VALUES($1,$2,$3,$4,$5)',
  key => [...keyValues(key), JSON.stringify(key.session)]);
const saveSession = statement<'write', Key & { session: WorkbenchSession }, never>('write', 'workbench.update-session',
  'UPDATE ' + sessions + ' SET body_json=$5,updated_at=clock_timestamp() WHERE ' + owned + ' AND session_id=$4',
  key => [...keyValues(key), JSON.stringify(key.session)]);
const oneExperiment = 'SELECT body_json FROM ' + experiments + ' WHERE ' + owned + ' AND experiment_id=$4';
const readExperiment = statement<'read', Key, Row>('read', 'workbench.get-experiment', oneExperiment, keyValues);
const lockExperiment = statement<'lock', Key, Row>('lock', 'workbench.lock-experiment', oneExperiment, keyValues);
const experimentList = statement<'read', Owner & { name: string; version: number }, Row>('read', 'workbench.list-experiments',
  'SELECT body_json FROM ' + experiments + ' WHERE ' + owned +
  " AND body_json::json->'asset'->>'name'=$4 AND CAST(body_json::json->'asset'->>'version' AS text)=$5" +
  " AND COALESCE(CAST(body_json::json->>'deleted' AS text),'false') IN ('false','0') ORDER BY created_at DESC,experiment_id DESC LIMIT 200",
  key => [...ownedValues(key), key.name, String(key.version)]);
const insertExperiment = statement<'write', StoredExperiment, never>('write', 'workbench.create-experiment',
  'INSERT INTO ' + experiments + '(project_id,workspace_id,owner_id,experiment_id,body_json,due_at) VALUES($1,$2,$3,$4,$5,$6)',
  key => [...keyValues(key), JSON.stringify(key.experiment), nextWorkbenchWork(key.experiment)], { utcParams: [6] });
const saveExperiment = statement<'write', StoredExperiment, never>('write', 'workbench.update-experiment',
  'UPDATE ' + experiments + ' SET body_json=$5,due_at=$6 WHERE ' + owned + ' AND experiment_id=$4',
  key => [...keyValues(key), JSON.stringify(key.experiment), nextWorkbenchWork(key.experiment)], { utcParams: [6] });
const readOp = statement<'read', StoredOp, { request_digest: string; response_json: string }>('read', 'workbench.operation',
  'SELECT request_digest,response_json FROM ' + operations + ' WHERE ' + owned + ' AND operation_key=$4', opValues);
const insertOp = statement<'write', StoredOp & { result: unknown }, never>('write', 'workbench.reserve-operation',
  'INSERT INTO ' + operations + '(project_id,workspace_id,owner_id,operation_key,request_digest,response_json)' +
  ' VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',
  key => [...opValues(key), key.digest, JSON.stringify(key.result)]);
const claimRow = statement<'write', { projectId: string; workspaceId: string; token: string }, Row & { owner_id: string }>('write', 'workbench.claim',
  'WITH picked AS (SELECT owner_id,experiment_id FROM ' + experiments + ' WHERE project_id=$1 AND workspace_id=$2' +
  ' AND due_at<=clock_timestamp() AND (worker_until IS NULL OR worker_until<=clock_timestamp())' +
  ' ORDER BY due_at,experiment_id LIMIT 1 FOR UPDATE SKIP LOCKED) UPDATE ' + experiments + ' item' +
  " SET worker_token=$3,worker_until=clock_timestamp()+interval '30 seconds' FROM picked" +
  ' WHERE item.project_id=$1 AND item.workspace_id=$2 AND item.owner_id=picked.owner_id AND item.experiment_id=picked.experiment_id' +
  ' RETURNING item.body_json,item.owner_id', key => [key.projectId, key.workspaceId, key.token]);
const lockClaim = statement<'lock', Key & { token: string }, Row>('lock', 'workbench.lock-claim',
  oneExperiment + ' AND worker_token=$5 AND worker_until>clock_timestamp()',
  key => [...keyValues(key), key.token]);
const renewClaim = statement<'write', Key & { token: string }, never>('write', 'workbench.renew-claim',
  'UPDATE ' + experiments + " SET worker_until=clock_timestamp()+interval '30 seconds' WHERE " + owned +
  ' AND experiment_id=$4 AND worker_token=$5 AND worker_until>clock_timestamp() AND due_at IS NOT NULL',
  key => [...keyValues(key), key.token]);
const finishClaim = statement<'write', StoredExperiment & { token: string }, never>('write', 'workbench.finish-claim',
  'UPDATE ' + experiments + ' SET body_json=$5,due_at=$6,worker_token=NULL,worker_until=NULL WHERE ' + owned +
  ' AND experiment_id=$4 AND worker_token=$7',
  key => [...keyValues(key), JSON.stringify(key.experiment), nextWorkbenchWork(key.experiment), key.token], { utcParams: [6] });

function parsed<T>(row?: Row): T {
  if (!row) throw missing();
  return JSON.parse(row.body_json) as T;
}
async function replay<R>(session: ReadSession, operation: StoredOp): Promise<R | undefined> {
  const [prior] = await session.query(readOp, operation);
  if (!prior) return undefined;
  if (prior.request_digest !== operation.digest) throw conflict();
  return JSON.parse(prior.response_json) as R;
}
async function saveReceipt<R>(session: WriteSession, operation: StoredOp, result: R): Promise<R> {
  const inserted = await session.execute(insertOp, { ...operation, result });
  if (inserted.affectedRows) return result;
  const prior = await replay<R>(session, operation);
  if (prior === undefined) throw conflict();
  return prior;
}

export function createWorkbenchRecords(runner: TransactionRunner<WorkspaceContext>): WorkbenchTransactionalRecords {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.workbench');
  async function createSessionIn(db: WriteSession, context: WorkspaceContext, session: WorkbenchSession) {
    await db.execute(createSession, { ...owner(context), id: session.id, session });
    return session;
  }
  const createSessionOperation = storage.transaction('create-session', createSessionIn);
  const listSessionsOperation = storage.snapshot('list-sessions',
    async (db, context, diagnosisId?: string) =>
      (await db.query(sessionList, { ...owner(context), diagnosisId })).map(parsed<WorkbenchSession>));
  async function getSessionIn(db: ReadSession, context: WorkspaceContext, id: string) {
    return parsed<WorkbenchSession>((await db.query(readSession, { ...owner(context), id }))[0]);
  }
  const getSessionOperation = storage.snapshot('get-session', getSessionIn);
  const createExperimentOperation = storage.transaction('create-experiment',
    async (db, _context, scope: Owner, operation: WorkbenchOperation, experiment: NativeWorkbenchExperiment) => {
      const result = await saveReceipt(db, { ...scope, ...operation }, experiment);
      if (result.id === experiment.id) {
        await db.execute(insertExperiment, { ...scope, id: experiment.id, experiment });
        if (nextWorkbenchWork(experiment)) await notifyWork(db, 'workbench');
      }
      return result;
    });
  const listExperimentsOperation = storage.snapshot('list-experiments',
    async (db, context, asset: WorkbenchAsset) =>
      (await db.query(experimentList, { ...owner(context), ...asset })).map(parsed<NativeWorkbenchExperiment>));
  const getExperimentOperation = storage.snapshot('get-experiment', async (db, context, id: string) => {
    const row = parsed<NativeWorkbenchExperiment>((await db.query(readExperiment, { ...owner(context), id }))[0]);
    if (row.deleted) throw missing();
    return row;
  });
  const claimOperation = storage.transaction('claim', async (db, context, token: string) => {
    const [row] = (await db.execute(claimRow, { ...context, token })).rows;
    return row ? { token, ownerId: row.owner_id, experiment: parsed<NativeWorkbenchExperiment>(row) } : undefined;
  });
  const renewOperation = storage.transaction('renew', async (db, context, claim: WorkbenchClaim) => {
    const key = { ...owner({ ...context, principalId: claim.ownerId }), id: claim.experiment.id, token: claim.token };
    return (await db.execute(renewClaim, key)).affectedRows > 0;
  });
  const saveClaim = storage.transaction('finish',
    async (
      db, _context,
      key: Key & { token: string },
      update: (experiment: NativeWorkbenchExperiment) => NativeWorkbenchExperiment,
      release: boolean,
    ) => {
      const [row] = await db.lockRows(lockClaim, key, 'exclusive');
      if (!row) return false;
      const current = parsed<NativeWorkbenchExperiment>(row);
      if (!release && (current.cancelled || current.deleted)) return false;
      const experiment = update(current);
      if (release) await db.execute(finishClaim, { ...key, experiment });
      else await db.execute(saveExperiment, { ...key, experiment });
      return true;
    });
  const updateSessionOperation = storage.transaction('update-session', async <R>(
    db: WriteSession, context: WorkspaceContext, id: string,
    update: (session: WorkbenchSession) => { session: WorkbenchSession; result: R },
  ) => {
    const key = { ...owner(context), id };
    const [row] = await db.lockRows(lockSession, key, 'exclusive');
    const result = update(parsed<WorkbenchSession>(row));
    await db.execute(saveSession, { ...key, session: result.session });
    return result.result;
  });
  const replayOperation = storage.snapshot('replay-operation',
    <R>(db: ReadSession, context: WorkspaceContext, operation: WorkbenchOperation) =>
      replay<R>(db, { ...owner(context), ...operation }));
  const changeExperimentOperation = storage.transaction('change-experiment', async <R>(
    db: WriteSession, context: WorkspaceContext, id: string, operation: WorkbenchOperation | undefined,
    update: (experiment: NativeWorkbenchExperiment) => { experiment: NativeWorkbenchExperiment; result: R },
  ) => {
    const key = { ...owner(context), id };
    const [row] = await db.lockRows(lockExperiment, key, 'exclusive');
    const op = operation ? { ...key, ...operation } : undefined;
    const current = parsed<NativeWorkbenchExperiment>(row);
    if (current.deleted) throw missing();
    const saved = op && await replay<R>(db, op);
    if (saved !== undefined) return saved;
    const { result, experiment } = update(current);
    await db.execute(saveExperiment, { ...key, experiment });
    if (!current.cancelled && experiment.cancelled && current.runtime?.deviceSelection) await notifyWork(db, 'device-execution');
    if (nextWorkbenchWork(experiment)) await notifyWork(db, 'workbench');
    if (op) await saveReceipt(db, op, result);
    return result;
  });

  return {
    createSessionIn, getSessionIn,
    async createSession(context, session) {
      await createSessionOperation(context, session);
      return session;
    },
    listSessions: listSessionsOperation,
    getSession: getSessionOperation,
    updateSession: updateSessionOperation,
    operation: replayOperation,
    createExperiment(context, experiment, operation) {
      const scope = owner(context);
      return createExperimentOperation(context, scope, operation, experiment);
    },
    listExperiments: listExperimentsOperation,
    getExperiment: getExperimentOperation,
    changeExperiment: changeExperimentOperation,
    claim: claimOperation,
    renew: renewOperation,
    checkpoint(context, claim, update) {
      const key = { ...owner({ ...context, principalId: claim.ownerId }), id: claim.experiment.id, token: claim.token };
      return saveClaim(context, key, update, false);
    },
    async finish(context, claim, update) {
      const key = { ...owner({ ...context, principalId: claim.ownerId }), id: claim.experiment.id, token: claim.token };
      await saveClaim(context, key, update, true);
    },
  };
}
