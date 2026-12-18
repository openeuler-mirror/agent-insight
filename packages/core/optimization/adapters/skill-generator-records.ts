import { hasStorageUniqueConflict } from '../../foundation/storage/runtime/transaction-failure';
import { randomUUID } from 'node:crypto';
import type { CallContext, WorkspaceContext } from '../../foundation/common/context/call-context';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { defineStatement as sql } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import { initialGeneratorSettings } from '../application/skill-generator';
import type { GeneratorRecord, GeneratorRecords } from '../interfaces/internal/skill-generator-records';
import { missing, skillWorkspaceError } from '../validation/skill-workspace-input';

interface Scope { projectId: string; workspaceId: string; ownerId: string }
interface BySession extends Scope { id: string }
interface ByKey extends Scope { key: string }
interface Head { session_id: string; title: string; updated_at: string }
interface Row extends Head { content_json: string; deleted_at: string | null; original_title: string }
const owner = 'project_id=$1 AND workspace_id=$2 AND owner_id=$3';
const scopeValues = ({ projectId, workspaceId, ownerId }: Scope) => [projectId, workspaceId, ownerId];
const sessionValues = (input: BySession) => [...scopeValues(input), input.id];
const keyValues = (input: ByKey) => [...scopeValues(input), input.key];
const scopedSession = 'SELECT * FROM optimization_generator_sessions WHERE ' + owner + ' AND session_id=$4 AND deleted_at IS NULL';
const read = sql<'read', BySession, Row>('read', 'optimization.read-generator', scopedSession, sessionValues);
const lock = sql<'lock', BySession, Row>('lock', 'optimization.lock-generator', scopedSession, sessionValues);
const readKey = sql<'read', ByKey, Row>('read', 'optimization.read-generator-key',
  'SELECT * FROM optimization_generator_sessions WHERE ' + owner + ' AND operation_key=$4', keyValues);
const list = sql<'read', Scope, Head>('read', 'optimization.list-generators',
  'SELECT session_id, title, updated_at FROM optimization_generator_sessions WHERE ' + owner +
  ' AND deleted_at IS NULL ORDER BY updated_at DESC, session_id DESC LIMIT 256', scopeValues);
const insert = sql<'write', BySession & { record: GeneratorRecord; key?: string }, never>(
  'write', 'optimization.insert-generator', `INSERT INTO optimization_generator_sessions
   (project_id, workspace_id, owner_id, session_id, operation_key, original_title, title, updated_at, content_json)
   VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8)`,
  input => [...sessionValues(input), input.key ?? null, input.record.title, input.record.updatedAt, JSON.stringify(input.record)], { utcParams: [7] },
);
const save = sql<'write', BySession & { record: GeneratorRecord }, never>('write', 'optimization.save-generator',
  'UPDATE optimization_generator_sessions SET title=$5, updated_at=$6, content_json=$7 WHERE ' + owner + ' AND session_id=$4',
  input => [...sessionValues(input), input.record.title, input.record.updatedAt, JSON.stringify(input.record)], { utcParams: [6] },
);
const remove = sql<'write', BySession, never>('write', 'optimization.remove-generator',
  "UPDATE optimization_generator_sessions SET deleted_at=CURRENT_TIMESTAMP, content_json='{}' WHERE " + owner + ' AND session_id=$4', sessionValues);

function recordOf(row: Row | undefined) {
  if (!row || row.deleted_at) throw missing();
  return JSON.parse(row.content_json) as GeneratorRecord;
}

export function createSkillGeneratorRecords(runner: TransactionRunner<WorkspaceContext>, projectId: string): GeneratorRecords {
  const operations = registerTransactions(runner, 'workspace', 'optimization.skill-generator');
  const runList = operations.snapshot('list', async (db, context) => (await db.query(list, ownerScope(context))).map(row => ({
    id: row.session_id, title: row.title, updatedAt: new Date(row.updated_at).toISOString(),
  })));
  const runOpen = operations.transaction('open', async (
    db, _context, owner: Scope, id: string, key: string | undefined, record: GeneratorRecord,
  ) => { await db.execute(insert, { ...owner, id, key, record }); });
  const runOpenReadGeneratorKey = operations.snapshot('open-read-generator-key', (
    db, _context, owner: Scope, key: string,
  ) => db.query(readKey, { ...owner, key }));
  const runRead = operations.snapshot('read', async (db, context, id: string) => recordOf((await db.query(read, { ...ownerScope(context), id }))[0]));
  const runUpdate = operations.transaction('update', async (db, _context, selector: BySession, change: (record: GeneratorRecord) => void) => {
    const record = recordOf((await db.lockRows(lock, selector, 'exclusive'))[0]);
    change(record);
    await db.execute(save, { ...selector, record });
    return record;
  });
  const runRemove = operations.transaction('remove', async (db, _context, selector: BySession) => {
    recordOf((await db.lockRows(lock, selector, 'exclusive'))[0]);
    await db.execute(remove, selector);
  });

  function scope(input: CallContext): WorkspaceContext {
    if (input.projectId !== projectId || ('workspaceId' in input && input.workspaceId !== projectId) || !input.principalId) {
      throw missing();
    }
    return { ...input, workspaceId: projectId };
  }
  function ownerScope(context: WorkspaceContext): Scope {
    return { projectId, workspaceId: context.workspaceId, ownerId: context.principalId };
  }
  return {
    scope,
    list(input) {
      const context = scope(input);
      return runList(context);
    },
    async open(input, title, key, updatedAt) {
      const context = scope(input), owner = ownerScope(context);
      const id = 'skill-generator-' + randomUUID();
      const record: GeneratorRecord = { id, title, updatedAt, settings: initialGeneratorSettings(), messages: [], files: {}, attachments: [], runs: [] };
      try {
        await runOpen(context, owner, id, key, record);
      } catch (error) {
        if (key === undefined || !hasStorageUniqueConflict(error)) throw error;
        const [existing] = await runOpenReadGeneratorKey(context, owner, key);
        if (!existing) throw error;
        if (existing.original_title !== title) {
          throw skillWorkspaceError('STATE_CONFLICT', 'conflict', 'This request key was used for another session title.');
        }
        return recordOf(existing);
      }
      return record;
    },
    read(input, id) {
      const context = scope(input);
      return runRead(context, id);
    },
    update(input, id, change) {
      const context = scope(input), selector = { ...ownerScope(context), id };
      return runUpdate(context, selector, change);
    },
    remove(input, id) {
      const context = scope(input), selector = { ...ownerScope(context), id };
      return runRemove(context, selector);
    },
  };
}
