import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const output = process.argv[2];
if (!output) throw new Error('Pass the collector asset output directory.');
mkdirSync(output, { recursive: true });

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

function publish(file, content) {
  const temporary = file + '.' + process.pid + '.tmp';
  writeFileSync(temporary, content, { flag: 'wx' });
  renameSync(temporary, file);
}

const source = new URL('../../extensions/observation/agent-runtimes/mcts-xgovernor/', import.meta.url);
const packageFiles = ['core.cjs', 'gateway.cjs', 'install.cjs', 'mcts-config.cjs', 'mcts-failure.cjs', 'run.cjs'];
const sharedFiles = ['shared/collaboration-transport.cjs', 'shared/trace-transport.cjs'];
const files = Object.fromEntries([...packageFiles, ...sharedFiles].map(name => {
  const file = new URL(name, source);
  if (!lstatSync(file).isFile()) throw new Error('Invalid MCTS collector asset: ' + name);
  return [name, readFileSync(file)];
}));

const archiveName = 'mcts-xgovernor-collector.zip';
const archive = join(output, archiveName);
const stagingArchive = archive + '.' + process.pid + '.tmp';
try {
  execFileSync('python3', ['-I', '-B', '-c', `
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

source = Path(sys.argv[1])
with ZipFile(sys.argv[2], 'x') as archive:
    for name in sys.argv[3:]:
        filename = name if name.startswith('shared/') else 'mcts-xgovernor-proxy/' + name
        archive.writestr(ZipInfo(filename), (source / name).read_bytes(), compress_type=ZIP_DEFLATED)
`, fileURLToPath(source), stagingArchive, ...Object.keys(files)],
  { stdio: ['ignore', 'inherit', 'inherit'], timeout: 15_000, killSignal: 'SIGKILL' });
  renameSync(stagingArchive, archive);
} finally {
  rmSync(stagingArchive, { force: true });
}
const asset = { key: 'mcts-xgovernor.assets', file: archiveName, path: archiveName };
const assetIndex = manifest.assets.findIndex(item => item?.key === asset.key && item.file === asset.file);
if (assetIndex < 0) manifest.assets.push(asset);
else manifest.assets[assetIndex] = asset;

const installerName = 'mcts-xgovernor-setup.sh';
const serializedFiles = Object.fromEntries(Object.entries(files).map(([name, body]) => [name, body.toString('base64')]));
publish(join(output, installerName), `#!/bin/sh
set -eu
node - <<'AGENT_INSIGHT_MCTS_INSTALL'
const { spawnSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');
const files = ${JSON.stringify(serializedFiles)};
const staging = mkdtempSync(join(tmpdir(), 'agent-insight-mcts-install-'));
try {
  for (const [name, bytes] of Object.entries(files)) {
    const file = join(staging, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, Buffer.from(bytes, 'base64'));
  }
  const result = spawnSync(process.execPath, [join(staging, 'install.cjs')], { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(staging, { recursive: true, force: true });
}
AGENT_INSIGHT_MCTS_INSTALL
`);
for (const platform of ['linux', 'macos']) {
  const entry = { variant: 'standard', platform, frameworks: ['mcts-xgovernor'], path: installerName };
  const index = manifest.installers.findIndex(item => item?.variant === entry.variant && item.platform === platform &&
    item.frameworks?.length === 1 && item.frameworks[0] === 'mcts-xgovernor');
  if (index < 0) manifest.installers.push(entry);
  else manifest.installers[index] = entry;
}
publish(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
