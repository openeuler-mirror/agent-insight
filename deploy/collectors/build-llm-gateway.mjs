import { createHash } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { releaseComponents } from '../../apps/client/src/capabilities/llm-gateway/inference_runtime.mjs';

const output = process.argv[2];
if (!output) throw new Error('Pass the client installation artifact output directory.');

const components = releaseComponents.map(name => {
  const directory = name.startsWith('model-proxy.') ? 'cli' : 'src/capabilities/llm-gateway';
  const bytes = readFileSync(new URL('../../apps/client/' + directory + '/' + name, import.meta.url));
  return { name, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, data: bytes.toString('base64') };
});
const metadata = components.map(({ name, sha256, bytes }) => ({ name, sha256, bytes }));
const release = 'release-' + createHash('sha256').update(JSON.stringify(metadata)).digest('hex').slice(0, 24);
const bundle = 'llm-gateway-bundle.json';

function publish(path, value) {
  const temporary = path + '.' + process.pid + '.tmp';
  writeFileSync(temporary, JSON.stringify(value) + '\n', { flag: 'wx' });
  renameSync(temporary, path);
}
publish(join(output, bundle), { version: 1, release, components });

const indexPath = join(output, 'manifest.json');
let index;
try { index = JSON.parse(readFileSync(indexPath, 'utf8')); }
catch (error) {
  if (error.code !== 'ENOENT') throw error;
  index = { version: 1, installers: [], assets: [] };
}
if (index.version !== 1 || !Array.isArray(index.installers) || !Array.isArray(index.assets)) {
  throw new Error('The client distribution manifest must use version 1.');
}
const asset = { key: 'llm-gateway-bundle', path: bundle };
index.assets = index.assets.filter(item => item.key !== asset.key);
index.assets.push(asset);
publish(indexPath, index);
