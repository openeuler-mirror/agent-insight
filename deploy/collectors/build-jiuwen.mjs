import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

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

const root = new URL('../../extensions/observation/agent-runtimes/jiuwen/', import.meta.url);
const extension = readFileSync(new URL('extension.py', root));
const metadata = readFileSync(new URL('extension.yaml', root));
const args = [extension, metadata].map(value => value.toString('base64'));
const setup = readFileSync(new URL('setup.mjs', root), 'utf8') + '\nconfigureJiuwen(...' + JSON.stringify(args) + ');\n';
publish(join(output, 'jiuwenswarm-setup.sh'), "#!/usr/bin/env bash\nset -eu\nnode --input-type=module - <<'AGENT_INSIGHT_JIUWEN'\n"
  + setup + 'AGENT_INSIGHT_JIUWEN\n');
publish(join(output, 'jiuwenswarm-setup.ps1'), "$ErrorActionPreference = 'Stop'\n@'\n" + setup +
  "'@ | node --input-type=module -\nexit $LASTEXITCODE\n");
for (const platform of ['linux', 'macos', 'windows']) {
  const path = platform === 'windows' ? 'jiuwenswarm-setup.ps1' : 'jiuwenswarm-setup.sh';
  const row = { platform, variant: 'standard', frameworks: ['jiuwen'], path };
  const index = manifest.installers.findIndex(item => item?.platform === platform && item.variant === 'standard' &&
    item.frameworks?.length === 1 && item.frameworks[0] === 'jiuwen');
  if (index === -1) manifest.installers.push(row);
  else manifest.installers[index] = row;
}
publish(join(output, 'extension.py'), extension);
const key = 'jiuwen-extension';
const entry = { key, path: 'extension.py' };
const index = manifest.assets.findIndex(item => item?.key === key && item.file === undefined);
if (index === -1) manifest.assets.push(entry);
else manifest.assets[index] = entry;
publish(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
