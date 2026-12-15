import type { InstallDownload } from '../client-install-download-service';

export function opencodeInstallScript(
  platform: 'linux' | 'macos' | 'windows', origin: string, apiKey: string, collector: Buffer, uploader: Buffer, v1Collector?: Buffer,
): InstallDownload {
  const installer = `const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const home = os.homedir();
const insight = process.env.AGENT_INSIGHT_HOME || path.join(home, '.agent-insight');
const config = process.env.OPENCODE_CONFIG_DIR || path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode');
const plugins = path.join(config, 'plugins');
const version = require('node:child_process').spawnSync('opencode', ['--version'], {
  encoding: 'utf8', timeout: 5000, windowsHide: true, shell: process.platform === 'win32',
});
const major = version.status === 0 && /^\\s*(?:opencode\\s+)?v?(\\d+)\\./i.exec(version.stdout)?.[1];
if (major && major !== '1' && major !== '2') throw new Error('Unsupported OpenCode version: ' + major);
if (!major) process.stderr.write('Could not detect OpenCode version. Installing the v2 collector by default.\\n');
const plugin = major === '1' ? ${JSON.stringify(v1Collector?.toString('base64') ?? null)} : ${JSON.stringify(collector.toString('base64'))};
if (!plugin) throw new Error('OpenCode v1 collector unavailable. Update the platform installation assets.');
function save(file, data, mode) {
  const temp = file + '.install-' + process.pid;
  fs.writeFileSync(temp, data, { mode, flag: 'wx' });
  fs.renameSync(temp, file);
}
fs.mkdirSync(insight, { recursive: true, mode: 0o700 });
fs.mkdirSync(plugins, { recursive: true });
save(path.join(insight, 'opencode-uploader.cjs'), Buffer.from(${JSON.stringify(uploader.toString('base64'))}, 'base64'), 0o644);
const envFile = path.join(insight, '.env');
let previous = '';
try { previous = fs.readFileSync(envFile, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
const settings = previous.split(/\\r?\\n/).filter(line =>
  !/^\\s*(?:export\\s+)?(?:AGENT_INSIGHT_PLATFORM_URL|AGENT_INSIGHT_CAPTURE_TOKEN|AGENT_INSIGHT_API_KEY|AGENT_INSIGHT_OPENCODE_UPLOADER|PROJECT_ID)\\s*=/.test(line));
settings.push('AGENT_INSIGHT_PLATFORM_URL=' + ${JSON.stringify(origin)}, 'AGENT_INSIGHT_API_KEY=' + ${JSON.stringify(apiKey)});
save(envFile, settings.join('\\n').trimStart() + '\\n', 0o600);
save(path.join(plugins, 'opencode-collector.js'), Buffer.from(plugin, 'base64'), 0o644);
const pluginDirectories = process.env.OPENCODE_CONFIG_DIR ? [plugins] : [plugins, path.join(home, '.opencode', 'plugins')];
for (const directory of new Set(pluginDirectories)) {
  const legacy = path.join(directory, 'Witty-Skill-Insight.ts');
  let previousCollector;
  try { previousCollector = fs.readFileSync(legacy, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') continue; throw error; }
  if (!previousCollector.includes('agent-insight.trace') || !previousCollector.includes('opencode_uploader_client.js')) continue;
  const backup = fs.mkdtempSync(path.join(path.dirname(directory), '.agent-insight-legacy-'));
  const archived = path.join(backup, path.basename(legacy));
  fs.renameSync(legacy, archived);
  process.stdout.write('Archived the legacy Agent Insight collector to ' + archived + '.\\n');
}
process.stdout.write('Agent Insight collector installed. Restart OpenCode to start reporting.\\n');
if (major !== '1') process.stdout.write('If you use the OpenCode v2 background service, run "opencode service restart" after active tasks finish.\\n');
`;
  const windows = platform === 'windows';
  const script = windows
    ? `$ErrorActionPreference = 'Stop'\n@'\n${installer}'@ | node -\nexit $LASTEXITCODE\n`
    : `#!/usr/bin/env bash\nset -e\nnode - <<'AGENT_INSIGHT_INSTALL'\n${installer}AGENT_INSIGHT_INSTALL\n`;
  return { filename: 'agent-insight-standard-setup.' + (windows ? 'ps1' : 'sh'), mediaType: 'application/octet-stream', bytes: Buffer.from(script) };
}
