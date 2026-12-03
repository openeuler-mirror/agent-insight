import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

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

const source = new URL('../../extensions/observation/agent-runtimes/codex/', import.meta.url);
const require = createRequire(source);
const { createStoredZip } = require('./collector/build-vsix.cjs');
function bundleFiles(folder, destination = folder) {
  const directory = new URL(folder + '/', source);
  return readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name)).flatMap(entry => {
    if (entry.isDirectory()) return bundleFiles(folder + '/' + entry.name, destination + '/' + entry.name);
    if (!entry.isFile()) throw new Error('Invalid Codex collector release file: ' + entry.name);
    return [{ name: destination + '/' + entry.name, data: readFileSync(new URL(entry.name, directory)) }];
  });
}
const entries = [...bundleFiles('collector', 'codex'), ...bundleFiles('shared')];
const payload = entries.map(({ name, data }) => ({ name, data: data.toString('base64'),
  hash: createHash('sha256').update(data).digest('hex') }));

const runner = `
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');
const scratch = mkdtempSync(join(tmpdir(), 'agent-insight-codex-'));
try {
  for (const { name, data, hash } of payload) {
    const bytes = Buffer.from(data, 'base64');
    if (createHash('sha256').update(bytes).digest('hex') !== hash) throw new Error('Codex collector bundle integrity check failed');
    const file = join(scratch, name);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
  }
  const result = spawnSync(process.execPath, [join(scratch, 'codex', 'install.cjs'), ...process.argv.slice(2)],
    { stdio: 'inherit', windowsHide: true });
  process.exitCode = result.status ?? 1;
} catch (error) {
  process.stderr.write('Codex installation failed: ' + error.message + '\\n');
  process.exitCode = 1;
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
`;
const setup = 'const payload = ' + JSON.stringify(payload) + ';\n' + runner;
for (const platform of ['linux', 'macos', 'windows']) {
  const extension = platform === 'windows' ? 'ps1' : 'sh';
  const filename = 'agent-insight-codex-setup.' + extension;
  const wrapper = platform === 'windows'
    ? "$ErrorActionPreference = 'Stop'\n@'\n" + setup + "\n'@ | node --input-type=commonjs - @args\nexit $LASTEXITCODE\n"
    : "#!/usr/bin/env bash\nset -eu\nnode --input-type=commonjs - \"$@\" <<'AGENT_INSIGHT_CODEX'\n" + setup + "\nAGENT_INSIGHT_CODEX\n";
  writeFileSync(join(output, filename), wrapper, { mode: 0o755 });
  const entry = { platform, variant:'standard', frameworks:['codex'], path:filename };
  const index = manifest.installers.findIndex(item => item?.platform === platform && item.variant === entry.variant &&
    item.frameworks?.length === 1 && item.frameworks[0] === 'codex');
  if (index < 0) manifest.installers.push(entry);
  else manifest.installers[index] = entry;
}

const codexAssets = {
  'install-modules.cjs': 'shared/install-modules.cjs',
  'trace-transport.cjs': 'shared/trace-transport.cjs',
  'codex-trace-core.cjs': 'collector/codex-trace-core.cjs',
  'config-core.cjs': 'collector/config-core.cjs',
  'hook-handler.cjs': 'collector/hook-handler.cjs',
  'relay.cjs': 'collector/relay.cjs',
  'install.cjs': 'collector/install.cjs',
  'uninstall.cjs': 'collector/uninstall.cjs',
  'self-check.cjs': 'collector/self-check.cjs',
  'build-vsix.cjs': 'collector/build-vsix.cjs',
  'extension-package.json': 'collector/vscode-extension/package.json',
  'extension.cjs': 'collector/vscode-extension/extension.cjs',
  'ide-trace-core.cjs': 'collector/vscode-extension/ide-trace-core.cjs',
  'extension.vsixmanifest': 'collector/vscode-extension/extension.vsixmanifest',
  'Content_Types.xml': 'collector/vscode-extension/[Content_Types].xml',
};
const key = 'codex.assets';
mkdirSync(join(output, key), { recursive:true });
function writeAsset(file, bytes) {
  writeFileSync(join(output,key,file),bytes);
  const entry = { key, file, path:key + '/' + file };
  const index = manifest.assets.findIndex(item => item?.key === key && item.file === file);
  if (index < 0) manifest.assets.push(entry);
  else manifest.assets[index] = entry;
}
writeAsset('codex-collector-bundle.zip', createStoredZip(entries, new Date(1980, 0, 1)));
for (const [name, file] of Object.entries(codexAssets)) {
  const target = new URL(file, source);
  if (!lstatSync(target).isFile()) throw new Error('Invalid Codex asset: ' + file);
  writeAsset(name, readFileSync(target));
}
writeFileSync(manifestPath, JSON.stringify(manifest,null,2) + '\n');
