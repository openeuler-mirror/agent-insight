import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const output = process.argv[2];
if (!output) throw new Error('Pass the collector asset output directory.');
mkdirSync(output, { recursive: true });

const source = fileURLToPath(new URL('../../extensions/observation/agent-runtimes/llamaindex/', import.meta.url));
const filename = 'agent-insight-llamaindex.zip';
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

execFileSync('python3', ['-I', '-c', `
import os
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

source = Path(sys.argv[1])
target = Path(sys.argv[2])
package = source / 'agent_insight_llamaindex'
if not (package / '__init__.py').is_file():
    raise RuntimeError('The LlamaIndex collector package is missing.')
temporary = target.with_name(f'{target.name}.{os.getpid()}.tmp')
try:
    with ZipFile(temporary, 'x') as archive:
        for path in sorted(package.rglob('*.py')):
            if path.is_file() and not path.is_symlink():
                archive.writestr(path.relative_to(source).as_posix(), path.read_bytes(), compress_type=ZIP_DEFLATED)
    temporary.replace(target)
finally:
    temporary.unlink(missing_ok=True)
`, source, join(output, filename)], { stdio: 'inherit' });

const asset = { key: 'llamaindex-collector', path: filename };
const index = manifest.assets.findIndex(item => item?.key === asset.key && item.file === undefined);
if (index < 0) manifest.assets.push(asset);
else manifest.assets[index] = asset;
const temporary = manifestPath + '.' + process.pid + '.tmp';
writeFileSync(temporary, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
renameSync(temporary, manifestPath);
