import { randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { BenchmarkManifest } from '../interfaces/benchmark-service';
import type { HarborCatalogItem, HarborImportRecords, HarborImportSource } from '../interfaces/harbor-import';
import { benchmarkError } from '../validation/benchmark-input';
import { runWithHarborLease } from './harbor-work-lease';

export interface HarborImport extends HarborImportSource {
  name?: string;
  description?: string;
  autoImport?: boolean;
  hasSnapshot(manifest: BenchmarkManifest): Promise<boolean>;
  load(signal: AbortSignal): Promise<BenchmarkManifest>;
}

export function createHarborImportCatalog(records: HarborImportRecords, entries: readonly HarborImport[], report: (error: unknown) => void,
  leaseMs = 45_000) {
  const sources = new Map(entries.map(entry => [entry.id, entry]));
  const ids = [...sources.keys()];
  const registered = new Map<string, Promise<readonly string[]>>();

  function eligible(context: WorkspaceContext) {
    let result = registered.get(context.projectId);
    if (!result) {
      result = records.register(context, entries.filter(entry => entry.autoImport !== false)).then(conflicts => {
        for (const id of conflicts) report(new Error(`Harbor dataset ${id} is already registered with another source.`));
        const excluded = new Set(conflicts);
        return ids.filter(id => !excluded.has(id));
      }).catch(error => {
        registered.delete(context.projectId);
        throw error;
      });
      registered.set(context.projectId, result);
    }
    return result;
  }

  return {
    description: (datasetId: string) => sources.get(datasetId.toLowerCase())?.description,
    async catalog(context: WorkspaceContext): Promise<HarborCatalogItem[]> {
      if (!ids.length) return [];
      const [rows, manifests] = await Promise.all([records.states(context, ids), records.published(context, ids)]);
      const states = new Map(rows.map(row => [row.id, row]));
      const ready = new Map(manifests.map(row => [row.id, row.manifest]));
      return Promise.all(entries.map(async (entry): Promise<HarborCatalogItem> => {
        const state = states.get(entry.id);
        const manifest = state?.digest === entry.digest ? ready.get(entry.id) : undefined;
        if (manifest && !await entry.hasSnapshot(manifest)) return { id: entry.id, name: manifest.name, state: 'unavailable' };
        return { id: entry.id, name: manifest?.name ?? entry.name ?? entry.id,
          state: manifest ? 'ready' : !state ? 'available' : state.digest !== entry.digest ? 'unavailable' : state.retrying ? 'retrying' : 'importing',
          ...(manifest && { datasetId: manifest.id, caseCount: manifest.cases.length }) };
      }));
    },
    async request(context: WorkspaceContext, id: string) {
      const source = sources.get(id);
      if (!source) throw benchmarkError('BENCHMARK_NOT_FOUND', 'not-found', 'The selected dataset is unavailable.');
      if ((await records.register(context, [source])).length) {
        throw benchmarkError('HARBOR_IMPORT_SOURCE_CHANGED', 'conflict', 'The configured dataset source has changed.');
      }
      const [published] = await records.published(context, [id]);
      if (published && !await source.hasSnapshot(published.manifest)) {
        throw benchmarkError('HARBOR_SNAPSHOT_MISSING', 'conflict', 'Restore the published Harbor dataset snapshot before using it.');
      }
    },
    async list(context: WorkspaceContext, datasetId?: string) {
      const selected = datasetId === undefined ? ids : ids.filter(id => id === datasetId.toLowerCase());
      if (!selected.length) return [];
      const rows = await records.published(context, selected);
      const published = new Map(rows.map(row => [row.id, row]));
      const manifests = await Promise.all(selected.map(async id => {
        const row = published.get(id);
        const source = sources.get(id)!;
        if (row?.digest === source.digest && await source.hasSnapshot(row.manifest)) return row.manifest;
      }));
      return manifests.filter((manifest): manifest is BenchmarkManifest => !!manifest);
    },
    async work(context: WorkspaceContext) {
      const allowed = await eligible(context);
      if (!allowed.length || context.signal?.aborted) return false;
      const matched = (await records.states(context, allowed)).filter(row => row.digest === sources.get(row.id)?.digest);
      const id = matched.length ? await records.due(context, matched.map(row => row.id)) : undefined;
      if (!id) return false;
      const source = sources.get(id)!;
      const claim = { id, digest: source.digest, ticket: randomUUID() };
      if (!await records.claim(context, claim, leaseMs)) return false;
      try {
        await runWithHarborLease(leaseMs, context.signal, () => records.renew(context, claim, leaseMs), async signal => {
          const manifest = await source.load(signal);
          if (!signal.aborted) await records.publish(context, claim, manifest);
        });
      } catch (error) {
        if (!context.signal?.aborted) {
          await records.retry(context, claim, 60_000);
          report(error);
        }
      }
      return true;
    },
  };
}
