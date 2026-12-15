import { lockTraceMutations, readTraceDeletions } from './trace-deletion-records';
import { hasStorageUniqueConflict } from '../../foundation/storage/runtime/transaction-failure';
import { randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { defineStatement as stmt } from '../../foundation/storage/runtime/statements';
import type { ReadSession, TransactionRunner, WriteSession } from '../../foundation/storage/interfaces/transactional/session';
import { observationError } from '../validation/observation-errors';
import type { TraceTagExecutionLookup } from '../interfaces/internal/trace-tags';
import type { ExecutionAnnotationStore } from '../interfaces/internal/execution-annotations';
import type { ExecutionTag, TraceTag, TraceTagDraft, TraceTagService } from '../interfaces/trace-service';

type TagScope = Pick<WorkspaceContext, 'projectId' | 'workspaceId' | 'principalId'>;
type Tag = TagScope & { id: string };
type Trace = TagScope & { traceId: string };
type TagRecord = Omit<TraceTag, 'usageCount'> & { usage_count: number };
type BindingRow = ExecutionTag & { trace_id: string; span_id: string };
const scopeParams = ({ projectId, workspaceId, principalId }: TagScope) => [projectId, workspaceId, principalId];
const scopeWhere = 'project_id=$1 AND workspace_id=$2 AND principal_id=$3';
const tagWhere = 't.' + scopeWhere.replaceAll(' AND ', ' AND t.');
const bindWhere = 'b.' + scopeWhere.replaceAll(' AND ', ' AND b.');
const scopeColumns = 'project_id,workspace_id,principal_id';

const readCatalog = stmt<'read', TagScope & { id?: string }, TagRecord>('read', 'observation.tags.catalog',
  `SELECT t.id,t.name,t.kind,t.description,t.color,COUNT(b.tag_id)::integer AS usage_count
    FROM observation_trace_tags t LEFT JOIN observation_trace_tag_bindings b
    ON (t.project_id,t.workspace_id,t.principal_id,t.id)=(b.project_id,b.workspace_id,b.principal_id,b.tag_id)
    WHERE ${tagWhere} AND ($4::varchar IS NULL OR t.id=$4)
    GROUP BY t.id,t.name,t.kind,t.description,t.color ORDER BY t.kind,t.name,t.id`,
  input => [...scopeParams(input), input.id ?? null]);
const readBindings = stmt<'read', TagScope & { traceIds: readonly string[] }, BindingRow>('read', 'observation.tags.bindings',
  `SELECT b.trace_id,b.span_id,t.id,t.name,t.kind,t.color FROM observation_trace_tag_bindings b
    JOIN observation_trace_tags t
    ON (t.project_id,t.workspace_id,t.principal_id,t.id)=(b.project_id,b.workspace_id,b.principal_id,b.tag_id)
    WHERE ${bindWhere} AND b.trace_id=ANY($4::varchar[]) ORDER BY t.kind,t.name,t.id`,
  input => [...scopeParams(input), [...input.traceIds]]);
const insertTag = stmt<'write', Tag & TraceTagDraft, never>('write', 'observation.tags.insert',
  `INSERT INTO observation_trace_tags (${scopeColumns},id,name,kind,description,color) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
  input => [...scopeParams(input),input.id,input.name,input.kind,input.description,input.color]);
const changeTag = stmt<'write', Tag & TraceTagDraft, never>('write', 'observation.tags.update',
  `UPDATE observation_trace_tags SET name=$5,kind=$6,description=$7,color=$8 WHERE ${scopeWhere} AND id=$4`,
  input => [...scopeParams(input),input.id,input.name,input.kind,input.description,input.color]);
const removeTag = stmt<'write', Tag, never>('write', 'observation.tags.delete',
  `DELETE FROM observation_trace_tags WHERE ${scopeWhere} AND id=$4`,
  input => [...scopeParams(input),input.id]);
const lockTarget = stmt<'lock', Trace, { trace_id: string }>('lock', 'observation.tags.lock-target',
  `SELECT trace_id FROM observation_trace_tag_targets WHERE ${scopeWhere} AND trace_id=$4`,
  input => [...scopeParams(input),input.traceId]);
const insertTarget = stmt<'write', Trace, never>('write', 'observation.tags.insert-target',
  `INSERT INTO observation_trace_tag_targets (${scopeColumns},trace_id) VALUES ($1,$2,$3,$4)`,
  input => [...scopeParams(input),input.traceId]);
const lockTags = stmt<'lock', TagScope & { tagIds: readonly string[] }, { id: string }>('lock', 'observation.tags.lock-catalog',
  `SELECT id FROM observation_trace_tags WHERE ${scopeWhere} AND id=ANY($4::varchar[]) ORDER BY id`,
  input => [...scopeParams(input),[...input.tagIds]]);
const bind = stmt<'write', Trace & { spanId: string; tagIds: readonly string[] }, never>('write', 'observation.tags.bind',
  `INSERT INTO observation_trace_tag_bindings (${scopeColumns},trace_id,span_id,tag_id)
    SELECT $1,$2,$3,$4,$5,value FROM unnest($6::varchar[]) value`,
  input => [...scopeParams(input),input.traceId,input.spanId,[...input.tagIds]]);
const unbind = stmt<'write', Trace & { spanId: string; tagId?: string }, never>('write', 'observation.tags.unbind',
  `DELETE FROM observation_trace_tag_bindings WHERE ${scopeWhere} AND trace_id=$4 AND span_id=$5 AND ($6::varchar IS NULL OR tag_id=$6)`,
  input => [...scopeParams(input),input.traceId,input.spanId,input.tagId ?? null]);

const missingTag = () => observationError('TRACE_TAG_NOT_FOUND', 'not-found', 'Tag not found.');
const missingTrace = () => observationError('TRACE_TAG_EXECUTION_NOT_FOUND', 'not-found', 'Execution not found.');
const mapTag = ({ usage_count, ...tag }: TagRecord): TraceTag => ({ ...tag, usageCount: usage_count });

async function catalogItem(db: ReadSession, input: Tag) {
  const [tag] = await db.query(readCatalog, input);
  if (!tag) throw missingTag();
  return mapTag(tag);
}
function nameConflict(error: unknown): never {
  if (hasStorageUniqueConflict(error)) throw observationError('TRACE_TAG_NAME_CONFLICT', 'conflict', 'A tag with this name and kind already exists.');
  throw error;
}
async function lockBindTarget(db: WriteSession, input: Trace) {
  if (!(await db.lockRows(lockTarget, input, 'exclusive')).length) await db.execute(insertTarget, input);
}

export function createTraceTagRecords(runner: TransactionRunner<WorkspaceContext>, findExecution: TraceTagExecutionLookup,
  annotations?: Pick<ExecutionAnnotationStore, 'list'>): TraceTagService & {
  listIndexedBindings(context: WorkspaceContext, traceIds: readonly string[]): Promise<ReadonlyMap<string, readonly ExecutionTag[]>>;
} {
  async function readTags(db: ReadSession, context: WorkspaceContext, traceIds: readonly string[]) {
    const byTrace = new Map<string, ExecutionTag[]>();
    const requested = new Set(traceIds);
    const roots = [...new Set(traceIds.map(id => id.split(':')[0]))];
    if (roots.length) for (const { trace_id, span_id, ...tag } of await db.query(readBindings, { ...context, traceIds: roots })) {
      const id = span_id ? trace_id + ':' + span_id : trace_id;
      if (!requested.has(id)) continue;
      const items = byTrace.get(id) ?? [];
      items.push(tag);
      byTrace.set(id, items);
    }
    return byTrace;
  }
  const operations = registerTransactions(runner, 'workspace', 'observation.tags');
  const listIndexedBindings = operations.snapshot('list-bindings', readTags);
  const listTags = operations.snapshot('list-tags', async (db, context) => (await db.query(readCatalog, context)).map(mapTag));
  const insert = operations.transaction('create-tag', async (db, context, draft: TraceTagDraft, id: string) => {
    const input = { ...context, ...draft, id };
    await db.execute(insertTag, input);
    return catalogItem(db, input);
  });
  const update = operations.transaction('update-tag', async (db, context, id: string, draft: TraceTagDraft) => {
    const input = { ...context, ...draft, id };
    if (!(await db.execute(changeTag, input)).affectedRows) throw missingTag();
    return catalogItem(db, input);
  });
  const deleteTag = operations.transaction('delete-tag', async (db, context, id: string) => {
    if (!(await db.execute(removeTag, { ...context, id })).affectedRows) throw missingTag();
  });

  type BindingChange =
    | { kind: 'remove'; tagId: string }
    | { kind: 'set'; tagIds: readonly string[]; append: boolean };
  const changeBindings = operations.transaction('change-bindings', async (db, context, executionId: string, change: BindingChange) => {
    const [traceId, spanId = ''] = executionId.split(':');
    const input = { ...context, traceId, spanId };
    const scope = { projectId: context.projectId, traceIds: [traceId] };
    await lockTraceMutations(db, scope);
    if ((await db.query(readTraceDeletions, scope)).some(row => !row.span_id || row.span_id === spanId)) throw missingTrace();
    await lockBindTarget(db, input);
    if (change.kind === 'remove') {
      await db.execute(unbind, { ...input, tagId: change.tagId });
    } else {
      const { tagIds, append } = change;
      if (tagIds.length && (await db.lockRows(lockTags, { ...context, tagIds }, 'shared')).length !== tagIds.length) throw missingTag();
      const present = append ? new Set((await readTags(db, context, [executionId])).get(executionId)?.map(tag => tag.id)) : new Set<string>();
      if (!append) await db.execute(unbind, input);
      const missing = tagIds.filter(id => !present.has(id));
      if (missing.length) await db.execute(bind, { ...input, tagIds: missing });
    }
    return (await readTags(db, context, [executionId])).get(executionId) ?? [];
  });

  async function requireExecution(context: WorkspaceContext, traceId: string) {
    if (!await findExecution(context, traceId)) throw missingTrace();
  }
  async function writeBindings(context: WorkspaceContext, traceId: string, change: BindingChange) {
    await requireExecution(context, traceId);
    try {
      return await changeBindings(context, traceId, change);
    } catch (error) {
      if (!hasStorageUniqueConflict(error, 'observation_trace_tag_targets_pkey')) throw error;
      return changeBindings(context, traceId, change);
    }
  }

  function setTagBindings(context: WorkspaceContext, traceId: string, requested: readonly string[], append: boolean) {
    return writeBindings(context, traceId, { kind: 'set', tagIds: [...new Set(requested)], append });
  }

  return {
    listIndexedBindings,
    listTags,
    createTag: (context, draft) => insert(context, draft, randomUUID()).catch(nameConflict),
    updateTag: (context, id, draft) => update(context, id, draft).catch(nameConflict),
    deleteTag,
    async findExecutionForTrace(context, traceId) {
      const trace = await findExecution(context, traceId);
      if (!trace) return undefined;
      const [bindings, saved] = await Promise.all([listIndexedBindings(context, [traceId]), annotations?.list(context, [traceId])]);
      const annotation = saved?.get(traceId);
      return { executionId: traceId, traceId: trace.traceId, timestamp: trace.timestamp, status: 'unscored',
        input: annotation?.query ?? trace.name, label: annotation?.label, tags: bindings.get(traceId) ?? [] };
    },
    async listExecutionTags(context, traceId) {
      await requireExecution(context, traceId);
      return (await listIndexedBindings(context, [traceId])).get(traceId) ?? [];
    },
    addExecutionTags: (context, traceId, tagIds) => setTagBindings(context, traceId, tagIds, true),
    replaceExecutionTags: (context, traceId, tagIds) => setTagBindings(context, traceId, tagIds, false),
    removeExecutionTag: (context, traceId, tagId) => writeBindings(context, traceId, { kind: 'remove', tagId }),
  };
}
