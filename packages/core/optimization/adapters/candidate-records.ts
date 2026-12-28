import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { defineStatement as sql } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner, WriteSession } from '../../foundation/storage/interfaces/transactional/session';
import type { SkillPublication } from '../interfaces/skill-optimization-service';
import type { CandidateTransactionalRecords, StoredCandidate } from '../interfaces/internal/skill-candidates';
import { missing } from '../validation/skill-workspace-input';
import type { PublishOptimizationDraft } from '../interfaces/internal/skill-catalog-records';

type Scope = Pick<WorkspaceContext, 'projectId' | 'workspaceId' | 'principalId'>;
type ById = Scope & { id: string };
type BySkill = Scope & { skillId: string; version: number; diagnosisId?: string };
type Row = { payload_json: string; created_at: Date | string };
const scoped = 'project_id=$1 AND workspace_id=$2 AND owner_id=$3';
const scope = (ctx: Scope) => [ctx.projectId, ctx.workspaceId, ctx.principalId];
const key = (ctx: ById) => [...scope(ctx), ctx.id];
const select = 'SELECT payload_json, created_at FROM optimization_candidates WHERE ' + scoped;
const get = sql<'read', ById, Row>('read', 'optimization.candidate.read', select + ' AND candidate_id=$4', key);
const lock = sql<'lock', ById, Row>('lock', 'optimization.candidate.lock', select + ' AND candidate_id=$4', key);
const list = sql<'read', BySkill, Row>('read', 'optimization.candidate.list', select +
  ' AND skill_id=$4 AND base_version=$5' +
  " AND ($6::varchar IS NULL OR payload_json::jsonb->>'diagnosisId'=$6) ORDER BY created_at DESC,candidate_id DESC LIMIT 200",
  ctx => [...scope(ctx), ctx.skillId, ctx.version, ctx.diagnosisId ?? null]);
function payload({ createdAt: _createdAt, ...entry }: StoredCandidate) {
  return JSON.stringify(entry);
}
const insert = sql<'write', Scope & { entry: StoredCandidate }, never>('write', 'optimization.candidate.insert',
  `INSERT INTO optimization_candidates(project_id,workspace_id,owner_id,candidate_id,skill_id,base_version,session_id,payload_json)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(project_id,workspace_id,owner_id,candidate_id) DO NOTHING`,
  ({ entry, ...ctx }) => [...scope(ctx), entry.id, entry.base.id, entry.baseVersion, entry.sessionId ?? null, payload(entry)]);
const save = sql<'write', Scope & { entry: StoredCandidate }, never>('write', 'optimization.candidate.save',
  'UPDATE optimization_candidates SET payload_json=$5 WHERE ' + scoped + ' AND candidate_id=$4',
  ({ entry, ...ctx }) => [...scope(ctx), entry.id, payload(entry)]);
const parse = (row: Row): StoredCandidate => ({ ...JSON.parse(row.payload_json), createdAt: new Date(row.created_at).toISOString() });

export function createCandidateRecords(runner: TransactionRunner<WorkspaceContext>,
  publishVersion: PublishOptimizationDraft): CandidateTransactionalRecords {
  const operations = registerTransactions(runner, 'workspace', 'optimization.candidates');
  const runGet = operations.snapshot('get', async (db, context, id: string) => {
    const [row] = await db.query(get, { ...context, id });
    return row ? parse(row) : undefined;
  });
  const runList = operations.snapshot('list', async (
    db, context, skillId: string, version: number, diagnosisId: string | undefined,
  ) => (await db.query(list, { ...context, skillId, version, diagnosisId })).map(parse));
  async function putIn(db: WriteSession, context: WorkspaceContext, entry: StoredCandidate) {
    await db.execute(insert, { ...context, entry });
    return parse((await db.query(get, { ...context, id: entry.id }))[0]);
  }
  const runPut = operations.transaction('put', putIn);
  const runUpdate = operations.transaction('update', async <Result>(
    db: WriteSession, context: WorkspaceContext, id: string,
    transform: (entry: StoredCandidate, publish: () => Promise<SkillPublication>, db: WriteSession) => Result | Promise<Result>,
  ) => {
    const [row] = await db.lockRows(lock, { ...context, id }, 'exclusive');
    if (!row) throw missing();
    const entry = parse(row);
    const result = await transform(entry, () => publishVersion(db, context, entry.name, entry.base, entry.files, entry.summary, true,
      entry.status === 'manual_verified' && entry.verificationMode === 'manual' ? entry.manuallyVerifiedAt : undefined), db);
    if (row.payload_json !== payload(entry)) await db.execute(save, { ...context, entry });
    return result;
  });

  return {
    updateWithSession: (context, id, update) => runUpdate(context, id, (row, _publish, db) => update(row, db)),
    putIn,
    get: (context, id) => runGet(context, id),
    list: (context, skillId, version, diagnosisId) => runList(context, skillId, version, diagnosisId),
    put: (context, entry) => runPut(context, entry),
    update: (context, id, transform) => runUpdate(context, id, transform),
  };
}
