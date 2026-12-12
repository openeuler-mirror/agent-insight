import { createTransactionalStore } from '../../foundation/storage/runtime/operation-host';
import { hasStorageUniqueConflict } from '../../foundation/storage/runtime/transaction-failure';
import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { StorageOperationRegistry } from '../../foundation/storage/interfaces/operation-registry';
import type { StorageOperation } from '../../foundation/storage/interfaces/operations';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type {
  ReadSession, TransactionRunner, WriteSession,
} from '../../foundation/storage/interfaces/transactional/session';
import { createDatasetVersionAliases } from './dataset-version-aliases';
import { datasetError } from '../validation/dataset-input';
import type { DatasetPersistence, DatasetWrite } from '../interfaces/internal/dataset-persistence';
import type { DatasetCase, DatasetDraftSnapshot, DatasetField, DatasetSummary, DatasetVersion, ManualDatasetKind } from '../interfaces/dataset-service';

interface Scope {
  projectId: string;
  workspaceId: string;
  ownerId: string;
}

interface DatasetRow {
  dataset_id: string;
  created_at: string;
  updated_at: string;
  revision: string;
  digest: string;
  name: string;
  description: string | null;
  target_agent: string | null;
  target_skill: string | null;
  dataset_kind: ManualDatasetKind;
  case_count: number;
  tags_json: string;
  generation_source: 'manual' | 'trace';
}

interface RevisionRow extends DatasetRow {
  fields_json: string;
  cases_json: string;
}

interface OperationRow {
  request_digest: string;
  dataset_id: string;
  revision: string;
}

type DatasetKey = Scope & { id: string };
type RevisionKey = DatasetKey & { revision: string };
type OperationKey = Scope & { operationKey: string };
type Reservation = OperationKey & { id: string; revision: string; requestDigest: string };

const scopeValues = (input: Scope) => [input.projectId, input.workspaceId, input.ownerId];
const datasetValues = (input: DatasetKey) => [...scopeValues(input), input.id];
const operationValues = (input: OperationKey) => [...scopeValues(input), input.operationKey];
const owner = 'h.project_id=$1 AND h.workspace_id=$2 AND h.owner_id=$3';
const join = '(h.project_id, h.workspace_id, h.owner_id, h.dataset_id)=(v.project_id, v.workspace_id, v.owner_id, v.dataset_id)';
const summaries = `h.dataset_id, h.created_at, v.updated_at, v.revision::varchar AS revision, v.digest, v.name,
  v.description, v.target_agent, v.target_skill, v.dataset_kind, v.case_count, v.tags_json, h.generation_source`;

const listDatasets = statement<'read', Scope & { cursor: string; limit: number }, DatasetRow>(
  'read', 'evaluation.list-datasets', `SELECT ${summaries}
    FROM evaluation_datasets h JOIN evaluation_dataset_revisions v ON ${join} AND v.revision=h.revision
    WHERE ${owner} AND h.deleted_at IS NULL AND ($4::varchar IS NULL OR h.dataset_id>$4) ORDER BY h.dataset_id LIMIT $5`,
  input => [...scopeValues(input), input.cursor || null, input.limit],
);
const pendingDatasets = statement<'read', Scope & ListDatasets, {
  dataset_id: string; config_json: string; status: string; created_at: string;
}>('read', 'evaluation.list-pending-datasets', `SELECT dataset_id, config_json, status, created_at FROM evaluation_dataset_generations
  WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND status IN ('queued','running','failed')
    AND ($4::varchar IS NULL OR dataset_id>$4) ORDER BY dataset_id LIMIT $5`,
  input => [...scopeValues(input), input.cursor || null, input.limit]);
const listRevisions = statement<'read', DatasetKey, { revision: string }>('read', 'evaluation.dataset-revisions',
  `SELECT revision::varchar AS revision FROM evaluation_dataset_revisions v
  WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND dataset_id=$4 ORDER BY v.revision DESC`, datasetValues);
const getVersion = statement<'read', DatasetKey & { revision?: string }, RevisionRow>(
  'read', 'evaluation.get-dataset-revision', `SELECT ${summaries}, v.fields_json, v.cases_json
    FROM evaluation_datasets h JOIN evaluation_dataset_revisions v ON ${join} AND v.revision=COALESCE($5::bigint, h.revision)
    WHERE ${owner} AND h.dataset_id=$4 AND ($5::bigint IS NOT NULL OR h.deleted_at IS NULL)`,
  input => [...datasetValues(input), input.revision ?? null],
);
const reserveOperation = statement<'write', Reservation, never>(
  'write', 'evaluation.reserve-dataset-operation', `INSERT INTO evaluation_dataset_operations
    (project_id, workspace_id, owner_id, operation_key, request_digest, dataset_id, revision)
    VALUES ($1,$2,$3,$4,$5,$6,$7)`,
  input => [...operationValues(input), input.requestDigest, input.id, input.revision], {
    sql: `SELECT 1 FROM evaluation_dataset_operations
      WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND operation_key=$4`,
    deferredReceiptKey: [1,2,3,4]
  },
);
const getOperation = statement<'read', OperationKey, OperationRow>(
  'read', 'evaluation.get-dataset-operation', `SELECT request_digest, dataset_id, revision::varchar AS revision
    FROM evaluation_dataset_operations
    WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND operation_key=$4`,
  operationValues,
);
const insertHead = statement<'write', DatasetKey & { timestamp: string; source?: 'trace' }, never>(
  'write', 'evaluation.insert-dataset-head', `INSERT INTO evaluation_datasets
    (project_id, workspace_id, owner_id, dataset_id, revision, created_at, generation_source) VALUES ($1,$2,$3,$4,1,$5,$6)`,
  input => [...datasetValues(input), input.timestamp, input.source ?? 'manual'], { utcParams: [5] },
);
const updateHead = statement<'write', RevisionKey & { expectedRevision: string; generationSource?: 'manual' | 'trace' }, never>(
  'write', 'evaluation.update-dataset-head', `UPDATE evaluation_datasets SET revision=$5
    WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND dataset_id=$4 AND revision=$6 AND deleted_at IS NULL AND generation_source=$7`,
  input => [...datasetValues(input), input.revision, input.expectedRevision, input.generationSource ?? 'manual'],
);
const removeHead = statement<'write', DatasetKey & { revision?: string }, never>(
  'write', 'evaluation.remove-dataset-head', `UPDATE evaluation_datasets SET deleted_at=COALESCE(deleted_at, CURRENT_TIMESTAMP)
    WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND dataset_id=$4 AND generation_source='manual' AND ($5::bigint IS NULL OR revision=$5)`,
  input => [...datasetValues(input), input.revision ?? null],
);
const insertRevision = statement<'write', RevisionKey & DatasetWrite, never>(
  'write', 'evaluation.insert-dataset-revision', `INSERT INTO evaluation_dataset_revisions
    (project_id, workspace_id, owner_id, dataset_id, revision, digest, name, description, target_agent,
      target_skill, tags_json, dataset_kind, case_count, fields_json, cases_json, updated_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
  input => {
    const data = input.document;
    return [
      ...datasetValues(input), input.revision, input.digest, data.name, data.description || null, data.targetAgent || null,
      data.targetSkill || null, JSON.stringify(data.tags), data.datasetKind, data.cases.length,
      JSON.stringify(data.fields), JSON.stringify(data.cases), input.timestamp,
    ];
  }, { utcParams: [16] },
);

type StoredDraft = DatasetDraftSnapshot & { digest: string };
const draftValues = (input: DatasetKey) => [input.projectId, input.ownerId, `evaluation.dataset-draft:${input.id}`];
const draftWhere = 'project_id=$1 AND owner_id=$2 AND setting_key=$3';
const draftSelect = 'SELECT payload_json FROM platform_setting_documents WHERE ' + draftWhere;
const selectDraft = statement<'read', DatasetKey, { payload_json: string }>('read', 'evaluation.read-dataset-draft', draftSelect, draftValues);
const lockDraft = statement<'lock', DatasetKey, { payload_json: string }>('lock', 'evaluation.lock-dataset-draft', draftSelect, draftValues);
const reserveDraft = statement<'write', DatasetKey, never>('write', 'evaluation.reserve-dataset-draft', `
  INSERT INTO platform_setting_documents (project_id,owner_id,setting_key,payload_json) VALUES ($1,$2,$3,'null')
  ON CONFLICT (project_id,owner_id,setting_key) DO NOTHING`, draftValues);
const writeDraft = statement<'write', DatasetKey & { value: StoredDraft | null }, never>(
  'write', 'evaluation.write-dataset-draft',
  'UPDATE platform_setting_documents SET payload_json=$4 WHERE ' + draftWhere,
  input => [...draftValues(input), JSON.stringify(input.value)],
);

const draftConflict = () => datasetError('DATASET_DRAFT_REVISION_CONFLICT', 'conflict', '评测集草稿已更新，请重新加载。');
const headConflict = () => datasetError('DATASET_REVISION_CONFLICT', 'conflict', '评测集已更新，请重新加载后再编辑。');

async function writableVersion(session: ReadSession, target: DatasetKey) {
  const version = await readVersion(session, target);
  if (!version) throw datasetError('DATASET_NOT_FOUND', 'not-found', '找不到该评测集。');
  return version;
}

function draftSnapshot(draft: StoredDraft): DatasetDraftSnapshot {
  return { baseRevision: draft.baseRevision, revision: draft.revision, content: draft.content };
}

async function lockStoredDraft(session: WriteSession, target: DatasetKey): Promise<StoredDraft | null> {
  await session.execute(reserveDraft, target);
  const [row] = await session.lockRows(lockDraft, target, 'exclusive');
  return JSON.parse(row.payload_json) as StoredDraft | null;
}

function summary(row: DatasetRow): DatasetSummary {
  return {
    id: row.dataset_id, revision: row.revision, digest: row.digest, name: row.name, description: row.description ?? '',
    targetAgent: row.target_agent ?? '', targetSkill: row.target_skill ?? '', tags: JSON.parse(row.tags_json) as string[],
    datasetKind: row.dataset_kind, caseCount: row.case_count,
    createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString(),
    ...(row.generation_source === 'trace' && { generationSource: 'trace' as const }),
  };
}

async function readVersion(session: ReadSession, input: DatasetKey & { revision?: string }): Promise<DatasetVersion | undefined> {
  const [row] = await session.query(getVersion, input);
  return row ? {
    ...summary(row),
    fields: JSON.parse(row.fields_json) as DatasetField[],
    cases: JSON.parse(row.cases_json) as DatasetCase[],
  } : undefined;
}

const removeGeneratedHead = statement<'write', DatasetKey & { revision?: string }, never>(
  'write', 'evaluation.remove-generated-dataset-head', `UPDATE evaluation_datasets SET deleted_at=COALESCE(deleted_at, CURRENT_TIMESTAMP)
    WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND dataset_id=$4 AND generation_source='trace' AND ($5::bigint IS NULL OR revision=$5)`,
  input => [...datasetValues(input), input.revision ?? null],
);

export async function publishGeneratedDataset(session: WriteSession, owner: Scope, input: DatasetWrite) {
  await session.execute(insertHead, { ...owner, ...input, source: 'trace' });
  await session.execute(insertRevision, { ...owner, ...input, revision: '1' });
}

export async function deleteGeneratedDataset(session: WriteSession, target: DatasetKey & { revision?: string }) {
  if (!(await session.execute(removeGeneratedHead, target)).affectedRows) throw headConflict();
}

type SaveVersion = {
  readonly draft: DatasetWrite;
  readonly revision: string;
  readonly requestDigest: string;
  readonly expectedRevision?: string;
  readonly generatedMetadata?: true;
};
type ReplayVersion = Pick<SaveVersion, 'requestDigest'> & { readonly operationKey: string };
type ListDatasets = { readonly includeGeneration?: boolean; readonly cursor: string; readonly limit: number };
type GetVersion = { readonly id: string; readonly revision?: string };
type SaveDraft = { readonly draft: DatasetWrite; readonly baseRevision: string; readonly expectedDraft: string };
type TargetDraft = { readonly id: string; readonly expectedDraft: string };
type PublishDraft = TargetDraft & { readonly operationKey: string; readonly requestDigest: string };

interface DatasetStorageOperations {
  'evaluation.dataset.revisions': StorageOperation<'snapshot', 'workspace', string, readonly string[]>;
  'evaluation.dataset.save-version': StorageOperation<'transaction', 'workspace', SaveVersion, DatasetVersion>;
  'evaluation.dataset.replay-version': StorageOperation<'snapshot', 'workspace', ReplayVersion, DatasetVersion | undefined>;
  'evaluation.dataset.list-datasets': StorageOperation<'snapshot', 'workspace', ListDatasets, readonly DatasetSummary[]>;
  'evaluation.dataset.get-version': StorageOperation<'snapshot', 'workspace', GetVersion, DatasetVersion | undefined>;
  'evaluation.dataset.remove-dataset': StorageOperation<'transaction', 'workspace', { id: string; revision?: string }, boolean>;
  'evaluation.dataset.get-draft': StorageOperation<'snapshot', 'workspace', string, DatasetDraftSnapshot | null>;
  'evaluation.dataset.save-draft': StorageOperation<'transaction', 'workspace', SaveDraft, DatasetDraftSnapshot>;
  'evaluation.dataset.discard-draft': StorageOperation<'transaction', 'workspace', TargetDraft, void>;
  'evaluation.dataset.publish-draft': StorageOperation<'transaction', 'workspace', PublishDraft, DatasetVersion>;
}

function invalidStorageInput() {
  return datasetError('DATASET_STORAGE_INPUT_INVALID', 'invalid-input', '评测集存储入参无效。');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isRevision(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n;
}

function parseSaveVersion(value: unknown): SaveVersion {
  if (!isRecord(value) || !isRevision(value.revision) ||
      (value.expectedRevision !== undefined && !isRevision(value.expectedRevision)) ||
      (value.generatedMetadata !== undefined && (value.generatedMetadata !== true || value.expectedRevision === undefined)) ||
      typeof value.requestDigest !== 'string' || !isRecord(value.draft)) throw invalidStorageInput();
  const { draft } = value;
  if (typeof draft.id !== 'string' || !draft.id || typeof draft.digest !== 'string' ||
      typeof draft.timestamp !== 'string' || typeof draft.operationKey !== 'string' || !isRecord(draft.document) ||
      !Array.isArray(draft.document.cases) || !Array.isArray(draft.document.fields) || !Array.isArray(draft.document.tags)) {
    throw invalidStorageInput();
  }
  return value as SaveVersion;
}

function parseDraftTarget(input: unknown): TargetDraft {
  if (!isRecord(input) || typeof input.id !== 'string' || !input.id ||
      typeof input.expectedDraft !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.expectedDraft)) throw invalidStorageInput();
  return { id: input.id, expectedDraft: input.expectedDraft };
}

const draftGuard = {
  resource: 'platform_setting_documents', keyFields: ['project_id', 'owner_id', 'setting_key'], strategy: 'row-lock',
} as const;

export function createDatasetTransactions(runner: TransactionRunner<WorkspaceContext>, projectId: string): DatasetPersistence {
  function authorize(context: WorkspaceContext) {
    if (context.projectId !== projectId || context.workspaceId !== projectId || !context.principalId) {
      throw datasetError('PROJECT_FORBIDDEN', 'forbidden', '没有该项目的访问权限。');
    }
  }

  const scope = (context: WorkspaceContext): Scope =>
    ({ projectId, workspaceId: context.workspaceId, ownerId: context.principalId });

  const registry: StorageOperationRegistry<DatasetStorageOperations> = {
    'evaluation.dataset.save-version': {
      kind: 'transaction', scope: 'workspace', parseInput: parseSaveVersion,
      handler: {
        guards: [
          { resource: 'evaluation_dataset_operations', keyFields: ['project_id', 'workspace_id', 'owner_id', 'operation_key'], strategy: 'unique-key' },
          { resource: 'evaluation_datasets', keyFields: ['project_id', 'workspace_id', 'owner_id', 'dataset_id', 'revision'], strategy: 'conditional-write' },
        ],
        async run(context, session, { draft, revision, requestDigest, expectedRevision, generatedMetadata }) {
          const owner = scope(context);
          await session.execute(reserveOperation, { ...owner, operationKey: draft.operationKey, id: draft.id, revision, requestDigest });
          const version = { ...owner, ...draft, revision };
          if (expectedRevision) {
            if (!generatedMetadata) {
              const existingDraft = await lockStoredDraft(session, version);
              if (existingDraft) {
                const base = await readVersion(session, { ...owner, id: draft.id, revision: expectedRevision });
                if (base && JSON.stringify(base.fields) !== JSON.stringify(draft.document.fields)) throw draftConflict();
              }
            }
            const changed = await session.execute(updateHead, {
              ...version, expectedRevision, generationSource: generatedMetadata ? 'trace' : 'manual',
            });
            if (!changed.affectedRows) {
              const current = await readVersion(session, { ...owner, id: draft.id });
              if (!current) throw datasetError('DATASET_NOT_FOUND', 'not-found', '找不到该评测集。');
              if (current.generationSource === 'trace' && !generatedMetadata) throw datasetError('DATASET_GENERATION_READ_ONLY', 'conflict', '生成的评测集仅供读取。');
              throw datasetError('DATASET_REVISION_CONFLICT', 'conflict', '评测集已更新，请重新加载后再编辑。');
            }
          } else {
            await session.execute(insertHead, version);
          }
          await session.execute(insertRevision, version);
          const saved = await readVersion(session, version);
          if (!saved) throw new Error('Dataset revision could not be read after insertion');
          return saved;
        },
      },
    },
    'evaluation.dataset.replay-version': {
      kind: 'snapshot', scope: 'workspace',
      parseInput(input) {
        if (!isRecord(input) || typeof input.operationKey !== 'string' || typeof input.requestDigest !== 'string') throw invalidStorageInput();
        return { operationKey: input.operationKey, requestDigest: input.requestDigest };
      },
      handler: {
        async run(context, session, { operationKey, requestDigest }) {
          const owner = scope(context);
          const [existing] = await session.query(getOperation, { ...owner, operationKey });
          if (!existing) return;
          if (existing.request_digest !== requestDigest) {
            throw datasetError('DATASET_OPERATION_CONFLICT', 'conflict', '该操作编号已用于其他评测集请求。');
          }
          const original = await readVersion(session, { ...owner, id: existing.dataset_id, revision: existing.revision });
          if (!original) throw new Error('Dataset receipt does not reference a version');
          return original;
        },
      },
    },
    'evaluation.dataset.revisions': {
      kind: 'snapshot', scope: 'workspace',
      parseInput(input) { if (typeof input !== 'string') throw invalidStorageInput(); return input; },
      handler: { async run(context, session, id) { return (await session.query(listRevisions, { ...scope(context), id })).map(row => row.revision); } },
    },
    'evaluation.dataset.list-datasets': {
      kind: 'snapshot', scope: 'workspace',
      parseInput(input) {
        if (!isRecord(input) || typeof input.cursor !== 'string' || typeof input.limit !== 'number' ||
            !Number.isSafeInteger(input.limit) || input.limit < 1) throw invalidStorageInput();
        return { cursor: input.cursor, limit: input.limit, includeGeneration: input.includeGeneration === true };
      },
      handler: {
        async run(context, session, input) {
          const params = { ...scope(context), ...input };
          const published = (await session.query(listDatasets, params)).map(summary);
          if (!input.includeGeneration) return published;
          const pending = (await session.query(pendingDatasets, params)).map((row): DatasetSummary => {
            const config = JSON.parse(row.config_json);
            const createdAt = new Date(row.created_at).toISOString();
            return { id: row.dataset_id, name: config.name, description: config.description ?? '', revision: '0', digest: '',
              targetAgent: config.agentKey, targetSkill: '', tags: [], datasetKind: 'ideal_output', caseCount: 0,
              generationSource: 'trace', generationStatus: row.status === 'failed' ? 'failed' : 'generating', readOnly: true, createdAt, updatedAt: createdAt };
          });
          return [...published, ...pending].sort((a, b) => a.id.localeCompare(b.id)).slice(0, input.limit);
        },
      },
    },
    'evaluation.dataset.get-version': {
      kind: 'snapshot', scope: 'workspace',
      parseInput(input) {
        if (!isRecord(input) || typeof input.id !== 'string' || (input.revision !== undefined && !isRevision(input.revision))) {
          throw invalidStorageInput();
        }
        return { id: input.id, revision: input.revision };
      },
      handler: { run: (context, session, input) => readVersion(session, { ...scope(context), ...input }) },
    },
    'evaluation.dataset.get-draft': {
      kind: 'snapshot', scope: 'workspace',
      parseInput(input) {
        if (typeof input !== 'string' || !input) throw invalidStorageInput();
        return input;
      },
      handler: {
        async run(context, session, id) {
          const target = { ...scope(context), id };
          const version = await writableVersion(session, target);
          const [row] = await session.query(selectDraft, target);
          const draft = row ? JSON.parse(row.payload_json) as StoredDraft | null : null;
          // A stale draft remains available for discard after a parallel metadata publication.
          return version && draft ? draftSnapshot(draft) : null;
        },
      },
    },
    'evaluation.dataset.save-draft': {
      kind: 'transaction', scope: 'workspace',
      parseInput(input) {
        if (!isRecord(input) || !isRevision(input.baseRevision) || typeof input.expectedDraft !== 'string') throw invalidStorageInput();
        const { draft } = parseSaveVersion({ draft: input.draft, revision: '1', requestDigest: '' });
        return { draft, baseRevision: input.baseRevision, expectedDraft: input.expectedDraft };
      },
      handler: {
        guards: [draftGuard],
        async run(context, session, { draft, baseRevision, expectedDraft }) {
          const target = { ...scope(context), id: draft.id };
          const previous = await lockStoredDraft(session, target);
          const current = await writableVersion(session, target);
          if (previous?.revision === draft.operationKey) {
            if (previous.baseRevision !== baseRevision || previous.digest !== draft.digest) throw draftConflict();
            return draftSnapshot(previous);
          }
          if (current.revision !== baseRevision || (previous && previous.baseRevision !== baseRevision)) throw headConflict();
          if ((previous?.revision ?? '0') !== expectedDraft) throw draftConflict();
          if (current.generationSource === 'trace') {
            const keys = ['name', 'description', 'targetAgent', 'targetSkill', 'tags', 'datasetKind'] as const;
            if (keys.some(key => JSON.stringify(current[key]) !== JSON.stringify(draft.document[key])) ||
                draft.document.fields.some(field => !['turns', 'input', 'reference_output'].includes(field.key)) ||
                draft.document.cases.some(row => !row.input.trim() || !row.expectedOutput.trim() ||
                  row.trajectory || row.evaluationFocus || row.tags.length || Object.keys(row.values).some(key => !['turns', 'input', 'reference_output'].includes(key)))) {
              throw datasetError('DATASET_GENERATED_CASE_INVALID', 'invalid-content', '生成评测集的每条数据需包含输入和参考输出。');
            }
          }
          const value = { baseRevision, revision: draft.operationKey, content: draft.document, digest: draft.digest };
          await session.execute(writeDraft, { ...target, value });
          return draftSnapshot(value);
        },
      },
    },
    'evaluation.dataset.discard-draft': {
      kind: 'transaction', scope: 'workspace', parseInput: parseDraftTarget,
      handler: {
        guards: [draftGuard],
        async run(context, session, { id, expectedDraft }) {
          const target = { ...scope(context), id };
          const draft = await lockStoredDraft(session, target);
          await writableVersion(session, target);
          if (!draft) return;
          if (draft.revision !== expectedDraft) throw draftConflict();
          await session.execute(writeDraft, { ...target, value: null });
        },
      },
    },
    'evaluation.dataset.publish-draft': {
      kind: 'transaction', scope: 'workspace',
      parseInput(input) {
        if (!isRecord(input) || typeof input.operationKey !== 'string' || typeof input.requestDigest !== 'string') throw invalidStorageInput();
        return { ...parseDraftTarget(input), operationKey: input.operationKey, requestDigest: input.requestDigest };
      },
      handler: {
        guards: [
          draftGuard,
          { resource: 'evaluation_dataset_operations', keyFields: ['project_id', 'workspace_id', 'owner_id', 'operation_key'], strategy: 'unique-key' },
          { resource: 'evaluation_datasets', keyFields: ['project_id', 'workspace_id', 'owner_id', 'dataset_id', 'revision'], strategy: 'conditional-write' },
        ],
        async run(context, session, { id, expectedDraft, operationKey, requestDigest }) {
          const target = { ...scope(context), id };
          const draft = await lockStoredDraft(session, target);
          const [existing] = await session.query(getOperation, { ...target, operationKey });
          if (existing) {
            if (existing.request_digest !== requestDigest) throw draftConflict();
            const original = await readVersion(session, { ...target, revision: existing.revision });
            if (!original) throw new Error('Dataset publication receipt does not reference a version');
            return original;
          }
          if (!draft || draft.revision !== expectedDraft) throw draftConflict();
          if (draft.baseRevision === '9223372036854775807') throw datasetError('DATASET_REVISION_LIMIT', 'conflict', '此评测集已达到版本上限。');
          const revision = String(BigInt(draft.baseRevision) + 1n);
          const version: RevisionKey & DatasetWrite = { ...target, revision, operationKey, digest: draft.digest,
            document: draft.content, timestamp: new Date().toISOString() };
          await session.execute(reserveOperation, { ...version, requestDigest });
          const current = await writableVersion(session, target);
          const changed = await session.execute(updateHead, { ...version, expectedRevision: draft.baseRevision, generationSource: current.generationSource });
          if (!changed.affectedRows) {
            await writableVersion(session, target);
            throw headConflict();
          }
          await session.execute(insertRevision, version);
          await session.execute(writeDraft, { ...target, value: null });
          const saved = await readVersion(session, version);
          if (!saved) throw new Error('Dataset revision could not be read after publication');
          return saved;
        },
      },
    },
    'evaluation.dataset.remove-dataset': {
      kind: 'transaction', scope: 'workspace',
      parseInput(input) {
        if (!isRecord(input) || typeof input.id !== 'string' || (input.revision !== undefined && !isRevision(input.revision))) throw invalidStorageInput();
        return { id: input.id, revision: input.revision };
      },
      handler: {
        guards: [{ resource: 'evaluation_datasets', keyFields: ['project_id', 'workspace_id', 'owner_id', 'dataset_id'], strategy: 'conditional-write' }],
        async run(context, session, input) {
          const target = { ...scope(context), ...input };
          if ((await session.execute(removeHead, target)).affectedRows) return true;
          if (input.revision && await readVersion(session, { ...scope(context), id: input.id })) throw headConflict();
          return false;
        },
      },
    },
  };
  const storage = createTransactionalStore<DatasetStorageOperations>(runner, registry, authorize);

  async function writeVersion(context: WorkspaceContext, draft: DatasetWrite, expectedRevision?: string, generatedMetadata?: true) {
    authorize(context);
    if (expectedRevision === '9223372036854775807') {
      throw datasetError('DATASET_REVISION_LIMIT', 'conflict', '此评测集已达到版本上限。');
    }
    const revision = expectedRevision ? String(BigInt(expectedRevision) + 1n) : '1';
    const requestDigest = createHash('sha256').update(JSON.stringify([
      generatedMetadata ? 'generated-metadata' : expectedRevision ? 'replace' : 'create', expectedRevision ? draft.id : null, expectedRevision ?? null, draft.digest,
    ])).digest('hex');

    try {
      return await storage.transaction('evaluation.dataset.save-version', context, { draft, revision, requestDigest, expectedRevision, generatedMetadata });
    } catch (error) {
      if (!hasStorageUniqueConflict(error)) throw error;
      const replay = await storage.read('evaluation.dataset.replay-version', context, { operationKey: draft.operationKey, requestDigest });
      if (!replay) throw error;
      return replay;
    }
  }

  return {
    resolveVersionAlias: createDatasetVersionAliases(runner).resolve,
    revisions: (context, id) => storage.read('evaluation.dataset.revisions', context, id),
    list: (context, cursor, limit, includeGeneration) => storage.read('evaluation.dataset.list-datasets', context, { cursor, limit, includeGeneration }),
    get: (context, id, revision) => storage.read('evaluation.dataset.get-version', context, { id, revision }),
    create: writeVersion,
    replace: (context, input) => writeVersion(context, input, input.expectedRevision, input.generatedMetadata),
    remove: (context, id, revision) => storage.transaction('evaluation.dataset.remove-dataset', context, { id, revision }),
    drafts: {
      get: (context, id) => storage.read('evaluation.dataset.get-draft', context, id),
      save: (context, draft, baseRevision, expectedDraft) =>
        storage.transaction('evaluation.dataset.save-draft', context, { draft, baseRevision, expectedDraft }),
      discard: (context, id, expectedDraft) => storage.transaction('evaluation.dataset.discard-draft', context, { id, expectedDraft }),
      async publish(context, id, expectedDraft, operationKey) {
        const requestDigest = createHash('sha256').update(JSON.stringify(['publish-draft', id, expectedDraft])).digest('hex');
        try {
          return await storage.transaction('evaluation.dataset.publish-draft', context, { id, expectedDraft, operationKey, requestDigest });
        } catch (error) {
          if (!hasStorageUniqueConflict(error)) throw error;
          const replay = await storage.read('evaluation.dataset.replay-version', context, { operationKey, requestDigest });
          if (!replay) throw error;
          return replay;
        }
      },
    },
  };
}
