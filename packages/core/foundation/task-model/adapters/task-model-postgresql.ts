import { randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../common/context/call-context';
import { ApplicationError } from '../../common/errors/runtime';
import { registerTransactions } from '../../storage/runtime/operation-host';
import { defineStatement as statement } from '../../storage/runtime/statements';
import type { TransactionRunner, WriteSession } from '../../storage/interfaces/transactional/session';
import type { SessionDraft, TaskModelRecords } from '../application/native-task-model';
import { taskModelError } from '../task-model-input';
import type { ModelProtocolPath, ModelProxySummary, TaskModelCompleted } from '../task-model-service';

type Scope = WorkspaceContext & { taskId: string };
type Call = Scope & { id: string };
type SessionRow = { session_json: string; created_at: Date; sealed_at: Date | null; result_json: string | null; expired: boolean };
type CallRow = { call_id: string; input_text: string; created_at: Date; ended_at: Date; result_json: string | null };
const owns = 'project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND task_id=$4';
const values = (input: Scope) => [input.projectId, input.workspaceId, input.principalId, input.taskId];
const callValues = (input: Call) => [...values(input), input.id];
const fields = 'session_json,created_at,sealed_at,result_json,expires_at<=clock_timestamp() AS expired';
const lockSession = statement<'lock', Scope, SessionRow>('lock', 'task-model.session.lock',
  'SELECT ' + fields + ' FROM platform_task_model_sessions WHERE ' + owns, values);
const addSession = statement<'write', Scope & { draft: SessionDraft }, never>('write', 'task-model.session.create',
  `INSERT INTO platform_task_model_sessions(project_id,workspace_id,owner_id,task_id,session_json,expires_at)
     VALUES ($1,$2,$3,$4,$5,clock_timestamp()+interval '1 hour') ON CONFLICT DO NOTHING`,
  input => [...values(input), JSON.stringify(input.draft)]);
const callCount = statement<'read', Scope, { count: number | string; active: number | string }>('read', 'task-model.calls.count',
  'SELECT count(*)::integer AS count, count(*) FILTER (WHERE ended_at IS NULL AND lease_until>clock_timestamp())::integer AS active ' +
  'FROM platform_task_model_calls WHERE ' + owns, values, {
    sql: `SELECT count(*)::integer AS count, COUNT(IF(ended_at IS NULL AND lease_until>CURRENT_TIMESTAMP(6),1,NULL)) AS active
      FROM platform_task_model_calls
      WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND task_id=$4`
  });
const addCall = statement<'write', Call & { input: string }, never>('write', 'task-model.call.reserve',
  `INSERT INTO platform_task_model_calls(project_id,workspace_id,owner_id,task_id,call_id,input_text,lease_until)
    VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp()+interval '150 seconds')`,
  input => [...callValues(input), input.input]);
const settle = statement<'write', Call & { result?: ModelProxySummary }, never>('write', 'task-model.call.settle',
  'UPDATE platform_task_model_calls SET ended_at=clock_timestamp(),result_json=$6 WHERE ' + owns +
  ' AND call_id=$5 AND ended_at IS NULL AND lease_until>clock_timestamp()',
  input => [...callValues(input), input.result ? JSON.stringify(input.result) : null]);
const expireCalls = statement<'write', Scope, never>('write', 'task-model.call.expire',
  'UPDATE platform_task_model_calls SET ended_at=lease_until WHERE ' + owns +
  ' AND ended_at IS NULL AND lease_until<=clock_timestamp()', values);
const readCalls = statement<'read', Scope, CallRow>('read', 'task-model.calls.snapshot',
  'SELECT call_id,input_text,created_at,ended_at,result_json FROM platform_task_model_calls WHERE ' + owns +
  ' ORDER BY created_at,call_id', values);
const seal = statement<'write', Scope, { sealed_at: Date }>('write', 'task-model.session.seal',
  'UPDATE platform_task_model_sessions SET sealed_at=clock_timestamp() WHERE ' + owns + ' RETURNING sealed_at', values);
const save = statement<'write', Scope & { result: TaskModelCompleted }, never>('write', 'task-model.session.archive',
  'UPDATE platform_task_model_sessions SET result_json=$5 WHERE ' + owns + ' AND sealed_at IS NOT NULL AND result_json IS NULL',
  input => [...values(input), JSON.stringify(input.result)]);

const notFound = () => taskModelError('TASK_MODEL_NOT_FOUND', 'not-found', 'Task model session not found.');
const closed = () => taskModelError('TASK_MODEL_SESSION_CLOSED', 'conflict', 'The task model session is closed.');
const busy = () => new ApplicationError({ code: 'TASK_MODEL_CALL_IN_PROGRESS', category: 'conflict',
  safeMessage: 'Wait for the active model call before archiving this task.', retryable: true });

export function createPostgresTaskModelRecords(runner: TransactionRunner<WorkspaceContext>): TaskModelRecords {
  const operations = registerTransactions(runner, 'workspace', 'foundation.task-model');
  const runStart = operations.transaction('start', async (db, context, taskId: string, draft: SessionDraft) => {
    const scope = { ...context, taskId };
    await db.execute(addSession, { ...scope, draft });
    const stored = await locked(db, scope);
    const session = JSON.parse(stored.session_json) as SessionDraft;
    if (session.input.query !== draft.input.query || session.input.label !== draft.input.label || session.input.model !== draft.input.model ||
      session.configuration.configId !== draft.configuration.configId || session.configuration.ownerId !== draft.configuration.ownerId ||
      session.configuration.model !== draft.configuration.model || session.configuration.protocol !== draft.configuration.protocol) {
      throw taskModelError('TASK_MODEL_START_CONFLICT', 'conflict', 'Retry with the same task model settings.');
    }
    return session;
  });
  const runReserveCall = operations.transaction('reserve-call', async (db, context, taskId: string, path: ModelProtocolPath, input: string) => {
    const scope = { ...context, taskId };
    const stored = await locked(db, scope);
    if (stored.sealed_at || stored.expired) throw closed();
    const { configuration } = JSON.parse(stored.session_json) as SessionDraft;
    if (path !== configuration.protocol) {
      throw taskModelError('TASK_MODEL_PROTOCOL_MISMATCH', 'invalid-input', 'The task model uses a different provider protocol.');
    }
    const usage = await callUsage(db, scope);
    if (usage.count >= 32) throw taskModelError('TASK_MODEL_LIMIT', 'capacity', 'This task reached its model call limit.');
    if (usage.active >= 2) throw busy();
    const id = randomUUID();
    await db.execute(addCall, { ...scope, id, input });
    return { id, configuration };
  });
  const runSettleCall = operations.transaction('settle-call', async (db, context, taskId: string, id: string, result: ModelProxySummary | undefined) => {
    const scope = { ...context, taskId };
    const found = await locked(db, scope);
    return !found.sealed_at && Boolean((await db.execute(settle, { ...scope, id, result })).affectedRows);
  });
  const runPrepareArchive = operations.transaction('prepare-archive', async (db, context, taskId: string) => {
    const scope = { ...context, taskId };
    const row = await locked(db, scope);
    if (row.result_json) return JSON.parse(row.result_json) as TaskModelCompleted;
    let sealed = row.sealed_at;
    if (!sealed) {
      const usage = await callUsage(db, scope);
      if (usage.active > 0) throw busy();
      await db.execute(expireCalls, scope);
      const [updated] = (await db.execute(seal, scope)).rows;
      sealed = updated.sealed_at;
    }
    return { session: JSON.parse(row.session_json) as SessionDraft, createdAt: row.created_at.toISOString(), sealedAt: sealed.toISOString(),
      calls: (await db.query(readCalls, scope)).map(call => ({ id: call.call_id, input: call.input_text,
        start: call.created_at.toISOString(), end: call.ended_at.toISOString(),
        result: call.result_json ? JSON.parse(call.result_json) as ModelProxySummary : undefined })) };
  });
  const runComplete = operations.transaction('complete', async (db, context, taskId: string, result: TaskModelCompleted) => {
    const scope = { ...context, taskId };
    const row = await locked(db, scope);
    if (row.result_json) return JSON.parse(row.result_json) as TaskModelCompleted;
    if (!row.sealed_at) throw new Error('Attempted to archive an unsealed task model session.');
    await db.execute(save, { ...scope, result });
    return result;
  });

  async function callUsage(db: WriteSession, scope: Scope) {
    const [row] = await db.query(callCount, scope);
    return { count: Number(row.count), active: Number(row.active) };
  }

  async function locked(db: WriteSession, scope: Scope) {
    const [stored] = await db.lockRows(lockSession, scope, 'exclusive');
    if (!stored) throw notFound();
    return stored;
  }

  return {
    start(context, taskId, draft) {
      return runStart(context, taskId, draft);
    },
    reserveCall(context, taskId, path, input) {
      return runReserveCall(context, taskId, path, input);
    },
    async settleCall(context, taskId, id, result) {
      const saved = await runSettleCall(context, taskId, id, result);
      if (!saved && result) throw taskModelError('TASK_MODEL_CALL_EXPIRED', 'conflict', 'The model call expired before its result could be recorded.');
    },
    prepareArchive(context, taskId) {
      return runPrepareArchive(context, taskId);
    },
    complete(context, taskId, result) {
      return runComplete(context, taskId, result);
    },
  };
}
