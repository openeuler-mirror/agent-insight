import { createHash } from 'node:crypto';
import { ApplicationError } from '../../common/errors/runtime';
import { registerTransactions } from '../../storage/operation-host';
import { defineStatement as statement } from '../../storage/statements';
import type { TransactionRunner } from '../../storage/storage-interfaces/transaction-session';
import type { ConsoleReplyScope, InteractionReply } from '../console-service';
import type { DialogScope } from '../interactive-service';
import type { WorkspaceContext } from '../../common/context/call-context';

export type ProviderDialog = { provider: string; session: string; request: string; kind: InteractionReply['kind'] };
type Stored = {
  state: 'pending' | 'sending' | 'answered' | 'closed'; kind: ProviderDialog['kind']; expired: boolean; reply_key: string | null;
  reply_digest: string | null; provider: string; provider_session: string; provider_request: string;
};
const owns = 'project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND scope_kind=$4 AND scope_id=$5';
const identified = owns + ' AND request_id=$6';
const scopes = (input: Omit<DialogScope, 'requestId'>) => [input.context.projectId, input.context.workspaceId, input.context.principalId,
  input.scope.kind, input.scope.kind === 'agent-stream' ? input.scope.streamId : input.scope.sessionId];
const params = (input: DialogScope) => [...scopes(input), input.requestId];
const create = statement<'write', DialogScope & ProviderDialog & { ttl: number }, never>('write', 'agent-runtime.interaction.create',
  "INSERT INTO platform_agent_interactions(project_id,workspace_id,owner_id,scope_kind,scope_id,request_id,provider,provider_session,provider_request,kind,expires_at,state) " +
  "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,clock_timestamp()+($11::integer*interval '1 millisecond'),'pending')",
  input => [...params(input), input.provider, input.session, input.request, input.kind, input.ttl]);
const prune = statement<'write', WorkspaceContext, never>('write', 'agent-runtime.interaction.prune',
  "DELETE FROM platform_agent_interactions WHERE project_id=$1 AND workspace_id=$2 AND expires_at<clock_timestamp()-interval '1 day'",
  input => [input.projectId, input.workspaceId]);
const lock = statement<'lock', DialogScope, Stored>('lock', 'agent-runtime.interaction.lock',
  'SELECT state,kind,expires_at<=clock_timestamp() AS expired,reply_key,reply_digest,provider,provider_session,provider_request ' +
  'FROM platform_agent_interactions WHERE ' + identified, params);
const reserve = statement<'write', DialogScope & { key: string; digest: string }, never>('write', 'agent-runtime.interaction.reserve-reply',
  "UPDATE platform_agent_interactions SET state='sending',reply_key=$7,reply_digest=$8 WHERE " + identified,
  input => [...params(input), input.key, input.digest]);
const answer = statement<'write', DialogScope, never>('write', 'agent-runtime.interaction.finish-reply',
  "UPDATE platform_agent_interactions SET state='answered' WHERE " + identified + " AND state='sending'", params);
const timeout = statement<'write', DialogScope, never>('write', 'agent-runtime.interaction.timeout',
  "UPDATE platform_agent_interactions SET state='closed' WHERE " + identified + " AND state='pending'", params);
const close = statement<'write', Omit<DialogScope, 'requestId'> & { session: string }, never>('write', 'agent-runtime.interaction.close',
  "UPDATE platform_agent_interactions SET state='closed' WHERE " + owns + " AND provider_session=$6 AND state='pending'",
  input => [...scopes(input), input.session]);

const error = (code: string, category: 'not-found' | 'conflict', safeMessage: string) =>
  new ApplicationError({ code, category, safeMessage, retryable: false });

export function createPostgresDialogRecords(runner: TransactionRunner<WorkspaceContext>) {
  const operations = registerTransactions(runner, 'workspace', 'foundation.agent-dialog');
  const runCreate = operations.transaction('create', async (db, _context, input: DialogScope & ProviderDialog & { ttl: number; }) => {
    await db.execute(prune, input.context);
    await db.execute(create, input);
  });
  const runReserve = operations.transaction('reserve', async (db, _context, input: DialogScope, reply: InteractionReply, key: string) => {
    const [row] = await db.lockRows(lock, input, 'exclusive');
    if (!row || row.kind !== reply.kind || row.state === 'closed' || row.state === 'pending' && row.expired) {
      throw error('RUNTIME_INTERACTION_NOT_FOUND', 'not-found', 'No pending interaction matches this reply.');
    }
    const digest = createHash('sha256').update(JSON.stringify(reply.reply)).digest('hex');
    if (row.state !== 'pending') {
      if (row.reply_key === key && row.reply_digest === digest) {
        if (row.state === 'answered') return null;
        throw error('RUNTIME_INTERACTION_REPLY_UNCONFIRMED', 'conflict', 'The reply was submitted and its acknowledgement is pending.');
      }
      throw error('RUNTIME_INTERACTION_REPLY_CONFLICT', 'conflict', 'A different reply was already submitted.');
    }
    await db.execute(reserve, { ...input, key, digest });
    return { provider: row.provider, session: row.provider_session, request: row.provider_request, kind: row.kind };
  });
  const runAnswer = operations.transaction('answer', (db, _context, input: DialogScope) => db.execute(answer, input));
  const runTimeout = operations.transaction('timeout', async (db, _context, input: DialogScope) => Boolean((await db.execute(timeout, input)).affectedRows));
  const runClose = operations.transaction('close', (db, context, scope: ConsoleReplyScope, session: string) => db.execute(close, { context, scope, session }));

  return {
    async create(input: DialogScope & ProviderDialog & { ttl: number }) {
      await runCreate(input.context, input);
    },
    reserve(input: DialogScope, reply: InteractionReply, key: string): Promise<ProviderDialog | null> {
      return runReserve(input.context, input, reply, key);
    },
    async answer(input: DialogScope) {
      await runAnswer(input.context, input);
    },
    timeout(input: DialogScope) {
      return runTimeout(input.context, input);
    },
    async close(context: WorkspaceContext, scope: ConsoleReplyScope, session: string) {
      await runClose(context, scope, session);
    },
  };
}
export type DialogRecords = ReturnType<typeof createPostgresDialogRecords>;
