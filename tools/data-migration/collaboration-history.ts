import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../packages/core/foundation/common/context/call-context';
import type { Statement, TransactionRunner } from '../../packages/core/foundation/storage/interfaces/transactional/session';
import { registerTransactions } from '../../packages/core/foundation/storage/runtime/operation-host';
import { defineStatement, readSqlBinding } from '../../packages/core/foundation/storage/runtime/statements';
import { createReportedCollaborationRecords } from '../../packages/core/observation/adapters/reported-collaboration-records';
import type { ObservationService } from '../../packages/core/observation/interfaces/trace-service';
import { parseCollaborationBinding, parseCollaborationEvent } from '../../packages/core/observation/validation/observation-relationship-input';

type Kind = 'collaborationEvent' | 'collaborationBinding';
type Key = WorkspaceContext & { collaborationId: string; lookup: string };
const params = (k: Key) => [k.projectId, k.workspaceId, k.principalId, k.collaborationId, k.lookup];
const where = 'project_id=$1 AND workspace_id=$2 AND principal_id=$3 AND collaboration_id=$4';
const event = defineStatement<'read', Key, {body_json: string}>('read', 'witty.event-readback',
  `SELECT body_json FROM observation_reported_collaboration_events WHERE ${where} AND event_id=$5`, params);
const binding = defineStatement<'read', Key, {body_json: string}>('read', 'witty.binding-readback',
  `SELECT body_json FROM observation_reported_collaboration_bindings WHERE ${where} AND session_key=$5`, params);

function digest(value: unknown) {
  const json = JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item);
  return createHash('sha256').update(json).digest('hex');
}

export function collaborationHistory(runner: TransactionRunner<WorkspaceContext>, observation: Pick<ObservationService,'getTraceDetail'>) {
  // Input is processed serially. The adapter takes its history timestamp through this clock.
  let time = 0;
  // The source clock is ISO UTC. MariaDB's DATETIME operands need the same binding
  // for GREATEST(updated_at, time) as for the collaboration insert.
  const historyRunner: typeof runner = {
    read: (ctx, fn) => runner.read(ctx, fn),
    transaction: (ctx, fn) => runner.transaction(ctx, db => fn({
      ...db, execute<P,R>(statement: Statement<'write',P,R>, input: P) {
        if (statement.name === 'observation.collaboration.touch') {
          const binding = readSqlBinding(statement)!;
          statement = defineStatement<'write',P,R>('write', statement.name, binding.sql, binding.params, { ...binding.maria, utcParams: [5] });
        }
        return db.execute(statement, input);
      },
    })),
  };
  const api = createReportedCollaborationRecords(historyRunner, observation, async () => new Map(), () => time);
  const read = registerTransactions(runner, 'workspace', 'witty.collaboration').snapshot(
    'read', (db, ctx, kind: Kind, collaborationId: string, lookup: string) =>
      db.query(kind === 'collaborationEvent' ? event : binding, { ...ctx, collaborationId, lookup }));
  return {
    async apply(ctx: WorkspaceContext, kind: Kind, raw: unknown, stamp: string) {
      time = Date.parse(stamp);
      if (!Number.isFinite(time)) throw Error('Invalid legacy collaboration timestamp');
      if (kind === 'collaborationEvent') {
        const body = parseCollaborationEvent(raw);
        const saved = await api.recordCollaboration(ctx, body);
        return { collaborationId: body.collaborationId, lookup: body.eventId, digest: digest(body), result: saved.result };
      }
      const body = parseCollaborationBinding(raw);
      const saved = await api.bindCollaboration(ctx, body);
      return { collaborationId: body.collaborationId, lookup: digest(body.sessionId), digest: digest(body), result: saved.result };
    },
    async verify(ctx: WorkspaceContext, kind: Kind, record: { collaborationId: string; lookup: string; digest: string }) {
      const [row] = await read(ctx, kind, record.collaborationId, record.lookup);
      if (!row || digest(JSON.parse(row.body_json)) !== record.digest) throw Error('Collaboration read-back mismatch');
    },
  };
}
