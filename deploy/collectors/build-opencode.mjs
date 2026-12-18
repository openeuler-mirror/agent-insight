import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const source = join(root, 'extensions/observation/agent-runtimes/opencode');
const output = process.argv[2];
if (!output) throw new Error('Pass the collector asset output directory.');
const executable = join(root, 'node_modules/esbuild/bin/esbuild');
const plugin = join(root, 'apps/client/src/bootstrap/opencode-plugin.ts');
for (const [entry, filename, major] of [
  [plugin, 'opencode-collector.js', 2],
  [plugin, 'opencode-v1-collector.js', 1],
  [join(source, 'run-uploader.ts'), 'opencode-uploader.cjs', 0],
]) {
  const format = major ? 'esm' : 'cjs';
  execFileSync(executable, [entry, '--define:__NATIVE_V2__=' + (major === 2), '--bundle', '--platform=node', '--target=node20',
    '--format=' + format, '--outfile=' + join(output, filename)], { stdio: 'inherit' });
}

writeFileSync(join(output, 'opencode-upgrade.cjs'), readFileSync(join(root, 'apps/client/src/install/opencode-upgrade.cjs')));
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
for (const [key, path] of [['opencode', 'opencode-collector.js'], ['opencode-v1', 'opencode-v1-collector.js'], ['opencode-upgrade', 'opencode-upgrade.cjs'], ['opencode-uploader', 'opencode-uploader.cjs']]) {
  const index = manifest.assets.findIndex(item => item.key === key && item.file === undefined);
  if (index < 0) manifest.assets.push({ key, path });
  else manifest.assets[index] = { key, path };
}
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
