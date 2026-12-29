import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, open, realpath, rm, stat } from 'node:fs/promises';
import { homedir, hostname, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { installerFrameworks } from '../../../packages/core/foundation/device-management/client-install-input';
import { installHarbor } from '../src/install/harbor';
import { lockEvaluationSpool } from '../src/communication/evaluation-spool-lock';
import {
  deviceInstallOrigin, isInstalledIdentity, isInstalledService, readPrivateJson, safeText, tokenPattern, writeAtomicFile,
  type InstalledIdentity, type InstalledService,
} from '../src/install/device-client-files';
import { findOpenCode, previousService } from '../src/install/opencode-version';
import { DeviceServiceManagerError, startManagedDeviceService } from '../src/install/managed-device-service';

declare const __AGENT_INSIGHT_DEVICE_VERSION__: string;
const installOrigin = "__AGENT_INSIGHT_INSTALL_ORIGIN__";
const registrationPath = '/v1/projects/default/platform/reliability/clients/register';
const installTokensPath = '/v1/platform/reliability/install-tokens';
const releasePath = '/v1/platform/install-assets/device-client';
const installTokenPattern = /^device-install(?:-mock)?\.(?:collectors\.)?[A-Za-z0-9_-]{43}$/;
const installKeyPattern = /^aii1_[A-Za-z0-9_-]{1,512}\.[A-Za-z0-9_-]{43}$/;
const supportedFrameworks = new Set<string>(installerFrameworks);
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const usage = 'Usage: bash -s -- (--install-key <install-key> | --token <enrollment-token> | --key <capture-key>) [--agents opencode,... | --select] [--dify-endpoint URL] [--mcts-repo DIR] [--work-dir DIR] [--opencode-model MODEL] [--opencode-major 1|2] [--model-proxy enable]';

class InstallError extends Error {}

function input(args: string[]) {
  let values;
  try {
    ({ values } = parseArgs({ args, strict: true, options: {
      'install-key': { type: 'string' }, token: { type: 'string' }, key: { type: 'string' }, agents: { type: 'string' }, select: { type: 'boolean' },
      'dify-endpoint': { type: 'string' }, 'mcts-repo': { type: 'string' }, 'work-dir': { type: 'string' },
      'opencode-model': { type: 'string' }, 'opencode-major': { type: 'string' }, 'model-proxy': { type: 'string' }, help: { type: 'boolean', short: 'h' },
    } }));
  } catch { throw new InstallError(usage); }
  if (values.help) return;
  const installKey = values['install-key'];
  if ((!installKey && !values.token && !values.key) || (installKey !== undefined && (!installKeyPattern.test(installKey) || values.token !== undefined)) ||
      (values['opencode-major'] !== undefined && !['1', '2'].includes(values['opencode-major'])) ||
      (values['model-proxy'] !== undefined && values['model-proxy'] !== 'enable') ||
      (values.token !== undefined && !installTokenPattern.test(values.token)) ||
      (values.key !== undefined && !tokenPattern.test(values.key)) || (values.select && values.agents !== undefined)) {
    throw new InstallError(usage);
  }
  const frameworks = [...new Set((values.agents ?? 'opencode').split(',').map(name => name.trim()))];
  if (!frameworks.length || frameworks.some(name => !supportedFrameworks.has(name))) {
    throw new InstallError('Provide comma-separated supported framework names with --agents.');
  }
  for (const name of ['dify-endpoint', 'mcts-repo', 'work-dir', 'opencode-model'] as const) {
    if (values[name] !== undefined && !safeText(values[name])) throw new InstallError('Invalid value for --' + name + '.');
  }
  return { ...values, installKey, frameworks };
}

async function download(url: URL, options: RequestInit, failure: string) {
  let response;
  try {
    response = await fetch(url, { ...options, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(30_000) });
  } catch {
    throw new InstallError(failure + ' Could not reach the platform at ' + url.origin + '.');
  }
  if (!response.ok) {
    const suppliedCode = response.headers.get('x-error-code');
    const code = suppliedCode && /^[A-Z][A-Z0-9_]{1,127}$/.test(suppliedCode) ? ' ' + suppliedCode : '';
    await response.body?.cancel().catch(() => undefined);
    throw new InstallError(failure + ' (HTTP ' + response.status + code + ').');
  }
  return response;
}

async function bytes(response: Response, maximum: number) {
  const stream = response.body?.getReader();
  if (!stream) throw new InstallError('The platform returned an empty installation response.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const result = await stream.read();
      if (result.done) break;
      size += result.value.length;
      if (size > maximum) throw new InstallError('The platform returned an oversized installation response.');
      chunks.push(result.value);
    }
  } finally {
    await stream.cancel().catch(() => undefined);
  }
  if (!size) throw new InstallError('The platform returned an empty installation response.');
  return Buffer.concat(chunks, size);
}

const bearer = (token: string) => ({ Authorization: 'Bearer ' + token });

async function requestInstallToken(origin: string, platform: 'linux' | 'macos', installKey: string) {
  const response = await download(new URL(installTokensPath, origin), {
    method: 'POST',
    headers: { ...bearer(installKey), 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform, installCollectors: true }),
  }, 'Could not authorize device registration. Check the platform account and installation key');
  const result = JSON.parse((await bytes(response, 128 * 1024)).toString('utf8')) as { installToken?: string } | null;
  if (typeof result?.installToken !== 'string' || !installTokenPattern.test(result.installToken)) {
    throw new InstallError('The platform returned an invalid device registration token.');
  }
  return result.installToken;
}

function deviceDirectory(scope: string) {
  return resolve(process.env.AGENT_INSIGHT_HOME || join(homedir(), '.agent-insight'), 'device-client', scope);
}

async function installCollectors(origin: string, platform: 'linux' | 'macos', key: string, options: NonNullable<ReturnType<typeof input>>) {
  const url = new URL('/v1/platform/installers/' + (options.select ? 'auto' : 'standard'), origin);
  url.search = new URLSearchParams({ platform, ...(!options.select && { frameworks: options.frameworks.join(',') }) }).toString();
  const includesOpenCode = options.select || options.frameworks.includes('opencode');
  const major = options['opencode-major'];
  if (includesOpenCode && major) url.searchParams.set('opencode-major', major);
  if (includesOpenCode && options['model-proxy']) url.searchParams.set('model-proxy', options['model-proxy']);
  const response = await download(url, { headers: bearer(key) }, 'Could not download the collectors. Check the capture key and selected frameworks');
  const payload = await bytes(response, 128 * 1024 ** 2);
  const temporary = await mkdtemp(join(tmpdir(), 'agent-insight-device-collectors-'));
  try {
    const script = join(temporary, 'collectors.sh');
    await writeAtomicFile(script, payload);
    const env = { ...process.env,
      ...(options['dify-endpoint'] && { AGENT_INSIGHT_DIFY_ENDPOINT: options['dify-endpoint'] }),
      ...(options['mcts-repo'] && { AGENT_INSIGHT_MCTS_REPO_DIR: options['mcts-repo'] }),
    };
    const result = spawnSync('bash', [script], { env, stdio: 'inherit' });
    if (result.error || result.status !== 0) throw new InstallError('Collector installation failed. Check the collector output and retry the same command.');
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

async function readIdentity(path: string, origin: string): Promise<InstalledIdentity | undefined> {
  let value;
  try { value = await readPrivateJson(path); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw new InstallError('Could not read the saved device identity. Check the permissions and format of ' + path + '.');
  }
  if (!isInstalledIdentity(value) || value.origin !== origin) throw new InstallError('The saved device identity is invalid for this platform.');
  return value;
}

async function enroll(origin: string, token: string, prior?: InstalledIdentity): Promise<InstalledIdentity> {
  const fingerprint = sha256(token);
  if (prior?.enrollmentFingerprint === fingerprint) return prior;
  const host = hostname().replace(/[\x00-\x1f\x7f]/g, '').slice(0, 128) || 'device';
  const response = await download(new URL(registrationPath, origin), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(prior && bearer(prior.deviceCredential)) },
    body: JSON.stringify({
      installToken: token, client: { name: host, hostname: host, agentVersion: __AGENT_INSIGHT_DEVICE_VERSION__ },
      installCollectors: true, ...(prior && { existingClientId: prior.clientId }),
    }),
  }, prior ? 'Could not re-enroll the existing device. Use an active installation token from the account that registered it'
    : 'Device registration failed. Copy a new install command from the platform');
  let identity: unknown;
  try {
    const value = JSON.parse((await bytes(response, 128 * 1024)).toString('utf8'));
    identity = { version: 1, origin, clientId: value.clientId, deviceCredential: value.deviceCredential,
      captureKey: value.captureKey, enrollmentFingerprint: fingerprint };
  } catch {
    throw new InstallError('The platform returned invalid device registration data.');
  }
  if (!isInstalledIdentity(identity) || (prior && (identity.clientId !== prior.clientId || identity.deviceCredential !== prior.deviceCredential))) {
    throw new InstallError('The platform returned invalid credentials for the registered device.');
  }
  return identity;
}

async function waitForDevice(settings: InstalledService, clientId: string) {
  const maximumWait = 120_000;
  const readyTimeout = Number(process.env.AGENT_INSIGHT_DEVICE_READY_TIMEOUT_MS);
  const timeout = Number.isInteger(readyTimeout) && readyTimeout >= 250 && readyTimeout <= maximumWait ? readyTimeout : maximumWait;
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const marker = await readPrivateJson(settings.readyFile).catch(() => undefined) as {
      clientId?: string; startId?: string; rasOutboxAvailable?: boolean;
    } | undefined;
    if (marker?.clientId === clientId && marker.startId === settings.startId) return marker;
    await delay(100);
  }
  throw new InstallError('The device did not confirm its WebSocket connection. Check the service logs and platform access, then retry the installation.');
}

async function ensureStateDirectory(directory: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  if (!info.isDirectory() || (info.mode & 0o077) || (process.getuid && info.uid !== process.getuid())) {
    throw new InstallError('Set private permissions on the Agent Insight device directory: ' + directory);
  }
}

async function main() {
  const options = input(process.argv.slice(2));
  if (!options) { process.stdout.write(usage + '\n'); return; }
  const origin = deviceInstallOrigin(installOrigin);
  if (!origin) throw new InstallError('Download the installer from the platform installation page and use its configured HTTP or HTTPS origin.');
  const platform = process.platform === 'linux' ? 'linux' : process.platform === 'darwin' ? 'macos' : undefined;
  if (!platform) throw new InstallError('This installer supports Linux and macOS.');
  let collectorsAttempted = false;
  const configureCollectors = async (key: string) => {
    collectorsAttempted = true;
    try {
      await installCollectors(origin, platform, key, options);
      process.stdout.write('Collectors configured.\n');
    } catch (error) {
      reportFailure(error);
    }
  };
  if (options.installKey || options.token) {
    await installEnrolledDevice(origin, platform, options, configureCollectors).catch(reportFailure);
  }
  const collectorAuthorization = options.key ?? options.installKey;
  if (!collectorsAttempted && collectorAuthorization) await configureCollectors(collectorAuthorization);
}

async function installEnrolledDevice(origin: string, platform: 'linux' | 'macos',
  options: NonNullable<ReturnType<typeof input>>, configureCollectors: (key: string) => Promise<void>) {
  const scope = sha256(origin).slice(0, 24);
  const directory = deviceDirectory(scope);
  await ensureStateDirectory(directory);
  const lockPath = join(directory, 'install.lock');
  await (await open(lockPath, 'a', 0o600)).close();
  const lock = await lockEvaluationSpool(lockPath).catch(() => {
    throw new InstallError('Could not lock the device installation. Check that flock or lockf is installed and that no other installation is running.');
  });
  try {
    const identityPath = join(directory, 'identity.json');
    const prior = await readIdentity(identityPath, origin);
    const token = options.installKey ? await requestInstallToken(origin, platform, options.installKey) : options.token!;
    const identity = await enroll(origin, token, prior);
    if (identity !== prior) await writeAtomicFile(identityPath, JSON.stringify(identity) + '\n');
    // Reinstalling a routed device must never turn it into the shared default collector.
    const priorService = await previousService(directory);
    if (process.env.AGENT_INSIGHT_JIUWEN_TRACE_ROUTING === undefined && priorService?.jiuwenTraceRouting) {
      process.env.AGENT_INSIGHT_JIUWEN_TRACE_ROUTING = '1';
    }
    try { await installService(origin, platform, scope, directory, identity, options); }
    finally { await configureCollectors(identity.captureKey); }
  } finally {
    await lock.release();
  }
}

async function installService(origin: string, platform: 'linux' | 'macos', scope: string, directory: string,
  identity: InstalledIdentity, options: NonNullable<ReturnType<typeof input>>) {
  const worker = join(directory, 'device-client.cjs');
  const configuration = join(directory, 'service.json');
  const prior = await previousService(directory);
  const workingPath = resolve(options['work-dir'] ?? process.env.DEVICE_OPENCODE_WORKING_DIRECTORY ?? prior?.workingDirectory ?? homedir());
  const workingDirectory = await realpath(workingPath).catch(() => workingPath);
  const workStat = await stat(workingDirectory).catch(() => undefined);
  if (!workStat?.isDirectory()) throw new InstallError('The OpenCode working directory does not exist: ' + workingPath);
  const path = process.env.PATH ?? '/usr/bin:/bin';
  const autoDetect = !options['opencode-major'] && (options.select || options.frameworks.includes('opencode'));
  const opencodeBinary = findOpenCode(prior?.opencodeBinary, autoDetect)?.binary;
  const opencodeConfig = process.env.DEVICE_OPENCODE_CONFIG || prior?.opencodeConfig;
  const benchmarkRuntime = process.env.AGENT_INSIGHT_BENCHMARK_RUNTIME || prior?.benchmarkRuntime;
  const xiaooConfig = process.env.XIAOO_CONFIG || prior?.xiaooConfig;
  const jiuwenEnterpriseConfig = process.env.AGENT_INSIGHT_JIUWEN_ENTERPRISE_CONFIG || prior?.jiuwenEnterpriseConfig;
  const startId = randomUUID();
  const insightHome = resolve(process.env.AGENT_INSIGHT_HOME || join(homedir(), '.agent-insight'));
  const settings: InstalledService = {
    version: 1, agentVersion: __AGENT_INSIGHT_DEVICE_VERSION__, workingDirectory, path, startId,
    stateDirectory: directory, readyFile: join(directory, 'ready-' + startId + '.json'), opencodeBinary,
    opencodeConfig: opencodeConfig ? resolve(opencodeConfig) : undefined,
    opencodeModel: options['opencode-model'] ?? process.env.DEVICE_OPENCODE_MODEL ?? prior?.opencodeModel,
    benchmarkRuntime: benchmarkRuntime ? resolve(benchmarkRuntime) : undefined,
    insightHome,
    xdgConfigHome: resolve(process.env.XDG_CONFIG_HOME || join(homedir(), '.config')),
    xiaooConfig: xiaooConfig ? resolve(xiaooConfig) : undefined,
    jiuwenEnterpriseConfig: jiuwenEnterpriseConfig ? resolve(jiuwenEnterpriseConfig) : undefined,
    jiuwenWsUrl: process.env.AGENT_INSIGHT_JIUWEN_WS_URL || prior?.jiuwenWsUrl,
    jiuwenTraceRouting: process.env.AGENT_INSIGHT_JIUWEN_TRACE_ROUTING === '1',
  };
  if (!isInstalledService(settings)) throw new InstallError('Invalid local device service configuration.');
  const response = await download(new URL(releasePath, origin), { headers: bearer(identity.captureKey) },
    'Could not download the device runtime. Check that the platform provides device installation artifacts and the capture key remains valid');
  await writeAtomicFile(worker, await bytes(response, 8 * 1024 ** 2));
  const runtimeDirectory = join(directory, 'benchmark-runtime');
  const legacyDirectory = join(insightHome, 'client', 'benchmark-runtime');
  // Prefer the user's tool over an automatically saved per-platform installation.
  const cached = !process.env.AGENT_INSIGHT_BENCHMARK_RUNTIME && [runtimeDirectory, legacyDirectory].some(
    root => settings.benchmarkRuntime === root || settings.benchmarkRuntime?.startsWith(root + '/'));
  try {
    const runtime = await installHarbor({
      directory: runtimeDirectory, legacyDirectory, configured: cached ? undefined : settings.benchmarkRuntime,
      origin, key: identity.captureKey, platform, arch: process.arch,
    }, AbortSignal.timeout(15 * 60_000));
    settings.benchmarkRuntime = dirname(dirname(runtime.binary));
    process.stdout.write('Harbor ready.\n');
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    const hint = code === 'DEVICE_HARBOR_EXISTING_INCOMPATIBLE' || code === 'DEVICE_HARBOR_VERSION_UNSUPPORTED'
      ? 'Harbor was found but the CLI, Python API or harbor-atif2otel check failed. ' +
        'Check both packages in the same environment or set AGENT_INSIGHT_BENCHMARK_RUNTIME to a compatible environment.'
      : code === 'DEVICE_HARBOR_BOOTSTRAP_UNAVAILABLE'
        ? 'Install uv for online setup or provide an existing Harbor environment.'
        : 'Check package access and local permissions.';
    process.stderr.write('Agent Insight setup warning: Harbor setup failed. ' + hint +
      ' Then rerun the installation. Collectors and the resident service can still run.\n');
  }
  await writeAtomicFile(configuration, JSON.stringify(settings) + '\n');
  let status;
  try {
    await startManagedDeviceService(platform, scope, [process.execPath, worker, configuration], directory);
    status = await waitForDevice(settings, identity.clientId);
  } catch (error) {
    if (platform !== 'linux') throw error;
    const message = error instanceof InstallError || error instanceof DeviceServiceManagerError
      ? error.message : 'Check local permissions and retry.';
    process.stderr.write('Agent Insight setup warning: Resident device startup could not be confirmed. ' +
      'Trace collector setup is independent. ' + message + '\n');
    return;
  }
  if (!opencodeBinary && !options.select && options.frameworks.includes('opencode')) process.stdout.write('OpenCode was not found on this device.\n');
  process.stdout.write('Device connected to Agent Insight: ' + identity.clientId + '\n');
  if (status.rasOutboxAvailable === false) {
    reportFailure(new InstallError('RAS event outbox could not be initialized. Check its permissions and restart the device service.'));
  }
}

function reportFailure(error: unknown) {
  const message = error instanceof InstallError || error instanceof DeviceServiceManagerError
    ? error.message : 'Could not safely complete the installation. Check local permissions and retry.';
  process.stderr.write('Agent Insight setup: ' + message + '\n');
  process.exitCode = 1;
}

void main().catch(reportFailure);
