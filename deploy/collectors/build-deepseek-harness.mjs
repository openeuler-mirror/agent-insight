import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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

const source = new URL('../../extensions/observation/agent-runtimes/deepseek-harness/', import.meta.url);
const assets = ['package.json', 'index.js', 'cordis.patch.yml', 'process-lock.mjs', 'dsh-context-source.mjs',
  'dsh-context-details.mjs', 'replay-compat.mjs'];
const sourceHash = createHash('sha256');
const files = [...assets, 'LICENSE', 'NOTICE'].map(name => {
  const file = new URL(name, source);
  if (!lstatSync(file).isFile()) throw new Error('Invalid Harness plugin release asset: ' + name);
  const bytes = readFileSync(file);
  sourceHash.update(name).update('\0').update(bytes).update('\0');
  return { name, data: bytes.toString('base64'), sha256: createHash('sha256').update(bytes).digest('hex') };
});
const bundle = { digest: sourceHash.digest('hex'), files };
const filename = 'agent-insight-deepseek-harness-setup.sh';
const installer = readFileSync(new URL('setup.mjs', source), 'utf8');
writeFileSync(join(output, filename), "#!/usr/bin/env bash\nset -eu\nnode --input-type=module - <<'AGENT_INSIGHT_DSH'\n" +
  'const bundle = ' + JSON.stringify(bundle) + ';\n' + installer + "\nAGENT_INSIGHT_DSH\n", { mode: 0o755 });

for (const platform of ['linux', 'macos']) {
  const framework = 'deepseek-harness';
  const entry = { platform, variant: 'standard', frameworks: [framework], path: filename };
  const index = manifest.installers.findIndex(item => item?.platform === platform && item.variant === entry.variant &&
    item.frameworks?.length === 1 && item.frameworks[0] === framework);
  if (index < 0) manifest.installers.push(entry);
  else manifest.installers[index] = entry;
}
const key = 'deepseek-harness.assets';
mkdirSync(join(output, key), { recursive: true });
for (const { name, data } of files.filter(entry => assets.includes(entry.name))) {
  writeFileSync(join(output, key, name), Buffer.from(data, 'base64'));
  const entry = { key, file: name, path: key + '/' + name };
  const index = manifest.assets.findIndex(item => item?.key === key && item.file === name);
  if (index < 0) manifest.assets.push(entry);
  else manifest.assets[index] = entry;
}
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
