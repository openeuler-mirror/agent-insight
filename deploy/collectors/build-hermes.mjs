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

const root = new URL('../../extensions/observation/agent-runtimes/hermes/', import.meta.url);
const plugin = readFileSync(new URL('__init__.py', root));
const pluginManifest = readFileSync(new URL('plugin.yaml', root));
const license = readFileSync(new URL('../../LICENSE', import.meta.url));
const setup = readFileSync(new URL('setup.mjs', root), 'utf8');
const payload = [plugin, pluginManifest, license].map(bytes => bytes.toString('base64'));
const filename = 'agent-insight-hermes-setup.sh';
const installer = `#!/usr/bin/env bash
set -eu
node --input-type=module - <<'AGENT_INSIGHT_HERMES_INSTALL'
${setup}
configureHermes(...${JSON.stringify(payload)});
AGENT_INSIGHT_HERMES_INSTALL
if command -v hermes >/dev/null 2>&1; then
  if (unset AGENT_INSIGHT_API_KEY AGENT_INSIGHT_CAPTURE_TOKEN; hermes plugins enable agent_insight_hermes --no-allow-tool-override); then
    echo 'Agent Insight Hermes plugin enabled. Restart Hermes to start reporting.'
    exit 0
  fi
fi
echo 'Agent Insight Hermes plugin files installed. Enable them with: hermes plugins enable agent_insight_hermes --no-allow-tool-override'
`;

function publish(file, data) {
  const temporary = file + '.' + process.pid + '.tmp';
  writeFileSync(temporary, data, { flag: 'wx' });
  renameSync(temporary, file);
}

publish(join(output, filename), installer);
for (const platform of ['linux', 'macos']) {
  const entry = { platform, variant: 'standard', frameworks: ['hermes'], path: filename };
  const index = manifest.installers.findIndex(item => item?.variant === 'standard' && item.platform === platform &&
    Array.isArray(item.frameworks) && item.frameworks.length === 1 && item.frameworks[0] === 'hermes');
  if (index < 0) manifest.installers.push(entry);
  else manifest.installers[index] = entry;
}
for (const [key, path, bytes] of [
  ['hermes-plugin', 'hermes-plugin.py', plugin], ['hermes-plugin-manifest', 'hermes-plugin.yaml', pluginManifest],
  ['hermes-plugin-license', 'hermes-plugin-LICENSE.txt', license],
]) {
  publish(join(output, path), bytes);
  const index = manifest.assets.findIndex(item => item?.key === key && item.file === undefined);
  if (index < 0) manifest.assets.push({ key, path });
  else manifest.assets[index] = { key, path };
}
publish(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
