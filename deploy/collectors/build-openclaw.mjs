import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
const filename = 'agent-insight-openclaw-setup.sh';
const source = readFileSync(new URL('../../extensions/observation/agent-runtimes/openclaw/setup.mjs', import.meta.url), 'utf8');
writeFileSync(join(output, filename), "#!/usr/bin/env bash\nset -eu\nnode --input-type=module - <<'AGENT_INSIGHT_OPENCLAW'\n" +
  source + "\nAGENT_INSIGHT_OPENCLAW\n", { mode: 0o755 });
for (const platform of ['linux', 'macos']) {
  const installer = { platform, variant: 'standard', frameworks: ['openclaw'], path: filename };
  const index = manifest.installers.findIndex(entry => entry?.platform === platform && entry.variant === installer.variant &&
    entry.frameworks?.length === 1 && entry.frameworks[0] === 'openclaw');
  if (index === -1) manifest.installers.push(installer);
  else manifest.installers[index] = installer;
}
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
