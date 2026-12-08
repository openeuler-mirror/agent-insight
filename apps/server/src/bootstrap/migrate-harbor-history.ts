import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createBenchmarkRecords } from '../../../../packages/core/evaluation/adapters/benchmark-native-postgresql';
import { openLegacyHarborHistory } from '../../../../packages/core/evaluation/adapters/legacy-harbor-postgresql';
import { migrateLegacyHarborExperiment } from '../../../../packages/core/evaluation/application/legacy-harbor-history';
import { createPlatformStorage } from '../../../../packages/core/foundation/storage/runtime/platform-runtime';
import { readLegacyHarborSnapshots } from '../../../../extensions/evaluation/benchmarks/harbor';
import { databaseConfig, required, storageAdapters } from './config';

type Mapping = { legacyWorkspace: string; legacyOwner: string; projectId: string; workspaceId: string; principalId: string;
  clients?: Record<string, string> };

function mapping(value: unknown): value is Mapping {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<Mapping>;
  const id = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(value);
  return id(item.legacyWorkspace) && id(item.legacyOwner) && id(item.projectId) && id(item.workspaceId) && id(item.principalId) &&
    (item.clients === undefined || !!item.clients && typeof item.clients === 'object' && !Array.isArray(item.clients) &&
      Object.entries(item.clients).every(([from, to]) => id(from) && id(to)));
}

async function main() {
  const [mapPath, mode, ...rest] = process.argv.slice(2);
  if (!mapPath || rest.length || mode !== undefined && mode !== '--apply') throw new Error('Pass a migration mapping JSON and, to write, --apply.');
  const input: unknown = JSON.parse(await readFile(mapPath, 'utf8'));
  if (!Array.isArray(input) || !input.length || !input.every(mapping)) throw new Error('Invalid legacy account mapping.');
  const sources = input.map(item => JSON.stringify([item.legacyWorkspace, item.legacyOwner]));
  if (new Set(sources).size !== sources.length) throw new Error('A legacy account can only be mapped once.');
  const apply = mode === '--apply';
  const old = openLegacyHarborHistory(required('LEGACY_HARBOR_DATABASE_URL'), resolve(required('LEGACY_HARBOR_ARTIFACT_DIRECTORY')));
  const storage = apply ? createPlatformStorage({
    ...databaseConfig(), artifactDirectory: required('OBS_ARTIFACT_DIRECTORY'), adapters: storageAdapters(),
  }) : undefined;
  const store = resolve(required('EVALUATION_HARBOR_STORE'));
  const records = storage ? createBenchmarkRecords(storage.transactional.runner) : undefined;
  try {
    for (const item of input) {
      const context = { projectId: item.projectId, workspaceId: item.workspaceId, principalId: item.principalId, requestId: randomUUID() };
      for await (const experiment of old.experiments(item.legacyWorkspace, item.legacyOwner, context, storage?.artifacts)) {
        experiment.clientId = item.clients?.[experiment.clientId] ?? experiment.clientId;
        const snapshots = await readLegacyHarborSnapshots(store, process.env.EVALUATION_HARBOR_PYTHON ?? 'python3', experiment.cases);
        const result = await migrateLegacyHarborExperiment(context, records, experiment, snapshots);
        process.stdout.write(JSON.stringify({ mode: apply ? 'applied' : 'preview', ...result }) + '\n');
      }
    }
  } finally {
    await Promise.all([old.close(), storage?.close()]);
  }
}

void main().catch(error => {
  const message = error instanceof Error && /^(Pass a migration|Invalid legacy|A legacy account|Legacy |[A-Z_]+ is required)/.test(error.message)
    ? error.message : 'Harbor history migration failed. Check the source database, artifact directory, and target storage configuration.';
  process.stderr.write(message + '\n');
  process.exitCode = 1;
});
