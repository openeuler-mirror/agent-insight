import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const output = process.argv[2];
if (!output) throw new Error('Pass the collector asset output directory.');
mkdirSync(output, { recursive: true });
const source = fileURLToPath(new URL('../../extensions/observation/agent-runtimes/qwenpaw/', import.meta.url));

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

function writeArtifact(name, data, mode = 0o644) {
  const path = join(output, name);
  const staged = path + '.' + process.pid + '.tmp';
  writeFileSync(staged, data, { flag: 'wx', mode });
  renameSync(staged, path);
}

const archive = execFileSync('python3', ['-I', '-B', '-c', [
  'import io, sys',
  'from pathlib import Path',
  'from zipfile import ZIP_DEFLATED, ZipFile',
  'root = Path(sys.argv[1])',
  'package = root / "qwenpaw_insight"',
  'files = [root / name for name in ("LICENSE", "NOTICE", "README.md", "pyproject.toml")]',
  'files.extend(path for path in package.rglob("*") if path.is_file() and path.suffix in (".py", ".json"))',
  'if not (package / "_plugin_assets" / "backend.py").is_file(): raise RuntimeError("The QwenPaw hook plugin is missing.")',
  'buffer = io.BytesIO()',
  'with ZipFile(buffer, "w", compression=ZIP_DEFLATED) as archive:',
  '    for path in sorted(files):',
  '        if not path.is_symlink():',
  '            archive.writestr(path.relative_to(root).as_posix(), path.read_bytes())',
  'sys.stdout.buffer.write(buffer.getvalue())',
].join('\n'), source], { maxBuffer: 8 * 1024 * 1024 });

const boundary = 'AGENT_INSIGHT_QWENPAW_INSTALLER';
const setup = [
  '#!/usr/bin/env bash',
  'set -eu',
  'umask 077',
  'python_executable=""',
  'if [ -n "\${AGENT_INSIGHT_QWENPAW_PYTHON:-}" ]; then',
  '  candidates=("$AGENT_INSIGHT_QWENPAW_PYTHON")',
  'else',
  '  candidates=(python3 python)',
  'fi',
  'for candidate in "\${candidates[@]}"; do',
  '  if "$candidate" -I -c "import sys; raise SystemExit(sys.version_info < (3, 11))" 2>/dev/null; then',
  '    python_executable="$candidate"',
  '    break',
  '  fi',
  'done',
  'if [ -z "$python_executable" ]; then',
  '  echo "QwenPaw collector installation requires Python 3.11 or newer." >&2',
  '  exit 1',
  'fi',
  "exec \"$python_executable\" -I -B - <<'" + boundary + "'",
  'from base64 import b64decode',
  'from io import BytesIO',
  'import sys',
  'from tempfile import TemporaryDirectory',
  'from zipfile import ZipFile',
  'with TemporaryDirectory(prefix="agent-insight-qwenpaw-") as directory:',
  "    with ZipFile(BytesIO(b64decode('" + archive.toString('base64') + "'))) as package:",
  '        package.extractall(directory)',
  '    sys.path.insert(0, directory)',
  '    from qwenpaw_insight.cli import main',
  '    sys.exit(main(["install", "--require-credentials"]))',
  boundary,
  '',
].join('\n');

const asset = { key: 'qwenpaw-collector', path: 'agent-insight-qwenpaw.zip' };
const filename = 'qwenpaw-install.sh';
writeArtifact(asset.path, archive);
writeArtifact(filename, setup, 0o755);
const assetIndex = manifest.assets.findIndex(item => item?.key === asset.key && item.file === undefined);
if (assetIndex < 0) manifest.assets.push(asset);
else manifest.assets[assetIndex] = asset;
for (const platform of ['linux', 'macos']) {
  const entry = { variant: 'standard', platform, frameworks: ['qwenpaw'], path: filename };
  const index = manifest.installers.findIndex(item => item?.variant === entry.variant && item.platform === platform &&
    Array.isArray(item.frameworks) && item.frameworks.length === 1 && item.frameworks[0] === 'qwenpaw');
  if (index < 0) manifest.installers.push(entry);
  else manifest.installers[index] = entry;
}
writeArtifact('manifest.json', JSON.stringify(manifest, null, 2) + '\n');
