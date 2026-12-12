import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { hasStorageUniqueConflict } from '../../foundation/storage/runtime/transaction-failure';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import type { AssetRecord, EvaluatorCatalogueRecords, EvaluatorVersions } from '../interfaces/internal/custom-evaluator-catalogue';

type Scope = { projectId: string; workspaceId: string; ownerId: string };
type CatalogueRow = { revision: string; catalog_json: string };
type WriteCatalogue = Scope & { expected: string; next: string; entries: readonly [string, EvaluatorVersions][] };
type AssetRow = { digest: string; import_token: string; name: string; artifact_json: string };

const owner = 'project_id=$1 AND workspace_id=$2 AND owner_id=$3';
const ownerValues = ({ projectId, workspaceId, ownerId }: Scope) => [projectId, workspaceId, ownerId];
const scope = ({ projectId, workspaceId, principalId }: WorkspaceContext) => ({ projectId, workspaceId, ownerId: principalId });
const readCatalogue = statement<'read', Scope, CatalogueRow>(
  'read', 'evaluation.read-custom-evaluator-catalogue',
  'SELECT revision::varchar AS revision, catalog_json FROM evaluation_custom_evaluator_catalogs WHERE ' + owner, ownerValues);
const insertCatalogue = statement<'write', WriteCatalogue, never>(
  'write', 'evaluation.insert-custom-evaluator-catalogue',
  'INSERT INTO evaluation_custom_evaluator_catalogs (project_id, workspace_id, owner_id, revision, catalog_json) VALUES ($1,$2,$3,$4,$5)',
  a => [...ownerValues(a), a.next, JSON.stringify(a.entries)]);
const replaceCatalogue = statement<'write', WriteCatalogue, never>(
  'write', 'evaluation.replace-custom-evaluator-catalogue',
  'UPDATE evaluation_custom_evaluator_catalogs SET revision=$4, catalog_json=$5 WHERE ' + owner + ' AND revision=$6',
  a => [...ownerValues(a), a.next, JSON.stringify(a.entries), a.expected]);
const assetColumns = 'digest, import_token, name, artifact_json';
const getByDigest = statement<'read', Scope & { selector: string }, AssetRow>(
  'read', 'evaluation.read-custom-evaluator-asset-digest',
  'SELECT ' + assetColumns + ' FROM evaluation_custom_evaluator_skill_assets WHERE ' + owner + ' AND digest=$4',
  a => [...ownerValues(a), a.selector]);
const getByToken = statement<'read', Scope & { selector: string }, AssetRow>(
  'read', 'evaluation.read-custom-evaluator-asset-token',
  'SELECT ' + assetColumns + ' FROM evaluation_custom_evaluator_skill_assets WHERE ' + owner + ' AND import_token=$4',
  a => [...ownerValues(a), a.selector]);
const insertAsset = statement<'write', Scope & AssetRecord, never>(
  'write', 'evaluation.insert-custom-evaluator-asset',
  'INSERT INTO evaluation_custom_evaluator_skill_assets (project_id, workspace_id, owner_id, ' + assetColumns +
    ') VALUES ($1,$2,$3,$4,$5,$6,$7)',
  a => [...ownerValues(a), a.digest, a.importToken, a.name, JSON.stringify(a.artifact)]);

type StagedSkill = { digest: string; folder: string; expires_at_ms: string | number };

const readStaged = statement<'read', Scope & { token: string }, StagedSkill>(
  'read', 'evaluation.read-custom-evaluator-import',
  'SELECT digest, folder, expires_at_ms FROM evaluation_custom_evaluator_skill_imports WHERE ' + owner + ' AND import_token=$4',
  a => [...ownerValues(a), a.token]);
const insertStaged = statement<'write', Scope & { token: string; digest: string; folder: string; expiresAt: number }, never>(
  'write', 'evaluation.insert-custom-evaluator-import',
  'INSERT INTO evaluation_custom_evaluator_skill_imports (project_id, workspace_id, owner_id, import_token, digest, folder, expires_at_ms)' +
  ' VALUES ($1,$2,$3,$4,$5,$6,$7)', a => [...ownerValues(a), a.token, a.digest, a.folder, a.expiresAt]);
const pruneStaged = statement<'write', Scope & { now: number }, never>(
  'write', 'evaluation.prune-custom-evaluator-imports',
  'DELETE FROM evaluation_custom_evaluator_skill_imports WHERE ' + owner + ' AND expires_at_ms <= $4',
  a => [...ownerValues(a), a.now]);

function uniqueFailure(error: unknown) {
  return hasStorageUniqueConflict(error);
}

export function createCustomEvaluatorPostgresql(runner: TransactionRunner<WorkspaceContext>): EvaluatorCatalogueRecords {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.custom-evaluator');
  const stagedSkill = storage.snapshot('read-import', async (session, context, token: string) => {
    const [row] = await session.query(readStaged, { ...scope(context), token });
    return row && { digest: row.digest, folder: row.folder, expiresAt: Number(row.expires_at_ms) };
  });
  const stageSkill = storage.transaction('save-import', async (session, context, token: string, digest: string, folder: string,
    now: number, expiresAt: number) => {
    const key = scope(context);
    await session.execute(pruneStaged, { ...key, now });
    await session.execute(insertStaged, { ...key, token, digest, folder, expiresAt });
  });
  const getAssetOperation = storage.snapshot('get-asset',
    async (session, context, kind: 'token' | 'digest', selector: string) => {
      const [row] = await session.query(kind === 'token' ? getByToken : getByDigest, { ...scope(context), selector });
      return row && { digest: row.digest, importToken: row.import_token, name: row.name, artifact: JSON.parse(row.artifact_json) as ArtifactRef };
    });
  const readCatalogueOperation = storage.snapshot('read-catalogue', async (session, context) => {
    const [row] = await session.query(readCatalogue, scope(context));
    return row ? { revision: row.revision, entries: JSON.parse(row.catalog_json) as [string, EvaluatorVersions][] }
      : { revision: '0', entries: [] };
  });
  const replaceCatalogueOperation = storage.transaction('replace-catalogue',
    async (
      session, _context,
      expected: string,
      input: { expected: string; next: string; entries: readonly [string, EvaluatorVersions][]; projectId: string; workspaceId: string; ownerId: string; },
      next: string,
    ) => {
      if (expected === '0') {
        await session.execute(insertCatalogue, input);
        return next;
      }
      return (await session.execute(replaceCatalogue, input)).affectedRows ? next : undefined;
    });
  const saveAssetOperation = storage.transaction('save-asset', async (session, context, value: AssetRecord) => {
    await session.execute(insertAsset, { ...scope(context), ...value });
  });

  async function asset(context: WorkspaceContext, kind: 'token' | 'digest', selector: string) {
    return getAssetOperation(context, kind, selector);
  }
  return {
    stagedSkill, stageSkill,
    asset,
    read: readCatalogueOperation,
    async compareAndSet(context, expected, entries) {
      const next = (BigInt(expected) + 1n).toString(10);
      const input = { ...scope(context), expected, next, entries };
      try {
        return await replaceCatalogueOperation(context, expected, input, next);
      } catch (error) {
        if (uniqueFailure(error)) return undefined;
        throw error;
      }
    },
    async saveAsset(context, value) {
      try {
        await saveAssetOperation(context, value);
        return value;
      } catch (error) {
        if (!uniqueFailure(error)) throw error;
        const previous = await asset(context, 'digest', value.digest);
        if (!previous) throw error;
        return previous;
      }
    },
  };
}
