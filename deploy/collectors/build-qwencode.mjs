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

const root = new URL('../../extensions/observation/agent-runtimes/qwencode/', import.meta.url);
const configuration = readFileSync(new URL('configure.mjs', root), 'utf8');
const manualInstall = readFileSync(new URL('install.mjs', root), 'utf8');
const license = readFileSync(new URL('../../LICENSE', import.meta.url), 'utf8').trimEnd().split(/\r?\n/)
  .map(line => '# ' + line).join('\n');
const filename = 'agent-insight-qwencode-setup.sh';
const installer = `#!/usr/bin/env bash
${license}
set -eu
node --input-type=module - <<'AGENT_INSIGHT_QWENCODE'
${configuration}
await installCollector();
AGENT_INSIGHT_QWENCODE
`;

function publish(file, content) {
  const temporary = file + '.' + process.pid + '.tmp';
  writeFileSync(temporary, content, { flag: 'wx' });
  renameSync(temporary, file);
}

publish(join(output, filename), installer);
for (const platform of ['linux', 'macos']) {
  const entry = { variant: 'standard', platform, frameworks: ['qwencode'], path: filename };
  const index = manifest.installers.findIndex(item => item?.variant === entry.variant && item.platform === platform &&
    Array.isArray(item.frameworks) && item.frameworks.length === 1 && item.frameworks[0] === 'qwencode');
  if (index < 0) manifest.installers.push(entry);
  else manifest.installers[index] = entry;
}
mkdirSync(join(output, 'qwencode-collector'), { recursive: true });
for (const [file, contents] of [['configure.mjs', configuration], ['install.mjs', manualInstall]]) {
  const path = 'qwencode-collector/' + file;
  publish(join(output, path), contents);
  const entry = { key: 'qwencode-collector', file, path };
  const index = manifest.assets.findIndex(item => item?.key === entry.key && item.file === file);
  if (index < 0) manifest.assets.push(entry);
  else manifest.assets[index] = entry;
}
publish(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
