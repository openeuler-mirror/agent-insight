import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const output = process.argv[2];
if (!output) throw new Error('Pass the device client installation artifact output directory.');
mkdirSync(output, { recursive: true });
const root = fileURLToPath(new URL('../../', import.meta.url));
const executable = join(root, 'node_modules/esbuild/bin/esbuild');
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const cli = join(root, 'apps/client/cli');
const worker = 'device-client.cjs';
const installer = 'device-client-install.sh';
const enterpriseAdmin = 'jiuwen-enterprise-admin.tar.gz';
const options = ['--bundle', '--platform=node', '--target=node20', '--format=cjs',
  '--define:process.env.WS_NO_BUFFER_UTIL="1"', '--define:process.env.WS_NO_UTF_8_VALIDATE="1"'];
const harborDirectory = join(root, 'extensions/evaluation/benchmarks/harbor');
const harborAssets = {};
function addHarborAssets(prefix = '') {
  const entries = readdirSync(join(harborDirectory, prefix), { withFileTypes: true });
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name, 'en'))) {
    if (entry.name.startsWith('.') || entry.name === '__pycache__') continue;
    const name = prefix + entry.name;
    if (entry.isDirectory()) addHarborAssets(name + '/');
    else if (entry.isFile() && (/\.(?:py|cjs|Dockerfile|lock|json)$/.test(name) || name === 'jiuwen-runtime.sh' || name === 'reliability/opencode/index.ts')) {
      harborAssets[name] = readFileSync(join(harborDirectory, name), 'utf8');
    }
  }
}
addHarborAssets();
const agentAssets = JSON.parse(readFileSync(join(harborDirectory, 'client-assets.json'), 'utf8'));
for (const { directory, source, files } of Object.values(agentAssets)) {
  for (const file of files) {
    harborAssets[`${directory}/${file}`] = readFileSync(join(root, source, file), 'utf8');
  }
}
const temporary = mkdtempSync(join(tmpdir(), 'agent-insight-device-build-'));
try {
  const injected = join(temporary, 'harbor-assets.js');
  writeFileSync(injected, 'export const __AGENT_INSIGHT_HARBOR_ASSETS__ = ' + JSON.stringify(harborAssets) + ';\n');
  execFileSync(executable, [join(cli, 'run-installed-device.ts'), ...options, '--inject:' + injected,
    '--log-override:empty-import-meta=silent', '--outfile=' + join(output, worker)], { stdio: 'inherit' });
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
const code = execFileSync(executable, [join(cli, 'install-device-client.ts'), ...options,
  '--define:__AGENT_INSIGHT_DEVICE_VERSION__=' + JSON.stringify(version)], { encoding: 'utf8' });
if (code.split('"__AGENT_INSIGHT_INSTALL_ORIGIN__"').length !== 2) throw new Error('Expected exactly one device installer origin placeholder.');
const shell = '#!/usr/bin/env bash\nset -eu\ncommand -v node >/dev/null 2>&1 || { echo "Agent Insight setup requires Node.js 20.3 or newer." >&2; exit 1; }\n' +
  'node -e \'process.exit(Number(process.versions.node.split(".")[0]) >= 20 && typeof AbortSignal.any === "function" ? 0 : 1)\' || { echo "Agent Insight setup requires Node.js 20.3 or newer." >&2; exit 1; }\n' +
  'node --input-type=commonjs - "$@" <<\'AGENT_INSIGHT_DEVICE_INSTALL\'\n' + code + '\nAGENT_INSIGHT_DEVICE_INSTALL\n';
writeFileSync(join(output, installer), shell, { mode: 0o755 });
execFileSync('tar', ['-czf', resolve(output, enterpriseAdmin), '-C', harborDirectory,
  'install-jiuwen-enterprise.py', 'install-jiuwen-enterprise-rail.cjs', 'enterprise-control.cjs', 'ws-client.cjs',
  ...Object.keys(harborAssets).filter(name => name.startsWith('enterprise_rail/'))]);

const manifestPath = join(output, 'manifest.json');
let manifest;
try { manifest = JSON.parse(readFileSync(manifestPath, 'utf8')); } catch (error) {
  if (error.code !== 'ENOENT') throw error;
  manifest = { version: 1, installers: [], assets: [] };
}
if (manifest.version !== 1 || !Array.isArray(manifest.installers) || !Array.isArray(manifest.assets)) {
  throw new Error('The client distribution manifest must use version 1.');
}
for (const platform of ['linux', 'macos']) {
  const entry = { platform, variant: 'ras-client', frameworks: [], path: installer };
  const index = manifest.installers.findIndex(item => item?.platform === platform && item.variant === 'ras-client' &&
    Array.isArray(item.frameworks) && !item.frameworks.length);
  if (index < 0) manifest.installers.push(entry);
  else manifest.installers[index] = entry;
}
for (const entry of [{ key: 'device-client', path: worker }, { key: 'jiuwen-enterprise-admin', path: enterpriseAdmin }]) {
  const index = manifest.assets.findIndex(item => item?.key === entry.key && item.file === undefined);
  if (index < 0) manifest.assets.push(entry);
  else manifest.assets[index] = entry;
}
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
