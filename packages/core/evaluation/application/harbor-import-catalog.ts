import { randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { BenchmarkManifest } from '../interfaces/benchmark-service';
import type { HarborImportRecords, HarborImportSource } from '../interfaces/harbor-import';
import { runWithHarborLease } from './harbor-work-lease';

export interface HarborImport extends HarborImportSource {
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
      result = records.register(context, entries).then(conflicts => {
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
    async list(context: WorkspaceContext, datasetId?: string) {
      const selected = datasetId === undefined ? ids : ids.filter(id => id === datasetId.toLowerCase());
      if (!selected.length) return [];
      const entries = await records.published(context, selected);
      const published = new Map(entries.filter(entry => entry.digest === sources.get(entry.id)?.digest).map(entry => [entry.id, entry.manifest]));
      return selected.flatMap(id => published.get(id) ?? []);
    },
    async work(context: WorkspaceContext) {
      const allowed = await eligible(context);
      if (!allowed.length || context.signal?.aborted) return false;
      const id = await records.due(context, allowed);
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
