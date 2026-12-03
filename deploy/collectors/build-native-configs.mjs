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

const runtimeSources = new URL('../../extensions/observation/agent-runtimes/', import.meta.url);
for (const [framework, platforms] of [['codeagent', ['linux', 'macos']], ['actrail', ['linux']]]) {
  const filename = framework + '-setup.sh';
  publish(join(output, filename), readFileSync(new URL(framework + '/setup.sh', runtimeSources)));
  for (const platform of platforms) {
    const entry = { variant: 'standard', platform, frameworks: [framework], path: filename };
    const index = manifest.installers.findIndex(item => item?.variant === entry.variant && item.platform === platform &&
      item.frameworks?.length === 1 && item.frameworks[0] === framework);
    if (index < 0) manifest.installers.push(entry);
    else manifest.installers[index] = entry;
  }
}
publish(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
