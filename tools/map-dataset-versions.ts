import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { databaseConfig, required, storageAdapters } from '../apps/server/src/bootstrap/config';
import { createDatasetVersionAliases } from '../packages/core/evaluation/adapters/dataset-version-aliases';
import { createDatasetTransactions } from '../packages/core/evaluation/adapters/dataset-transactions';
import { createPlatformStorage } from '../packages/core/foundation/storage/runtime/platform-runtime';

async function main() {
  const [file, mode, ...rest] = process.argv.slice(2);
  if (!file || rest.length || mode && mode !== '--apply') throw new Error('Usage: map-dataset-versions.ts mapping.json [--apply]');
  const rows = JSON.parse(await readFile(file, 'utf8'));
  if (!Array.isArray(rows) || !rows.length) throw new Error('Expected a non-empty list of dataset version mappings.');
  const projectId = required('PROJECT_ID');
  const storage = createPlatformStorage({ ...databaseConfig(), artifactDirectory: required('PLATFORM_ARTIFACT_DIRECTORY'), adapters: storageAdapters() });
  try {
    const store = createDatasetTransactions(storage.transactional.runner, projectId);
    const aliases = createDatasetVersionAliases(storage.transactional.runner);
    const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
    for (const row of rows) {
      if (!row || ![row.legacyDatasetId, row.legacyVersionId, row.datasetId].every(value => typeof value === 'string' && uuid.test(value)) ||
          typeof row.principalId !== 'string' || !row.principalId.trim() || typeof row.revision !== 'string' ||
          !/^[1-9][0-9]{0,18}$/.test(row.revision) || !/^sha256:[a-f0-9]{64}$/.test(row.digest)) throw new Error('Invalid mapping.');
      const context = { projectId, workspaceId: projectId, principalId: row.principalId, requestId: randomUUID() };
      const version = await store.get(context, row.datasetId, row.revision);
      if (!version || version.digest !== row.digest) throw new Error('Target dataset revision or digest does not match this owner.');
      const ref = { id: version.id, revision: version.revision, digest: version.digest };
      const bound = await aliases.resolve(context, row.legacyDatasetId, row.legacyVersionId);
      if (bound && (bound.id !== ref.id || bound.revision !== ref.revision || bound.digest !== ref.digest)) throw new Error('Historical version mapping conflicts.');
      if (mode === '--apply') await aliases.bind(context, row.legacyDatasetId, row.legacyVersionId, ref);
    }
    console.info(mode === '--apply' ? 'Applied' : 'Verified', rows.length, 'dataset version mappings.');
  } finally { await storage.close(); }
}

void main().catch(error => { console.error(error instanceof Error ? error.message : 'Dataset mapping failed.'); process.exitCode = 1; });
