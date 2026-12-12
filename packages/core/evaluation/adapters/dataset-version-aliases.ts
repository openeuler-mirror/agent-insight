import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { defineStatement } from '../../foundation/storage/runtime/statements';

interface VersionRef { id: string; revision: string; digest: string }
const lookup = defineStatement<'read', string, VersionRef>('read', 'evaluation.dataset-version-alias',
  'SELECT dataset_id AS id, revision, digest FROM evaluation_dataset_version_aliases WHERE alias_key=$1', key => [key]);
const insert = defineStatement<'write', VersionRef & { key: string }, never>('write', 'evaluation.save-dataset-version-alias',
  'INSERT INTO evaluation_dataset_version_aliases (alias_key,dataset_id,revision,digest) VALUES ($1,$2,$3,$4) ON CONFLICT (alias_key) DO NOTHING',
  ref => [ref.key, ref.id, ref.revision, ref.digest]);

function aliasKey(context: WorkspaceContext, datasetId: string, versionId: string) {
  return createHash('sha256').update(JSON.stringify([context.projectId, context.workspaceId, context.principalId, datasetId, versionId])).digest('hex');
}

export function createDatasetVersionAliases(runner: TransactionRunner<WorkspaceContext>) {
  const store = registerTransactions(runner, 'workspace', 'evaluation.dataset-version-aliases');
  return {
    resolve: store.snapshot('resolve', async (session, context, datasetId: string, versionId: string) => {
      const [ref] = await session.query(lookup, aliasKey(context, datasetId, versionId));
      return ref;
    }),
    bind: store.transaction('bind', async (session, context, datasetId: string, versionId: string, ref: VersionRef) => {
      const key = aliasKey(context, datasetId, versionId);
      await session.execute(insert, { ...ref, key });
      const [stored] = await session.query(lookup, key);
      if (!stored || stored.id !== ref.id || stored.revision !== ref.revision || stored.digest !== ref.digest) {
        throw new Error('Historical dataset version is already bound to another revision.');
      }
    }),
  };
}
