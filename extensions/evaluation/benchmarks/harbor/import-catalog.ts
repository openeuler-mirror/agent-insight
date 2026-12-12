import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import type { BenchmarkManifest } from '../../../../packages/core/evaluation/interfaces/benchmark-service';

const script = fileURLToPath(new URL('./import_catalog.py', import.meta.url));
const hubRef = /^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*(?:@[A-Za-z0-9][\w.:-]*)?$/;
type ImportEntry = { id: string; name: string; description?: string; autoImport: boolean } & (
  { hub: string } | { source: string; benchmarkKey?: string }
);

function readImportConfig(path: string): unknown {
  const content = readFileSync(path, 'utf8');
  try {
    return JSON.parse(content);
  } catch (error) {
    if (!/\.ya?ml$/i.test(path)) throw error;
  }
  return parseYaml(content);
}

function readImports(path: string | undefined, reservedIds: readonly string[], report: (error: Error) => void): ImportEntry[] {
  if (!path) return reservedIds.some(id => id.toLowerCase() === 'swe-bench-verified') ? [] : [{
    id: 'swe-bench-verified', name: 'SWE-bench Verified', hub: 'swe-bench/swe-bench-verified', autoImport: true,
  }];
  let input: unknown;
  try {
    input = readImportConfig(path);
    if (!Array.isArray(input) || input.length > 100) throw new Error('Expected a list of at most 100 dataset entries.');
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not read Benchmark dataset list at ${path}: ${reason}`, { cause: error });
  }
  const entries: ImportEntry[] = [];
  const ids = new Set(reservedIds.map(id => id.toLowerCase()));
  for (const [index, item] of input.entries()) {
    if (item && typeof item === 'object' && !Array.isArray(item) &&
        (item.autoImport === undefined || (item.autoImport === false && item.hub === undefined && item.source === undefined))) continue;
    const invalid = (reason: string) => report(new Error(`Benchmark dataset list entry ${index + 1} at ${path}: ${reason}`));
    if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.autoImport !== 'boolean') {
      invalid('expected an object with a boolean autoImport field.');
      continue;
    }
    const { id, name, description, hub, source, benchmarkKey } = item;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id) || ids.has(id.toLowerCase()) ||
        (name !== undefined && (typeof name !== 'string' || !name.trim() || Buffer.byteLength(name) > 200 || name.includes('\0'))) ||
        (hub === undefined) === (source === undefined) ||
        (hub !== undefined && (typeof hub !== 'string' || hub.length > 256 || !hubRef.test(hub))) ||
        (source !== undefined && (typeof source !== 'string' || !source.trim() || source.includes('\0'))) ||
        (benchmarkKey !== undefined && (source === undefined || benchmarkKey !== 'swe-bench/swe-bench-verified'))) {
      invalid('expected a unique ID and exactly one valid Hub or local source.');
      continue;
    }
    if (description !== undefined && (typeof description !== 'string' || description.length > 200 || description.includes('\0'))) {
      invalid('expected a description of at most 200 characters.');
      continue;
    }
    const label = name?.trim() ?? hub?.split('/')[1].split('@')[0] ?? id;
    if (Buffer.byteLength(label) > 200) {
      invalid('dataset name exceeds its length limit.');
      continue;
    }
    ids.add(id.toLowerCase());
    const local = source?.trim();
    const location = hub ? { hub } : { source: local === '~' || local.startsWith('~/')
      ? resolve(homedir(), '.' + local.slice(1)) : resolve(dirname(path), local), benchmarkKey };
    entries.push({ id, name: label, description: description?.trim(), autoImport: item.autoImport, ...location });
  }
  return entries;
}

export function createHarborImports(options: {
  configPath?: string; store: string; harborCli?: string; python?: string;
  reservedIds?: readonly string[];
  report?: (error: Error) => void;
  parseManifest(input: unknown): BenchmarkManifest;
}) {
  const entries = readImports(options.configPath && resolve(options.configPath), options.reservedIds ?? [], options.report ?? console.warn);

  async function importOne(entry: ImportEntry, signal?: AbortSignal) {
    const result = await new Promise<string>((resolve, reject) => {
      const child = execFile(options.python ?? 'python3', [script, options.store, ...(options.harborCli ? [options.harborCli] : [])],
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

  async function hasSnapshot(manifest: BenchmarkManifest) {
    const versions = new Set<string>();
    for (const item of manifest.cases) {
      const value = item.evaluationPayload;
      if (!value || typeof value !== 'object' || Array.isArray(value) ||
          typeof value.datasetVersion !== 'string' || !/^[0-9a-f]{64}$/.test(value.datasetVersion)) return false;
      versions.add(value.datasetVersion);
    }
    for (const version of versions) {
      const snapshot = await lstat(resolve(options.store, 'datasets', version)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      });
      if (!snapshot?.isDirectory()) return false;
    }
    return versions.size > 0;
  }

  return entries.map(({ description, ...entry }) => ({
    id: entry.id.toLowerCase(),
    name: entry.name,
    description,
    hasSnapshot,
    autoImport: entry.autoImport,
    digest: createHash('sha256').update(JSON.stringify([entry.id, 'hub' in entry ? ['hub', entry.hub]
      : ['source', entry.source, ...(entry.benchmarkKey ? [entry.benchmarkKey] : [])]])).digest('hex'),
    load: (signal: AbortSignal) => importOne(entry, signal),
  }));
}
