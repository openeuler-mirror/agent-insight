import type { CallContext } from '../../common/context/call-context';
import { ApplicationError } from '../../common/errors/runtime';
import { installerFrameworks } from '../client-install-input';
import type { ClientInstallDownloadService, InstallerPlatform, InstallerSelection, PersonalInstallService } from '../client-install-download-service';
import { deviceManagementError } from '../device-management-input';
import { opencodeInstallScript } from './opencode-install-script';
import { difyInstallScript } from './dify-install-script';

type InstallStep = { framework: string; kind: 'script' | 'claude' | 'llamaindex' | 'unavailable'; artifact?: string };

const optionalArtifactCodes = new Set(['INSTALL_ARTIFACT_NOT_AVAILABLE', 'INSTALL_DISTRIBUTION_UNAVAILABLE', 'INSTALL_ASSET_MOCK_UNAVAILABLE']);
function autoGenWheel(manifest: Buffer | undefined) {
  if (!manifest) return;
  let parsed: unknown;
  try { parsed = JSON.parse(manifest.toString('utf8')); } catch { return; }
  if (parsed && typeof parsed === 'object' && 'filename' in parsed && typeof parsed.filename === 'string'
      && /^agent_insight_autogen-[a-zA-Z0-9_.-]+\.whl$/.test(parsed.filename)) return { filename: parsed.filename };
}

async function optionalArtifact<T>(load: () => Promise<T>): Promise<T | undefined> {
  try {
    return await load();
  } catch (error) {
    if (!(error instanceof ApplicationError) || !optionalArtifactCodes.has(error.definition.code)) throw error;
  }
}

function compatible(framework: string, platform: InstallerPlatform) {
  return platform !== 'windows' || !['dify', 'mcts-xgovernor'].includes(framework);
}

const dedicated = new Set(['codex', 'deepseek-harness', 'mcts-xgovernor', 'pi-agent']);
const gatewayFrameworks = new Set(['opencode', 'qoder']);

export function createPersonalInstallers(distribution: ClientInstallDownloadService, origin: string): PersonalInstallService {
  const asset = (context: CallContext, key: string) => optionalArtifact(() => distribution.getAsset(context, { key }));
  async function supported(context: CallContext, platform: InstallerPlatform) {
    const [collector, v1, upgrade, uploader, llamaindex, published] = await Promise.all([
      asset(context, 'opencode'), asset(context, 'opencode-v1'), asset(context, 'opencode-upgrade'), asset(context, 'opencode-uploader'), asset(context, 'llamaindex-collector'),
      optionalArtifact(async () => await distribution.listFrameworks?.(platform) ?? []),
    ]);
    const builtIns = new Set(['claude', ...(platform === 'windows' ? [] : ['dify']),
      ...(collector && upgrade && uploader ? ['opencode'] : []), ...(llamaindex ? ['llamaindex'] : [])]);
    const frameworks = installerFrameworks.filter(framework => compatible(framework, platform) &&
      (builtIns.has(framework) || published?.includes(framework)));
    return { frameworks, collector, v1, upgrade, uploader, llamaindex };
  }

  return {
    async available(context) {
      const [linux, macos, windows, autoGenManifest] = await Promise.all([
        supported(context, 'linux'), supported(context, 'macos'), supported(context, 'windows'), asset(context, 'autogen-install-manifest'),
      ]);
      return { frameworks: { linux: linux.frameworks, macos: macos.frameworks, windows: windows.frameworks }, autoGen: autoGenWheel(autoGenManifest?.bytes) };
    },
    async installer(context, selection, key) {
      const { platform, variant } = selection;
      if (variant === 'ras-client') throw deviceManagementError('INSTALL_CREDENTIAL_SCOPE', 'forbidden', 'Use a device enrollment token for this installer.');
      const { frameworks, collector, v1, upgrade, uploader, llamaindex } = await supported(context, platform);
      const requested = variant === 'standard' || variant === 'auto' ? selection.frameworks : [variant];
      const auto = variant === 'auto' && requested.length === 0;
      if (!frameworks.length) throw deviceManagementError('INSTALL_ARTIFACT_NOT_AVAILABLE', 'not-found', 'No collector installation assets are available.');
      async function prepare(framework: string): Promise<InstallStep | undefined> {
        if (!frameworks.some(available => available === framework)) return;
        if (framework === 'opencode' && collector && upgrade && uploader) {
          return { framework, kind: 'script', artifact: opencodeInstallScript(platform, origin, key, collector.bytes, uploader.bytes, upgrade.bytes, v1?.bytes, selection.opencodeMajor).bytes.toString('base64') };
        }
        if (framework === 'claude') return { framework, kind: 'claude' };
        if (framework === 'dify') {
          const endpoint = origin + '/v1/projects/' + encodeURIComponent(context.projectId) + '/observation/otlp/v1/traces';
          return { framework, kind: 'script', artifact: Buffer.from(difyInstallScript(endpoint)).toString('base64') };
        }
        if (framework === 'llamaindex' && llamaindex) return { framework, kind: 'llamaindex', artifact: llamaindex.bytes.toString('base64') };
        const published = await optionalArtifact(() => distribution.getInstaller(context, { platform, variant: 'standard', frameworks: [framework] }));
        const script = published ?? (dedicated.has(framework)
          ? await distribution.getInstaller(context, { platform, variant: framework as InstallerSelection['variant'], frameworks: [] })
          : undefined);
        if (script) return { framework, kind: 'script', artifact: script.bytes.toString('base64') };
      }
      const steps = await Promise.all(requested.map(async (framework): Promise<InstallStep> =>
        await optionalArtifact(() => prepare(framework)) ?? { framework, kind: 'unavailable' }));
      if (!auto && steps.every(step => step.kind === 'unavailable')) {
        throw deviceManagementError('INSTALL_ARTIFACT_NOT_AVAILABLE', 'not-found', 'No installer was published for: ' + requested.join(', '));
      }
      const prepareGateway = steps.some(step => step.kind !== 'unavailable' && gatewayFrameworks.has(step.framework));
      const gateway = prepareGateway ? await asset(context, 'llm-gateway-bundle').catch(() => undefined) : undefined;
      const settings = { origin, projectId: context.projectId, key, platform, steps, opencodeMajor: selection.opencodeMajor,
        modelProxy: selection.modelProxy, available: auto ? frameworks : [],
        gateway: prepareGateway ? gateway?.bytes.toString('base64') ?? null : undefined };
      const source = 'const install = ' + JSON.stringify(settings) + ';\n' + runner;
      const windows = platform === 'windows';
      const artifact = windows
        ? "$ErrorActionPreference = 'Stop'\n@'\n" + source + "\n'@ | node -\nexit $LASTEXITCODE\n"
        : "#!/usr/bin/env bash\nset -eu\nnode - <<'AGENT_INSIGHT_INSTALL'\n" + source + "\nAGENT_INSIGHT_INSTALL\n";
      return { filename: 'agent-insight-' + variant + '-setup.' + (windows ? 'ps1' : 'sh'), mediaType: 'application/octet-stream', bytes: Buffer.from(artifact) };
    },
  };
}

const runner = String.raw`
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { createInterface } = require('node:readline/promises');
const { Writable } = require('node:stream');
const windows = process.platform === 'win32';
const home = os.homedir();
const insight = path.resolve(process.env.AGENT_INSIGHT_HOME || path.join(home, '.agent-insight'));
const otlp = install.origin + '/v1/projects/' + encodeURIComponent(install.projectId) + '/observation/otlp';
const bearer = 'Authorization=Bearer%20' + install.key;
const environment = {
  ...process.env,
  AGENT_INSIGHT_PLATFORM_URL: install.origin,
  AGENT_INSIGHT_API_KEY: install.key,
  AGENT_INSIGHT_CAPTURE_TOKEN: install.key,
  AGENT_INSIGHT_OTLP_TRACES_URL: otlp + '/v1/traces',
};
if (install.projectId === 'default') delete environment.PROJECT_ID;
else environment.PROJECT_ID = install.projectId;

function save(file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = file + '.install-' + process.pid;
  fs.writeFileSync(temporary, contents, { mode: 0o600, flag: 'wx' });
  fs.renameSync(temporary, file);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { env: environment, stdio: 'inherit', ...options });
  if (result.error?.code === 'ENOENT') throw new Error('Required command not found: ' + command);
  if (result.status !== 0) throw new Error(command + ' exited unsuccessfully');
}

function temporary(action) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-insight-setup-'));
  try { action(directory); } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}

function runScript(bytes) {
  temporary(directory => {
    const script = path.join(directory, windows ? 'install.ps1' : 'install.sh');
    save(script, bytes);
    if (windows) run('powershell.exe', ['-NoProfile', '-Command',
      '& ([ScriptBlock]::Create([IO.File]::ReadAllText($env:AGENT_INSIGHT_INSTALL_STEP)))'],
      { env: { ...environment, AGENT_INSIGHT_INSTALL_STEP: script } });
    else run('bash', [script]);
  });
}

function configureClaude() {
  const config = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'settings.json');
  const settings = fs.existsSync(config) ? JSON.parse(fs.readFileSync(config, 'utf8')) : {};
  if (!settings || typeof settings !== 'object' || Array.isArray(settings) ||
      (settings.env !== undefined && (!settings.env || typeof settings.env !== 'object' || Array.isArray(settings.env)))) {
    throw new Error('Claude settings.json must contain a settings object');
  }
  settings.env = Object.assign({}, settings.env, {
    CLAUDE_CODE_ENABLE_TELEMETRY: '1',
    OTEL_LOGS_EXPORTER: 'otlp',
    OTEL_EXPORTER_OTLP_LOGS_PROTOCOL: 'http/protobuf',
    OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: otlp + '/v1/logs',
    OTEL_EXPORTER_OTLP_LOGS_HEADERS: bearer,
  });
  save(config, JSON.stringify(settings, null, 2) + '\n');
  const wrapper = path.join(insight, windows ? 'claude_otel_env.ps1' : 'claude_otel_env.sh');
  let previousWrapper;
  try { previousWrapper = fs.readFileSync(wrapper, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const legacyMarker = windows ? 'Invoke-SkillInsightClaude' : '_skill_insight_claude_load_env';
  if (previousWrapper?.includes(legacyMarker) && previousWrapper.includes('/api/ingest/otel/v1/logs')) {
    const backup = wrapper + '.legacy-' + require('node:crypto').randomUUID();
    save(backup, previousWrapper);
    save(wrapper, '# Agent Insight Claude Code telemetry is configured in settings.json.\n');
    process.stdout.write('Archived the legacy Claude Code telemetry wrapper. Open a new terminal to use the updated settings.\n');
  }
  process.stdout.write('Claude Code OTLP configured. Restart Claude Code to start reporting.\n');
}

function configureLlamaIndex(artifact) {
  const python = process.env.AGENT_INSIGHT_LLAMA_PYTHON || (windows ? 'python' : 'python3');
  const site = spawnSync(python, ['-c',
    'import site,sys; print(site.getsitepackages()[0] if sys.prefix != sys.base_prefix else (site.getusersitepackages() if site.ENABLE_USER_SITE else ""))'],
    { encoding: 'utf8' });
  const modules = site.stdout?.trim();
  if (site.status !== 0 || !modules || !path.isAbsolute(modules)) {
    throw new Error('Activate the application Python environment, or set AGENT_INSIGHT_LLAMA_PYTHON to its Python executable.');
  }
  const destination = path.join(insight, 'collectors', 'llamaindex', 'current');
  temporary(directory => {
    const archive = path.join(directory, 'llamaindex.zip');
    save(archive, Buffer.from(artifact, 'base64'));
    run(python, ['-m', 'zipfile', '-e', archive, destination]);
  });
  const pythonPath = [destination, environment.PYTHONPATH].filter(Boolean).join(path.delimiter);
  run(python, ['-m', 'agent_insight_llamaindex.cli', 'configure', '--endpoint', otlp + '/v1/traces'],
    { env: { ...environment, PYTHONPATH: pythonPath } });
  save(path.join(modules, 'agent_insight_llamaindex.pth'), destination + '\n');
  process.stdout.write('LlamaIndex configured. Use the application registration on the installation page.\n');
}

function prepareGateway(agents, announce) {
  if (install.gateway === undefined || !agents.length) return false;
  const components = ['inference_proxy.mjs', 'inference_config.mjs', 'inference_gateway.mjs',
    'inference_runtime.mjs', 'model-proxy.sh', 'model-proxy.ps1'];
  let staging;
  try {
    const bundle = JSON.parse(Buffer.from(install.gateway || '', 'base64').toString('utf8'));
    if (bundle.version !== 1 || !Array.isArray(bundle.components) || bundle.components.length !== components.length) {
      throw new Error('Invalid LLM gateway release');
    }
    const files = bundle.components.map(({ name, sha256, bytes, data }, index) => {
      if (name !== components[index] || !Number.isInteger(bytes) || bytes < 1 || bytes > 2 * 1024 * 1024 ||
          typeof data !== 'string' || data.length !== Math.ceil(bytes / 3) * 4) {
        throw new Error('Invalid LLM gateway component');
      }
      const content = Buffer.from(data, 'base64');
      if (content.length !== bytes || checksum(content) !== sha256) throw new Error('Invalid LLM gateway checksum');
      return [name, content];
    });
    const metadata = bundle.components.map(({ name, sha256, bytes }) => ({ name, sha256, bytes }));
    if (bundle.release !== 'release-' + checksum(JSON.stringify(metadata)).slice(0, 24)) {
      throw new Error('Invalid LLM gateway release');
    }
    const versions = path.join(insight, 'inference-versions');
    fs.mkdirSync(versions, { recursive: true, mode: 0o700 });
    if (fs.lstatSync(versions).isSymbolicLink()) throw new Error('Invalid LLM gateway versions directory');
    staging = path.join(versions, '.staging-' + randomUUID().replaceAll('-', ''));
    fs.mkdirSync(staging, { mode: 0o700 });
    for (const [name, content] of files) save(path.join(staging, name), content);
    const manifest = path.join(staging, 'release.json');
    save(manifest, JSON.stringify({ version: bundle.version, release: bundle.release, components: metadata }));
    run(process.execPath, [path.join(staging, 'inference_runtime.mjs'), 'install-prepared', insight, manifest, agents.join(',')],
      { stdio: 'ignore', timeout: 45000, windowsHide: true });
    if (announce) process.stdout.write('LLM gateway ready. Enable explicitly: ' + gatewayCommand(agents) + '\n');
    return true;
  } catch {
    process.stderr.write('LLM gateway components unavailable. Collector installation continues. Reinstall to prepare the gateway.\n');
    return false;
  } finally {
    try {
      if (staging) fs.rmSync(staging, { recursive: true, force: true });
    } catch {
      process.stderr.write('LLM gateway staging directory could not be cleaned up.\n');
    }
  }
}

function gatewayCommand(agents) {
  const quote = value => "'" + value.replaceAll("'", windows ? "''" : "'\\''") + "'";
  const launcher = quote(path.join(insight, windows ? 'model-proxy.ps1' : 'model-proxy.sh'));
  const prefix = process.env.AGENT_INSIGHT_HOME && !path.isAbsolute(process.env.AGENT_INSIGHT_HOME)
    ? (windows ? '$env:AGENT_INSIGHT_HOME=' : 'AGENT_INSIGHT_HOME=') + quote(insight) + (windows ? '; ' : ' ') : '';
  return prefix + (windows ? '& ' : 'sh ') + launcher + " '" + agents.join(',') + "'";
}

function enableGateway() {
  process.stdout.write('Enabling the model gateway for the global OpenCode configuration.\n');
  try {
    const result = spawnSync(process.execPath, [path.join(insight, 'inference_runtime.mjs'), 'run', insight, 'configure-global'],
      { env: environment, encoding: 'utf8', timeout: 90000, windowsHide: true });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error((result.stderr || '').trim().split('\n').filter(Boolean).pop() || 'model proxy exited unsuccessfully');
    }
    const output = (result.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || '{}';
    const { coverage = [], backups = [], unsupported = [] } = JSON.parse(output);
    for (const { file, latest } of backups) {
      process.stdout.write('Model configuration backup: ' + file + ' -> ' + latest + '\n');
    }
    if (unsupported.some(item => item.reason === 'dynamic_environment_endpoint')) {
      process.stderr.write('Skipped environment-dependent model addresses to preserve runtime switching.\n');
    }
    if (unsupported.some(item => item.reason === 'unknown_endpoint_source')) {
      process.stderr.write('Skipped model addresses whose effective configuration could not be determined.\n');
    }
    const managed = coverage.reduce((total, item) => total + Number(item.managedEndpoints || 0), 0);
    if (managed < 1) {
      process.stderr.write('Model gateway started, but no global OpenCode model endpoints are forwarded. ' +
        'To enable project forwarding, run this in the project directory: ' + gatewayCommand(['opencode']) + '\n');
      return;
    }
    process.stdout.write('Model gateway enabled: ' + managed + ' model endpoint(s) forward through the local gateway.\n');
  } catch (error) {
    process.stderr.write('Model gateway could not be enabled: ' + error.message + ' Collectors remain installed. ' +
      'Quit OpenCode, then run the model-proxy launcher from the OpenCode configuration directory.\n');
  }
}

function checksum(contents) {
  return createHash('sha256').update(contents).digest('hex');
}

async function choose() {
  const device = windows ? 'CONIN$' : '/dev/tty';
  const fallback = install.available.includes('opencode') ? 'opencode' : install.available[0];
  const passed = process.env.AGENT_INSIGHT_INSTALL_FRAMEWORKS;
  if (passed) return passed.split(',').map(item => item.trim()).filter(Boolean);
  let fd;
  try { fd = fs.openSync(device, 'r'); } catch { return [fallback]; }
  const input = fs.createReadStream(device, { fd });
  const output = new Writable({ write(chunk, encoding, callback) { process.stderr.write(chunk, encoding, callback); } });
  const prompt = createInterface({ input, output });
  try {
    const answer = await prompt.question('Select frameworks (' + install.available.join(', ') + ') [' + fallback + ']: ');
    return answer.trim() ? answer.split(',').map(item => item.trim()).filter(Boolean) : [fallback];
  } finally { prompt.close(); input.destroy(); }
}

async function main() {
  if (install.available.length) {
    const selection = [...new Set(await choose())];
    const supported = selection.filter(item => install.available.includes(item));
    if (!supported.length) throw new Error('Select framework names from the available list.');
    for (const item of selection) {
      if (install.available.includes(item)) continue;
      process.stderr.write('Skipped unavailable framework: ' + item + '\n');
      process.exitCode = 1;
    }
    const download = new URL('/v1/platform/installers/standard', install.origin);
    download.search = new URLSearchParams({ platform: install.platform, frameworks: supported.join(',') });
    if (install.opencodeMajor && supported.includes('opencode')) download.searchParams.set('opencode-major', install.opencodeMajor);
    if (install.modelProxy && supported.includes('opencode')) download.searchParams.set('model-proxy', install.modelProxy);
    const result = await fetch(download, { headers: { Authorization: 'Bearer ' + install.key }, redirect: 'error' });
    if (!result.ok) throw new Error('Selected installers could not be downloaded (HTTP ' + result.status + ').');
    runScript(Buffer.from(await result.arrayBuffer()));
    return;
  }
  const failed = [];
  const gatewayAgents = [];
  for (const step of install.steps) {
    process.stdout.write('Setting up ' + step.framework + '…\n');
    try {
      if (step.kind === 'unavailable') throw new Error('No installer available for ' + install.platform);
      if (step.kind === 'claude') configureClaude();
      else if (step.kind === 'llamaindex') configureLlamaIndex(step.artifact);
      else runScript(Buffer.from(step.artifact, 'base64'));
      if (['opencode', 'qoder'].includes(step.framework)) gatewayAgents.push(step.framework);
    } catch (error) {
      failed.push(step.framework);
      process.stderr.write('Failed to configure ' + step.framework + ': ' + error.message + '\n');
    }
  }
  const enableProxy = install.modelProxy === 'enable';
  const prepared = prepareGateway(gatewayAgents, !enableProxy);
  if (enableProxy) {
    if (!gatewayAgents.includes('opencode')) process.stderr.write('Model gateway not enabled: OpenCode was not installed.\n');
    else if (prepared) enableGateway();
    else process.stderr.write('Model gateway not enabled: its components are unavailable. Reinstall to prepare the gateway.\n');
  }
  if (failed.length) throw new Error('Failed collectors: ' + failed.join(', '));
}
main().catch(error => { process.stderr.write('Agent Insight setup: ' + error.message + '\n'); process.exitCode = 1; });
`;
