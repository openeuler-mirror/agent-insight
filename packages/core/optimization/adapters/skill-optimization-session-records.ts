import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { defineStatement as sql } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner, WriteSession } from '../../foundation/storage/interfaces/transactional/session';
import type { OptimizationSessionSummary, SkillFiles, SkillPublication } from '../interfaces/skill-optimization-service';
import { missing, skillWorkspaceError } from '../validation/skill-workspace-input';
import type { OptimizationSessionTransactionalRecords, StoredOptimizationSession } from '../interfaces/internal/skill-optimization-sessions';
import type { PublishOptimizationDraft } from '../interfaces/internal/skill-catalog-records';

type SessionDetails = Pick<StoredOptimizationSession, 'messages' | 'iterations' | 'base' | 'plan' | 'applied' | 'draftSequence' | 'diagnosisSource' | 'diagnosisRunId' | 'opening' | 'closed'>;

type Scope = { projectId: string; workspaceId: string; principalId: string };
type SessionKey = Scope & { id: string };
type VersionKey = Scope & { skillId: string; version: number };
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
const lock = sql<'lock', SessionKey, SessionRow>('lock', 'optimization.sessions.lock', byId, keyValues);
const list = sql<'read', VersionKey, SummaryRow>('read', 'optimization.sessions.list', 'SELECT ' + columns +
  ' FROM optimization_sessions WHERE ' + owner + " AND skill_id=$4 AND base_version=$5 AND COALESCE(CAST(details::json->>'closed' AS TEXT),'false') NOT IN ('true','1') ORDER BY updated_at DESC, id DESC",
  input => [...values(input), input.skillId, input.version]);
const insert = sql<'write', Scope & { record: StoredOptimizationSession }, never>('write', 'optimization.sessions.insert',
  `INSERT INTO optimization_sessions (project_id, workspace_id, owner_id, id, skill_id, skill_name, base_version, title, updated_at, details)
   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING`,
  ({ record, ...input }) => [...values(input), record.id, record.base.id, record.skillName, record.baseVersion, record.title,
    record.updatedAt, details(record)]);
const save = sql<'write', Scope & { record: StoredOptimizationSession }, never>('write', 'optimization.sessions.save',
  'UPDATE optimization_sessions SET title=$5, updated_at=$6, revision=revision+1, details=$7 WHERE ' + owner + ' AND id=$4',
  ({ record, ...input }) => [...keyValues({ ...input, id: record.id }), record.title, record.updatedAt, details(record)]);
const remove = sql<'write', SessionKey, { id: string }>('write', 'optimization.sessions.remove',
  'DELETE FROM optimization_sessions WHERE ' + owner + ' AND id=$4 RETURNING id', keyValues);

function summary(row: SummaryRow): OptimizationSessionSummary {
  return { id: row.id, title: row.title, skillName: row.skill_name, baseVersion: row.base_version, updatedAt: row.updated_at };
}

function fromRow(row: SessionRow | undefined, includeClosed = false): StoredOptimizationSession {
  if (!row) throw missing();
  const parsed = JSON.parse(row.details) as SessionDetails;
  if (parsed.closed && !includeClosed) throw missing();
  return { ...summary(row), ...parsed, revision: row.revision };
}

export function createSkillOptimizationSessionRecords(runner: TransactionRunner<WorkspaceContext>,
  publish: PublishOptimizationDraft): OptimizationSessionTransactionalRecords {
  const operations = registerTransactions(runner, 'workspace', 'optimization.skill-sessions');
  const runList = operations.snapshot('list', async (
    db, context, skillId: string, version: number,
  ) => (await db.query(list, { ...context, skillId, version })).map(summary));
  async function insertIn(db: WriteSession, context: WorkspaceContext, record: StoredOptimizationSession) {
    return Boolean((await db.execute(insert, { ...context, record })).affectedRows);
  }
  const runInsert = operations.transaction('insert', insertIn);
  const runRead = operations.snapshot('read', async (db, context, id: string, includeClosed: boolean = false) => fromRow((await db.query(read, { ...context, id }))[0],includeClosed));
  async function updateIn<Result>(
    db: WriteSession, context: WorkspaceContext, id: string,
    work: (session: StoredOptimizationSession, publish: (files: SkillFiles, summary: string) => Promise<SkillPublication>) => Result | Promise<Result>,
  ) {
    const record = fromRow((await db.lockRows(lock, { ...context, id }, 'exclusive'))[0]);
    record.updatedAt = new Date().toISOString();
    const result = await work(record, (files, summary) => publish(db, context, record.skillName, record.base, files, summary));
    const size = Buffer.byteLength(details(record));
    if (size > 16 * 1024 * 1024) {
      throw skillWorkspaceError('SESSION_SIZE_LIMIT', 'payload-too-large', 'The optimization session exceeds the storage limit.');
    }
    await db.execute(save, { ...context, record });
    return result;
  }
  const runUpdate = operations.transaction('update', updateIn);
  const runRemove = operations.transaction('remove', async (db, context, id: string) => {
    const record = fromRow((await db.lockRows(lock, { ...context, id }, 'exclusive'))[0]);
    if (record.opening) {
      // Retain only the creation receipt so a retry cannot resurrect a closed session.
      const tombstone: StoredOptimizationSession = { ...record, closed: true, title: record.skillName + ' v' + record.baseVersion,
        messages: [], iterations: [], plan: undefined, applied: {}, draftSequence: 0, diagnosisSource: undefined, diagnosisRunId: undefined };
      await db.execute(save, { ...context, record: tombstone });
    } else if (!(await db.execute(remove, { ...context, id })).affectedRows) throw missing();
  });

  return {
    insertIn, updateIn,
    async list(context: WorkspaceContext, skillId: string, version: number) {
      return runList(context, skillId, version);
    },
    async insert(context: WorkspaceContext, record: StoredOptimizationSession) {
      await runInsert(context, record);
    },
    async read(context: WorkspaceContext, id: string, includeClosed = false) {
      return runRead(context, id, includeClosed);
    },
    async update<Result>(context: WorkspaceContext, id: string,
      work: (session: StoredOptimizationSession, publish: (files: SkillFiles, summary: string) => Promise<SkillPublication>) => Result | Promise<Result>) {
      return runUpdate(context, id, work);
    },
    async remove(context: WorkspaceContext, id: string) {
      await runRemove(context, id);
    },
  };
}
