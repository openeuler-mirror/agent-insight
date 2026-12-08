import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BenchmarkManifest } from '../../../../packages/core/evaluation/interfaces/benchmark-service';

const script = fileURLToPath(new URL('./import_catalog.py', import.meta.url));
const hubRef = /^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*(?:@[A-Za-z0-9][\w.:-]*)?$/;
type ImportEntry = { id: string; name: string; autoImport: boolean } & ({ hub: string } | { source: string; benchmarkKey?: string });

function readImports(path: string, reservedIds: readonly string[]): ImportEntry[] {
  const input: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(input) || input.length > 100) throw new Error('Configure an array of at most 100 Harbor dataset imports.');
  const entries: ImportEntry[] = [];
  const ids = new Set(reservedIds.map(id => id.toLowerCase()));
  for (const item of input) {
    if (!item || typeof item !== 'object' || Array.isArray(item) ||
        (item.autoImport !== undefined && typeof item.autoImport !== 'boolean')) {
      throw new Error('Invalid Harbor dataset import entry.');
    }
    if (item.autoImport === undefined) continue;
    const { id, name, hub, source, benchmarkKey } = item;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id) || ids.has(id.toLowerCase()) ||
        (name !== undefined && (typeof name !== 'string' || !name.trim() || Buffer.byteLength(name) > 200 || name.includes('\0'))) ||
        (hub === undefined) === (source === undefined) ||
        (hub !== undefined && (typeof hub !== 'string' || hub.length > 256 || !hubRef.test(hub))) ||
        (source !== undefined && (typeof source !== 'string' || !source.trim() || source.includes('\0'))) ||
        (benchmarkKey !== undefined && (source === undefined || benchmarkKey !== 'swe-bench/swe-bench-verified'))) {
      throw new Error('A Harbor dataset import needs a unique ID and exactly one valid Hub or local source.');
    }
    ids.add(id.toLowerCase());
    const label = name?.trim() ?? hub?.split('/')[1].split('@')[0] ?? id;
    if (Buffer.byteLength(label) > 200) throw new Error('Harbor dataset name exceeds its length limit.');
    entries.push({ id, name: label, autoImport: item.autoImport, ...(hub ? { hub } : { source: resolve(dirname(path), source), benchmarkKey }) });
  }
  return entries;
}

export function createHarborImports(options: {
  configPath: string; store: string; harborCli?: string; python?: string;
  reservedIds?: readonly string[];
  parseManifest(input: unknown): BenchmarkManifest;
}) {
  const entries = readImports(resolve(options.configPath), options.reservedIds ?? []);

  async function importOne(entry: ImportEntry, signal?: AbortSignal) {
    const result = await new Promise<string>((resolve, reject) => {
      const child = execFile(options.python ?? 'python3', [script, options.store, options.harborCli ?? 'harbor'],
        { signal, timeout: 660_000, maxBuffer: 32 * 1024 ** 2 }, (error, stdout) => {
          if (error) reject(new Error('Could not import or read Harbor dataset ' + entry.id, { cause: error }));
          else resolve(stdout);
        });
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(JSON.stringify(entry));
    });
    const value = JSON.parse(result);
    if (value.state !== 'ready') throw new Error('Missing publication receipt for Harbor dataset ' + entry.id);
    const manifest = options.parseManifest(value.manifest);
    if (manifest.id !== entry.id || manifest.adapterKey !== 'harbor') throw new Error('Invalid Harbor publication receipt for ' + entry.id);
    return manifest;
  }

  return entries.map(entry => ({
    id: entry.id.toLowerCase(),
    name: entry.name,
    autoImport: entry.autoImport,
    digest: createHash('sha256').update(JSON.stringify([entry.id, 'hub' in entry ? ['hub', entry.hub]
      : ['source', entry.source, ...(entry.benchmarkKey ? [entry.benchmarkKey] : [])]])).digest('hex'),
    load: (signal: AbortSignal) => importOne(entry, signal),
  }));
}
