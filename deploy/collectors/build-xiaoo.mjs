import { registerCollector } from './register-collector.mjs';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const output = process.argv[2];
if (!output) throw new Error('Pass the collector asset output directory.');
mkdirSync(output, { recursive: true });

const source = fileURLToPath(new URL('../../extensions/observation/agent-runtimes/xiaoo/', import.meta.url));
const collector = readFileSync(join(source, 'collector.py'));
const installer = readFileSync(join(source, 'install.py'), 'utf8');
const manifestPath = join(output, 'manifest.json');
let manifest;
try {
  manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  manifest = { version: 1, installers: [], assets: [] };
}
if (manifest.version !== 1 || !Array.isArray(manifest.installers) || !Array.isArray(manifest.assets)) {
  throw new Error('The client distribution manifest must use version 1.');
}

function replace(path, bytes, mode = 0o644) {
  const target = join(output, path);
  const temporary = target + '.' + process.pid + '.tmp';
  writeFileSync(temporary, bytes, { mode, flag: 'wx' });
  renameSync(temporary, target);
}

const boundary = 'AGENT_INSIGHT_XIAOO_INSTALLER';
const artifact = [
  '#!/usr/bin/env bash',
  'set -eu',
  'for python in python3 python3.15 python3.14 python3.13 python3.12 python3.11; do',
  '  if "$python" -I -c "import tomllib" 2>/dev/null; then break; fi',
  '  python=""',
  'done',
  '[ -n "$python" ] || { echo "The xiaoO installer requires Python 3.11 or newer on PATH." >&2; exit 1; }',
  "exec \"$python\" -I - <<'" + boundary + "'",
  installer,
  "setup('" + collector.toString('base64') + "')",
  boundary,
  '',
].join('\n');
const asset = { key: 'xiaoo-collector', path: 'xiaoo-collector.py' };
const filename = 'xiaoo-install.sh';
replace(asset.path, collector);
replace(filename, artifact, 0o755);
const assetIndex = manifest.assets.findIndex(row => row?.key === asset.key && row.file === undefined);
if (assetIndex < 0) manifest.assets.push(asset);
else manifest.assets[assetIndex] = asset;
registerCollector(manifest, 'xiaoo', { unix: filename });
replace('manifest.json', JSON.stringify(manifest, null, 2) + '\n');
