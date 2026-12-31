import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { defineStatement as sql } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner, WriteSession } from '../../foundation/storage/interfaces/transactional/session';
import type { OptimizationSessionSummary } from '../interfaces/skill-optimization-service';
import { missing, skillWorkspaceError } from '../validation/skill-workspace-input';
import type { OptimizationSessionTransactionalRecords, StoredOptimizationSession } from '../interfaces/internal/skill-optimization-sessions';

type SessionDetails = Pick<StoredOptimizationSession, 'messages' | 'iterations' | 'base' | 'plan' | 'applied' | 'draftSequence' | 'diagnosisSource' | 'diagnosisRunId' | 'opening' | 'closed'>;

type Scope = { projectId: string; workspaceId: string; principalId: string };
type SessionKey = Scope & { id: string };
type SummaryRow = { id: string; title: string; skill_name: string; base_version: number; updated_at: string };
type SessionRow = SummaryRow & { details: string; revision: number };
const owner = 'project_id=$1 AND workspace_id=$2 AND owner_id=$3';
const columns = 'id, title, skill_name, base_version, updated_at';
const values = (input: Scope) => [input.projectId, input.workspaceId, input.principalId];
const keyValues = (input: SessionKey) => [...values(input), input.id];
const details = (record: StoredOptimizationSession) => JSON.stringify({
  base: record.base, messages: record.messages, iterations: record.iterations, plan: record.plan, applied: record.applied, draftSequence: record.draftSequence,
  diagnosisSource: record.diagnosisSource, diagnosisRunId: record.diagnosisRunId, opening: record.opening, closed: record.closed,
} satisfies SessionDetails);
const byId = 'SELECT ' + columns + ', details, revision FROM optimization_sessions WHERE ' + owner + ' AND id=$4';
const read = sql<'read', SessionKey, SessionRow>('read', 'optimization.sessions.read', byId, keyValues);
// Only return the plan inputs, never historical chat, credentials or generated files.
const plans = sql<'read', Scope & { diagnosisId: string }, SummaryRow & { baseline: string; items: string; constraints: string | null }>(
  'read', 'optimization.sessions.team-plans',
  'SELECT ' + columns + ", details::jsonb->>'base' AS baseline, details::jsonb->'plan'->>'items' AS items," +
  " details::jsonb->'diagnosisSource'->>'constraints' AS constraints FROM optimization_sessions WHERE " + owner +
  " AND details::jsonb->'diagnosisSource'->>'id'=$4 AND details::jsonb->>'closed' IS NULL" +
  " AND details::jsonb->'plan'->>'items' IS NOT NULL ORDER BY updated_at DESC, id DESC LIMIT 200",
  input => [...values(input), input.diagnosisId]);
const lock = sql<'lock', SessionKey, SessionRow>('lock', 'optimization.sessions.lock', byId, keyValues);
const insert = sql<'write', Scope & { record: StoredOptimizationSession }, never>('write', 'optimization.sessions.insert',
  `INSERT INTO optimization_sessions (project_id, workspace_id, owner_id, id, skill_id, skill_name, base_version, title, updated_at, details)
   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING`,
  ({ record, ...input }) => [...values(input), record.id, record.base.id, record.skillName, record.baseVersion, record.title,
    record.updatedAt, details(record)]);
const save = sql<'write', Scope & { record: StoredOptimizationSession }, never>('write', 'optimization.sessions.save',
  'UPDATE optimization_sessions SET title=$5, updated_at=$6, revision=revision+1, details=$7 WHERE ' + owner + ' AND id=$4',
  ({ record, ...input }) => [...keyValues({ ...input, id: record.id }), record.title, record.updatedAt, details(record)]);

function summary(row: SummaryRow): OptimizationSessionSummary {
  return { id: row.id, title: row.title, skillName: row.skill_name, baseVersion: row.base_version, updatedAt: row.updated_at };
}

function fromRow(row: SessionRow | undefined): StoredOptimizationSession {
  if (!row) throw missing();
  const parsed = JSON.parse(row.details) as SessionDetails;
  if (parsed.closed) throw missing();
  return { ...summary(row), ...parsed, revision: row.revision };
}

export function createSkillOptimizationSessionRecords(runner: TransactionRunner<WorkspaceContext>): OptimizationSessionTransactionalRecords {
  const operations = registerTransactions(runner, 'workspace', 'optimization.skill-sessions');
  const listTeamPlans = operations.snapshot('team-plans', async (db, context, diagnosisId: string) =>
    (await db.query(plans, { ...context, diagnosisId })).flatMap(row => {
      const items: NonNullable<StoredOptimizationSession['plan']>['items'] = JSON.parse(row.items);
      const findings = items.flatMap(item => item.sourceFinding ? [item.sourceFinding.index] : []);
      if (!findings.length || findings.length !== items.length) return [];
      return [{ id: row.id, name: row.skill_name, version: row.base_version, updatedAt: row.updated_at,
        skill: JSON.parse(row.baseline), selection: { findings, constraints: row.constraints ?? undefined } }];
    }));
  const runInsert = operations.transaction('insert', async (db, context, record: StoredOptimizationSession) => {
    await db.execute(insert, { ...context, record });
  });
  const runRead = operations.snapshot('read', async (db, context, id: string) =>
    fromRow((await db.query(read, { ...context, id }))[0]));
  async function updateIn<Result>(
    db: WriteSession, context: WorkspaceContext, id: string,
    work: (session: StoredOptimizationSession) => Result | Promise<Result>,
  ) {
    const record = fromRow((await db.lockRows(lock, { ...context, id }, 'exclusive'))[0]);
    record.updatedAt = new Date().toISOString();
    const result = await work(record);
    const size = Buffer.byteLength(details(record));
    if (size > 16 * 1024 * 1024) {
      throw skillWorkspaceError('SESSION_SIZE_LIMIT', 'payload-too-large', 'The optimization session exceeds the storage limit.');
    }
    await db.execute(save, { ...context, record });
    return result;
  }
  return {
    updateIn,
    listTeamPlans: (context, id) => listTeamPlans(context, id),
    insert: (context, record) => runInsert(context, record),
    read: (context, id) => runRead(context, id),
  };
}
