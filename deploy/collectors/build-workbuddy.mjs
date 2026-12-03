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

const source = new URL('../../extensions/observation/agent-runtimes/workbuddy/windows/', import.meta.url);
const key = 'workbuddy-collector';
const names = ['workbuddy_setup.mjs', 'collector.mjs', 'session-registry.mjs', 'mapper.cjs', 'sdk-log.cjs', 'trace-transport.cjs'];
const files = Object.fromEntries(names.map(name => [name, readFileSync(new URL(name, source))]));
const setup = `
$ErrorActionPreference = 'Stop'
$runtime = $null
foreach ($base in @($env:LOCALAPPDATA, $env:ProgramFiles)) {
  if (-not $base) { continue }
  foreach ($name in @('Programs\\WorkBuddy\\WorkBuddy.exe', 'WorkBuddy\\WorkBuddy.exe')) {
    $candidate = Join-Path $base $name
    if (Test-Path -LiteralPath $candidate -PathType Leaf) { $runtime = $candidate; break }
  }
  if ($runtime) { break }
}
$previousElectronMode = $env:ELECTRON_RUN_AS_NODE
if ($runtime) { $env:ELECTRON_RUN_AS_NODE = '1' }
else { $runtime = (Get-Command node -CommandType Application).Source }
$files = @{
${Object.entries(files).map(([name, content]) => `  '${name}' = '${content.toString('base64')}'`).join('\n')}
}
$staging = Join-Path ([IO.Path]::GetTempPath()) ('agent-insight-workbuddy-' + [Guid]::NewGuid().ToString('N'))
New-Item -Path $staging -ItemType Directory | Out-Null
try {
  foreach ($file in $files.GetEnumerator()) {
    [IO.File]::WriteAllBytes((Join-Path $staging $file.Key), [Convert]::FromBase64String($file.Value))
  }
  & $runtime (Join-Path $staging 'workbuddy_setup.mjs')
  if ($LASTEXITCODE -ne 0) { throw 'WorkBuddy collector setup failed.' }
} finally {
  $env:ELECTRON_RUN_AS_NODE = $previousElectronMode
  Remove-Item -LiteralPath $staging -Recurse -Force
}
`;

const filename = 'workbuddy-setup.ps1';
publish(join(output, filename), setup);
const installer = { variant: 'standard', platform: 'windows', frameworks: ['workbuddy'], path: filename };
const previous = manifest.installers.findIndex(item => item?.variant === installer.variant && item.platform === installer.platform &&
  item.frameworks?.length === 1 && item.frameworks[0] === 'workbuddy');
if (previous < 0) manifest.installers.push(installer);
else manifest.installers[previous] = installer;

mkdirSync(join(output, key), { recursive: true });
for (const [file, bytes] of Object.entries(files)) {
  const asset = { key, file, path: key + '/' + file };
  publish(join(output, asset.path), bytes);
  const index = manifest.assets.findIndex(item => item?.key === key && item.file === file);
  if (index < 0) manifest.assets.push(asset);
  else manifest.assets[index] = asset;
}
publish(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
