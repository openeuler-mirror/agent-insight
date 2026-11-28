import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { defineStatement as statement } from '../../foundation/storage/adapters/transactional/postgresql/session';
import type {
  ReadSession, TransactionRunner, WriteSession,
} from '../../foundation/storage/storage-interfaces/transaction-session';
import { datasetError } from '../application/datasets';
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
  v.description, v.target_agent, v.target_skill, v.dataset_kind, v.case_count, v.tags_json`;

const listDatasets = statement<'read', Scope & { cursor: string; limit: number }, DatasetRow>(
  'read', 'evaluation.list-datasets', `SELECT ${summaries}
    FROM evaluation_datasets h JOIN evaluation_dataset_revisions v ON ${join} AND v.revision=h.revision
    WHERE ${owner} AND ($4::varchar IS NULL OR h.dataset_id>$4) ORDER BY h.dataset_id LIMIT $5`,
  input => [...scopeValues(input), input.cursor || null, input.limit],
);
const getVersion = statement<'read', DatasetKey & { revision?: string }, RevisionRow>(
  'read', 'evaluation.get-dataset-revision', `SELECT ${summaries}, v.fields_json, v.cases_json
    FROM evaluation_datasets h JOIN evaluation_dataset_revisions v ON ${join} AND v.revision=COALESCE($5::bigint, h.revision)
    WHERE ${owner} AND h.dataset_id=$4`,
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
const insertHead = statement<'write', DatasetKey & { timestamp: string }, never>(
  'write', 'evaluation.insert-dataset-head', `INSERT INTO evaluation_datasets
    (project_id, workspace_id, owner_id, dataset_id, revision, created_at) VALUES ($1,$2,$3,$4,1,$5)`,
  input => [...datasetValues(input), input.timestamp],
);
const updateHead = statement<'write', RevisionKey & { expectedRevision: string }, never>(
  'write', 'evaluation.update-dataset-head', `UPDATE evaluation_datasets SET revision=$5
    WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND dataset_id=$4 AND revision=$6`,
  input => [...datasetValues(input), input.revision, input.expectedRevision],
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

export function createDatasetTransactions(runner: TransactionRunner<WorkspaceContext>, projectId: string): DatasetPersistence {
  function scope(context: WorkspaceContext): Scope {
    if (context.projectId !== projectId || context.workspaceId !== projectId || !context.principalId) {
      throw datasetError('PROJECT_FORBIDDEN', 'forbidden', '没有该项目的访问权限。');
    }
    return { projectId, workspaceId: context.workspaceId, ownerId: context.principalId };
  }

  async function writeVersion(context: WorkspaceContext, input: DatasetWrite, expectedRevision?: string) {
    const ownerScope = scope(context);
    if (expectedRevision === '9223372036854775807') {
      throw datasetError('DATASET_REVISION_LIMIT', 'conflict', '此评测集已达到版本上限。');
    }
    const revision = expectedRevision ? String(BigInt(expectedRevision) + 1n) : '1';
    const requestDigest = createHash('sha256').update(JSON.stringify([
      expectedRevision ? 'replace' : 'create', expectedRevision ? input.id : null, expectedRevision ?? null, input.digest,
    ])).digest('hex');

    const key = { ...ownerScope, operationKey: input.operationKey };
    return runner.transaction(context, async (session: WriteSession) => {
      await session.execute(reserveOperation, { ...key, id: input.id, revision, requestDigest });
      const version = { ...ownerScope, ...input, revision };
      if (expectedRevision) {
        const changed = await session.execute(updateHead, { ...version, expectedRevision });
        if (!changed.affectedRows) {
          const current = await readVersion(session, { ...ownerScope, id: input.id });
          if (!current) throw datasetError('DATASET_NOT_FOUND', 'not-found', '找不到该评测集。');
          throw datasetError('DATASET_REVISION_CONFLICT', 'conflict', '评测集已更新，请重新加载后再编辑。');
        }
      } else {
        await session.execute(insertHead, version);
      }
      await session.execute(insertRevision, version);
      const saved = await readVersion(session, version);
      if (!saved) throw new Error('Dataset revision could not be read after insertion');
      return saved;
    }).catch(async (error: unknown) => {
      if ((error as { code?: string } | undefined)?.code !== '23505') throw error;
      return runner.read(context, async session => {
        const [existing] = await session.query(getOperation, key);
        if (!existing) throw error;
        if (existing.request_digest !== requestDigest) {
          throw datasetError('DATASET_OPERATION_CONFLICT', 'conflict', '该操作编号已用于其他评测集请求。');
        }
        const original = await readVersion(session, { ...ownerScope, id: existing.dataset_id, revision: existing.revision });
        if (!original) throw new Error('Dataset receipt does not reference a version');
        return original;
      });
    });
  }

  return {
    async list(context, cursor, limit) {
      const selector = { ...scope(context), cursor, limit };
      return runner.read(context, async session => (await session.query(listDatasets, selector)).map(summary));
    },
    async get(context, id, revision) {
      const selector = { ...scope(context), id, revision };
      return runner.read(context, session => readVersion(session, selector));
    },
    create: (context, input) => writeVersion(context, input),
    replace: (context, input) => writeVersion(context, input, input.expectedRevision),
  };
}
