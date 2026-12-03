/* Copyright (c) 2026 Huawei Technologies Co., Ltd. SPDX-License-Identifier: Apache-2.0 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const collector = fileURLToPath(new URL('../', import.meta.url));
const processOptions = { stdio: ['ignore', 'inherit', 'inherit'], timeout: 30_000, killSignal: 'SIGKILL' };

function sourcesIn(root) {
  return readdirSync(root, { withFileTypes: true }).flatMap(entry => {
    const file = join(root, entry.name);
    if (entry.isDirectory()) return sourcesIn(file);
    return entry.isFile() && file.endsWith('.java') ? [file] : [];
  }).sort();
}

export function buildJetBrainsPlugin(ideHome, destination) {
  const locations = [resolve(ideHome, 'Contents'), resolve(ideHome)];
  const ide = locations.find(path => existsSync(join(path, 'lib')) && statSync(join(path, 'lib')).isDirectory());
  if (!ide) throw new Error('JETBRAINS_HOME must identify the JetBrains IDE that supplies the plugin libraries.');
  const javac = process.platform === 'win32' ? 'javac.exe' : 'javac';
  const compiler = [join(ide, 'jbr', 'Contents', 'Home', 'bin', javac), join(ide, 'jbr', 'bin', javac)]
    .find(file => existsSync(file));
  if (!compiler) throw new Error('The selected JetBrains IDE must include its JBR javac compiler.');

  const resources = join(root, 'src/main/resources');
  const plugin = readFileSync(join(resources, 'META-INF/plugin.xml'), 'utf8');
  const version = /<version>([0-9]+(?:\.[0-9]+)+)<\/version>/.exec(plugin)?.[1];
  if (!version) throw new Error('The Qoder plugin version is missing from plugin.xml.');
  const temporary = destination + '.' + process.pid + '.tmp';
  const staging = mkdtempSync(join(tmpdir(), 'qoder-jetbrains-build-'));
  try {
    const classes = join(staging, 'classes');
    mkdirSync(classes);
    execFileSync(compiler, ['--release', '17', '-encoding', 'UTF-8', '-cp', join(ide, 'lib', '*'), '-d', classes,
      ...sourcesIn(join(root, 'src/main/java'))], processOptions);
    mkdirSync(dirname(destination), { recursive: true });
    execFileSync('python3', ['-I', '-B', '-c', `
import io
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

classes, resources, collector = map(Path, sys.argv[1:4])
version, target = sys.argv[4:]

def put(archive, name, contents):
    archive.writestr(ZipInfo(name, (2000, 1, 1, 0, 0, 0)), contents, compress_type=ZIP_DEFLATED)

jar = io.BytesIO()
with ZipFile(jar, 'w') as archive:
    for root in (classes, resources):
        for file in sorted(root.rglob('*')):
            if file.is_file() and not file.is_symlink():
                put(archive, file.relative_to(root).as_posix(), file.read_bytes())
    for name in ('qoder_trace_collector.mjs', 'qoder_uploader_client.mjs', 'qoder_setup.mjs', 'qoder_token_usage_env.mjs'):
        put(archive, 'collector/' + name, (collector / name).read_bytes())

with ZipFile(target, 'x') as archive:
    put(archive, f'agent-insight-qoder-jetbrains/lib/agent-insight-qoder-jetbrains-{version}.jar', jar.getvalue())
`, classes, resources, collector, version, temporary], processOptions);
    renameSync(temporary, destination);
  } finally {
    rmSync(temporary, { force: true });
    rmSync(staging, { recursive: true, force: true });
  }
  return destination;
}
