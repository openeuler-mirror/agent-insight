import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildDesktopVsix } from '../../extensions/observation/agent-runtimes/qoder/desktop/build-vsix.mjs';
import { buildJetBrainsPlugin } from '../../extensions/observation/agent-runtimes/qoder/jetbrains/build-plugin.mjs';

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

const root = new URL('../../extensions/observation/agent-runtimes/qoder/', import.meta.url);
const names = ['install-qoder-cn.mjs', 'qoder_setup.mjs', 'qoder_token_usage_env.mjs',
  'qoder_trace_collector.mjs', 'qoder_uploader_client.mjs'];
const files = Object.fromEntries(names.map(name => [name, readFileSync(new URL(name, root)).toString('base64')]));
const license = readFileSync(new URL('../../LICENSE', import.meta.url), 'utf8').trimEnd().split(/\r?\n/)
  .map(line => '# ' + line).join('\n');
const filename = 'qoder-cn-cli-setup.sh';
const installer = `#!/usr/bin/env bash
${license}
set -eu
node --input-type=module - <<'AGENT_INSIGHT_QODER_INSTALL'
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const files = ${JSON.stringify(files)};
const staging = mkdtempSync(join(tmpdir(), 'agent-insight-qoder-install-'));
try {
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(staging, name), Buffer.from(bytes, 'base64'));
  const result = spawnSync(process.execPath, [join(staging, 'install-qoder-cn.mjs')], { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(staging, { recursive: true, force: true });
}
AGENT_INSIGHT_QODER_INSTALL
`;

function publish(file, content) {
  const temporary = file + '.' + process.pid + '.tmp';
  writeFileSync(temporary, content, { flag: 'wx' });
  renameSync(temporary, file);
}

publish(join(output, filename), installer);
const desktop = { key: 'qoder-desktop-vsix', path: 'agent-insight-qoder.vsix' };
buildDesktopVsix(join(output, desktop.path));
const desktopIndex = manifest.assets.findIndex(item => item?.key === desktop.key && item.file === undefined);
if (desktopIndex < 0) manifest.assets.push(desktop);
else manifest.assets[desktopIndex] = desktop;
if (process.env.JETBRAINS_HOME) {
  const jetbrains = { key: 'qoder-jetbrains-plugin', path: 'agent-insight-qoder-jetbrains.zip' };
  buildJetBrainsPlugin(process.env.JETBRAINS_HOME, join(output, jetbrains.path));
  const index = manifest.assets.findIndex(item => item?.key === jetbrains.key && item.file === undefined);
  if (index < 0) manifest.assets.push(jetbrains);
  else manifest.assets[index] = jetbrains;
}
for (const platform of ['linux', 'macos']) {
  const entry = { variant: 'standard', platform, frameworks: ['qoder'], path: filename };
  const index = manifest.installers.findIndex(item => item?.variant === entry.variant && item.platform === platform &&
    Array.isArray(item.frameworks) && item.frameworks.length === 1 && item.frameworks[0] === 'qoder');
  if (index < 0) manifest.installers.push(entry);
  else manifest.installers[index] = entry;
}
publish(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
