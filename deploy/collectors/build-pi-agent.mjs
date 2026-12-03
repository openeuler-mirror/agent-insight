import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const output = process.argv[2] && resolve(process.argv[2]);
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

const source = fileURLToPath(new URL('../../extensions/observation/agent-runtimes/pi-agent/', import.meta.url));
const { files } = createRequire(import.meta.url)(join(source, 'install.cjs'));
const entries = [...files, 'install.cjs'].map(path => [path, readFileSync(join(source, path))]);
const payload = JSON.stringify(entries.map(([path, bytes]) => [path, bytes.toString('base64')]));
const filename = 'pi-agent-setup.sh';
const launch = [
  '#!/usr/bin/env bash', 'set -eu', "node --input-type=module - <<'AGENT_INSIGHT_PI_INSTALL'",
  "import { spawnSync } from 'node:child_process';",
  "import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';",
  "import { tmpdir } from 'node:os';",
  "import { dirname, join } from 'node:path';",
  "const stage = mkdtempSync(join(tmpdir(), 'agent-insight-pi-'));",
  'try {',
  '  for (const [name, bytes] of ' + payload + ') {',
  '    const file = join(stage, name);',
  '    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });',
  "    writeFileSync(file, Buffer.from(bytes, 'base64'), { mode: 0o600 });",
  '  }',
  "  const result = spawnSync(process.execPath, [join(stage, 'install.cjs')], { stdio: 'inherit' });",
  '  process.exitCode = result.status ?? 1;',
  '} finally {',
  '  rmSync(stage, { recursive: true, force: true });',
  '}',
  'AGENT_INSIGHT_PI_INSTALL',
  '',
].join('\n');
publish(join(output, filename), launch);
for (const platform of ['linux', 'macos']) {
  const entry = { platform, variant: 'standard', frameworks: ['pi-agent'], path: filename };
  const index = manifest.installers.findIndex(row => row?.platform === platform && row.variant === 'standard' &&
    row.frameworks?.length === 1 && row.frameworks[0] === 'pi-agent');
  if (index < 0) manifest.installers.push(entry);
  else manifest.installers[index] = entry;
}

const archive = 'pi-agent-bundle.zip';
const temporary = join(output, 'pi-agent-bundle.' + process.pid + '.zip');
execFileSync('python3', ['-I', '-c', [
  'import sys',
  'from pathlib import Path',
  'from zipfile import ZipFile, ZIP_DEFLATED',
  'with ZipFile(sys.argv[1], "x", compression=ZIP_DEFLATED) as archive:',
  '    for name in sys.argv[2:]:',
  '        archive.writestr(name, Path(name).read_bytes())',
].join('\n'), temporary, ...entries.map(([path]) => path)], { cwd: source });
renameSync(temporary, join(output, archive));
for (const [file, bytes] of [[archive, readFileSync(join(output, archive))], ...entries.map(([path, contents]) => [basename(path), contents])]) {
  const relative = 'pi-agent/' + file;
  mkdirSync(join(output, 'pi-agent'), { recursive: true });
  publish(join(output, relative), bytes);
  const entry = { key: 'pi-agent.assets', file, path: relative };
  const index = manifest.assets.findIndex(row => row?.key === entry.key && row.file === file);
  if (index < 0) manifest.assets.push(entry);
  else manifest.assets[index] = entry;
}
publish(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
