import { createTransactionalStore } from '../../foundation/storage/operation-host';
import { hasStorageUniqueConflict } from '../../foundation/storage/transaction-failure';
import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { StorageOperationRegistry } from '../../foundation/storage/storage-interfaces/operation-registry';
import type { StorageOperation } from '../../foundation/storage/storage-interfaces/operations';
import { defineStatement as statement } from '../../foundation/storage/statements';
import type {
  ReadSession, TransactionRunner, WriteSession,
} from '../../foundation/storage/storage-interfaces/transaction-session';
import { datasetError } from '../dataset-input';
import type { DatasetPersistence, DatasetWrite } from '../application/datasets';
import type { DatasetCase, DatasetField, DatasetSummary, DatasetVersion, ManualDatasetKind } from '../dataset-service';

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
  input => [...operationValues(input), input.requestDigest, input.id, input.revision],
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
  input => [...datasetValues(input), input.timestamp, input.source ?? 'manual'],
);
const updateHead = statement<'write', RevisionKey & { expectedRevision: string }, never>(
  'write', 'evaluation.update-dataset-head', `UPDATE evaluation_datasets SET revision=$5
    WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND dataset_id=$4 AND revision=$6 AND deleted_at IS NULL AND generation_source='manual'`,
  input => [...datasetValues(input), input.revision, input.expectedRevision],
);
const removeHead = statement<'write', DatasetKey, never>(
  'write', 'evaluation.remove-dataset-head', `UPDATE evaluation_datasets SET deleted_at=COALESCE(deleted_at, CURRENT_TIMESTAMP)
    WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND dataset_id=$4 AND generation_source='manual'`,
  datasetValues,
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
  },
);

function summary(row: DatasetRow): DatasetSummary {
  return {
    id: row.dataset_id, revision: row.revision, digest: row.digest, name: row.name, description: row.description ?? '',
    targetAgent: row.target_agent ?? '', targetSkill: row.target_skill ?? '', tags: JSON.parse(row.tags_json) as string[],
    datasetKind: row.dataset_kind, caseCount: row.case_count,
    createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString(),
    ...(row.generation_source === 'trace' && { generationSource: 'trace' as const, readOnly: true as const }),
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

const removeGeneratedHead = statement<'write', DatasetKey, never>(
  'write', 'evaluation.remove-generated-dataset-head', `UPDATE evaluation_datasets SET deleted_at=COALESCE(deleted_at, CURRENT_TIMESTAMP)
    WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND dataset_id=$4 AND generation_source='trace'`,
  datasetValues,
);

export async function publishGeneratedDataset(session: WriteSession, owner: Scope, input: DatasetWrite) {
  await session.execute(insertHead, { ...owner, ...input, source: 'trace' });
  await session.execute(insertRevision, { ...owner, ...input, revision: '1' });
}

export async function deleteGeneratedDataset(session: WriteSession, target: DatasetKey) {
  await session.execute(removeGeneratedHead, target);
}

type SaveVersion = {
  readonly draft: DatasetWrite;
  readonly revision: string;
  readonly requestDigest: string;
  readonly expectedRevision?: string;
};
type ReplayVersion = Pick<SaveVersion, 'requestDigest'> & { readonly operationKey: string };
type ListDatasets = { readonly cursor: string; readonly limit: number };
type GetVersion = { readonly id: string; readonly revision?: string };

interface DatasetStorageOperations {
  'evaluation.dataset.save-version': StorageOperation<'transaction', 'workspace', SaveVersion, DatasetVersion>;
  'evaluation.dataset.replay-version': StorageOperation<'snapshot', 'workspace', ReplayVersion, DatasetVersion | undefined>;
  'evaluation.dataset.list-datasets': StorageOperation<'snapshot', 'workspace', ListDatasets, readonly DatasetSummary[]>;
  'evaluation.dataset.get-version': StorageOperation<'snapshot', 'workspace', GetVersion, DatasetVersion | undefined>;
  'evaluation.dataset.remove-dataset': StorageOperation<'transaction', 'workspace', string, boolean>;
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
      typeof value.requestDigest !== 'string' || !isRecord(value.draft)) throw invalidStorageInput();
  const { draft } = value;
  if (typeof draft.id !== 'string' || !draft.id || typeof draft.digest !== 'string' ||
      typeof draft.timestamp !== 'string' || typeof draft.operationKey !== 'string' || !isRecord(draft.document) ||
      !Array.isArray(draft.document.cases) || !Array.isArray(draft.document.fields) || !Array.isArray(draft.document.tags)) {
    throw invalidStorageInput();
  }
  return value as SaveVersion;
}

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
        async run(context, session, { draft, revision, requestDigest, expectedRevision }) {
          const owner = scope(context);
          await session.execute(reserveOperation, { ...owner, operationKey: draft.operationKey, id: draft.id, revision, requestDigest });
          const version = { ...owner, ...draft, revision };
          if (expectedRevision) {
            const changed = await session.execute(updateHead, { ...version, expectedRevision });
            if (!changed.affectedRows) {
              const current = await readVersion(session, { ...owner, id: draft.id });
              if (!current) throw datasetError('DATASET_NOT_FOUND', 'not-found', '找不到该评测集。');
              if (current.readOnly) throw datasetError('DATASET_GENERATION_READ_ONLY', 'conflict', '生成的评测集仅供读取。');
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
    'evaluation.dataset.list-datasets': {
      kind: 'snapshot', scope: 'workspace',
      parseInput(input) {
        if (!isRecord(input) || typeof input.cursor !== 'string' || typeof input.limit !== 'number' ||
            !Number.isSafeInteger(input.limit) || input.limit < 1) throw invalidStorageInput();
        return { cursor: input.cursor, limit: input.limit };
      },
      handler: {
        async run(context, session, input) {
          return (await session.query(listDatasets, { ...scope(context), ...input })).map(summary);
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
    'evaluation.dataset.remove-dataset': {
      kind: 'transaction', scope: 'workspace',
      parseInput(input) {
        if (typeof input !== 'string' || !input) throw invalidStorageInput();
        return input;
      },
      handler: {
        guards: [{ resource: 'evaluation_datasets', keyFields: ['project_id', 'workspace_id', 'owner_id', 'dataset_id'], strategy: 'conditional-write' }],
        async run(context, session, id) {
          return (await session.execute(removeHead, { ...scope(context), id })).affectedRows > 0;
        },
      },
    },
  };
  const storage = createTransactionalStore<DatasetStorageOperations>(runner, registry, authorize);

  async function writeVersion(context: WorkspaceContext, draft: DatasetWrite, expectedRevision?: string) {
    authorize(context);
    if (expectedRevision === '9223372036854775807') {
      throw datasetError('DATASET_REVISION_LIMIT', 'conflict', '此评测集已达到版本上限。');
    }
    const revision = expectedRevision ? String(BigInt(expectedRevision) + 1n) : '1';
    const requestDigest = createHash('sha256').update(JSON.stringify([
      expectedRevision ? 'replace' : 'create', expectedRevision ? draft.id : null, expectedRevision ?? null, draft.digest,
    ])).digest('hex');

    try {
      return await storage.transaction('evaluation.dataset.save-version', context, { draft, revision, requestDigest, expectedRevision });
    } catch (error) {
      if (!hasStorageUniqueConflict(error)) throw error;
      const replay = await storage.read('evaluation.dataset.replay-version', context, { operationKey: draft.operationKey, requestDigest });
      if (!replay) throw error;
      return replay;
    }
  }

  return {
    list: (context, cursor, limit) => storage.read('evaluation.dataset.list-datasets', context, { cursor, limit }),
    get: (context, id, revision) => storage.read('evaluation.dataset.get-version', context, { id, revision }),
    create: writeVersion,
    replace: (context, input) => writeVersion(context, input, input.expectedRevision),
    remove: (context, id) => storage.transaction('evaluation.dataset.remove-dataset', context, id),
  };
}
