import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';

const pluginName = 'diagnostics-otel';
class SetupError extends Error {}

const invokeOpenClaw = (args, env) => spawnSync('openclaw', args, { env, encoding: 'utf8', timeout: 30000 });
function openclaw(args, environment = process.env) {
  const child = invokeOpenClaw(args, environment);
  if (child.error?.code === 'ENOENT') throw new SetupError('Install OpenClaw and run this command as the Gateway service user.');
  if (child.status !== 0) throw new SetupError('OpenClaw could not run ' + args.slice(0, 2).join(' ') + '. Check the active profile.');
  return child.stdout.trim();
}

function configPath() {
  const path = openclaw(['config', 'file']).split(/\r?\n/).at(-1);
  const configuredHome = process.env.OPENCLAW_HOME ?? homedir();
  const home = configuredHome.startsWith('~/') ? join(homedir(), configuredHome.slice(2)) : resolve(configuredHome);
  if (path?.startsWith('~/')) return join(home, path.slice(2));
  if (path?.startsWith('$OPENCLAW_HOME/')) return join(home, path.slice('$OPENCLAW_HOME/'.length));
  if (!path || !isAbsolute(path)) throw new SetupError('OpenClaw did not provide an absolute path for its active configuration.');
  return path;
}

function readConfig(path) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    if (error.code === 'ENOENT') throw new SetupError('Configure your OpenClaw profile before enabling its telemetry exporter.');
    throw error;
  }
  if (!stat.isFile() || (process.getuid && stat.uid !== process.getuid())) {
    throw new SetupError('Use a regular OpenClaw config file owned by the current Gateway user.');
  }
  return readFileSync(path, 'utf8');
}

function managedSource(path, ...markers) {
  try {
    if (!lstatSync(path).isFile()) return;
    const source = readFileSync(path, 'utf8');
    if (markers.every(marker => source.includes(marker))) return source;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function retireLegacyFile(path, source) {
  const suffix = randomUUID();
  const staging = path + '.' + suffix + '.tmp';
  writeFileSync(path + '.legacy-' + suffix, source, { flag: 'wx', mode: 0o600 });
  try {
    writeFileSync(staging, '# Agent Insight OpenClaw telemetry is configured in the active Gateway profile.\n',
      { flag: 'wx', mode: 0o700 });
    renameSync(staging, path);
  } finally {
    rmSync(staging, { force: true });
  }
}

function retireLegacyOpenClaw() {
  const insight = resolve(process.env.AGENT_INSIGHT_HOME || join(homedir(), '.agent-insight'));
  const wrapper = join(insight, 'openclaw_otel_env.sh');
  const watcher = join(insight, 'openclaw_watcher_client.ts');
  const previousWrapper = managedSource(wrapper, '_skill_insight_openclaw_load_env', '/api/ingest/otel/v1/logs');
  const previousWatcher = managedSource(watcher, 'class OpenClawLogWatcher', '/api/ingest/upload');
  if (previousWrapper) {
    retireLegacyFile(wrapper, previousWrapper);
    process.stdout.write('Archived the legacy OpenClaw telemetry wrapper. Open a new terminal to use the updated setup.\n');
  }
  if (!previousWatcher) return;
  const processes = spawnSync('ps', ['-axww', '-o', 'uid=', '-o', 'pid=', '-o', 'command='], { encoding: 'utf8', timeout: 5000 });
  if (processes.status !== 0) throw new SetupError('Could not inspect the old OpenClaw watcher. Stop it before restarting the Gateway.');
  for (const name of ['start_openclaw_watcher.sh', 'stop_openclaw_watcher.sh']) {
    const path = join(insight, name);
    const source = managedSource(path, 'openclaw_watcher_client.ts', name.startsWith('start') ? 'tsx' : 'pkill');
    if (source) retireLegacyFile(path, source);
  }
  for (const line of processes.stdout.split('\n')) {
    const owner = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    if (!owner || Number(owner[1]) !== process.getuid()) continue;
    const command = owner[3];
    if (!/^(?:\S*\/)?(?:node(?:js)?|npx|tsx)\s/.test(command) ||
        ![watcher, '"' + watcher + '"', "'" + watcher + "'"].some(argument => command.endsWith(' ' + argument))) continue;
    try { process.kill(Number(owner[2]), 'SIGTERM'); }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
  }
  retireLegacyFile(watcher, previousWatcher);
  process.stdout.write('Archived the old OpenClaw session watcher.\n');
}

function validate(stagedEnvironment) {
  const child = invokeOpenClaw(['config', 'validate', '--json'], stagedEnvironment);
  if (child.status === 0) return true;
  let issues;
  try {
    issues = JSON.parse(child.stdout?.trim() || child.stderr?.trim() || '').issues;
  } catch {}
  const legacyEndpointKeys = 'Unrecognized keys: "tracesEndpoint", "metricsEndpoint", "logsEndpoint"';
  if (issues?.length === 1 && issues[0]?.path === 'diagnostics.otel' && issues[0].message === legacyEndpointKeys) {
    return false;
  }
  throw new SetupError('OpenClaw rejected the proposed diagnostics config. Check the active profile.');
}

function verifyPlugin(stagedEnvironment, supportsSignalEndpoints) {
  const args = ['plugins', 'info', pluginName, '--json'];
  let child = invokeOpenClaw(supportsSignalEndpoints ? [...args, '--runtime'] : args, stagedEnvironment);
  if (supportsSignalEndpoints && /^error: unknown option '--runtime'/im.test(child.stderr ?? '')) {
    child = invokeOpenClaw(args, stagedEnvironment);
  }
  let plugin;
  try {
    const report = JSON.parse(child.stdout.trim());
    plugin = report.plugin ?? report;
  } catch {}
  if (child.status !== 0 || plugin?.id !== pluginName || plugin.status !== 'loaded' || !plugin.services?.includes(pluginName)) {
    throw new SetupError('OpenClaw could not load diagnostics-otel. Install its official compatible plugin before retrying.');
  }
}

function configure(path, original, endpoint, key) {
  let config;
  try {
    config = JSON.parse(original);
  } catch {
    throw new SetupError('The active OpenClaw profile uses JSON5. Configure diagnostics-otel manually using the OpenClaw configuration guide.');
  }
  const diagnostics = config?.diagnostics ?? {};
  const otel = diagnostics.otel ?? {};
  const plugins = config?.plugins ?? {};
  const entries = plugins.entries ?? {};
  if (!config || ![config, diagnostics, otel, plugins, entries].every(value =>
    typeof value === 'object' && !Array.isArray(value) && !Object.hasOwn(value, '$include'))) {
    throw new SetupError('Use the OpenClaw configuration guide for split or nonstandard configuration files.');
  }
  if (plugins.enabled === false || plugins.deny?.includes(pluginName)) {
    throw new SetupError('The OpenClaw profile disables diagnostics-otel through its plugin policy.');
  }
  const { tracesEndpoint, metricsEndpoint, logsEndpoint, ...otelOptions } = otel;
  const signalEndpoints = [['traces', tracesEndpoint], ['metrics', metricsEndpoint], ['logs', logsEndpoint]];
  const legacyBase = new URL('/api/ingest/otel', endpoint).href;
  const destinations = [
    [otel.endpoint, endpoint, legacyBase, ...signalEndpoints.map(([signal]) => legacyBase + '/v1/' + signal)],
    ...signalEndpoints.map(([signal, configured]) => [configured, endpoint + '/v1/' + signal, legacyBase + '/v1/' + signal]),
  ];
  const unsupported = destinations.some(([configured, ...allowed]) =>
    configured !== undefined && configured !== '' &&
    (typeof configured !== 'string' || !allowed.includes(configured.replace(/\/$/, ''))));
  const hasDestination = destinations.some(([configured]) => configured);
  if (unsupported || (!hasDestination && Object.keys(otel.headers ?? {}).length)) {
    throw new SetupError('An existing OTLP destination or headers are configured; update diagnostics-otel manually to preserve that setup.');
  }
  if (otel.serviceName && !['openclaw', 'openclaw-gateway'].includes(otel.serviceName)) {
    throw new SetupError('This profile uses a custom OTLP service name; preserve it through the manual configuration guide.');
  }
  const headers = Object.fromEntries(Object.entries(otel.headers ?? {}).filter(([name]) =>
    !['authorization', 'x-witty-api-key'].includes(name.toLowerCase())));
  const next = {
    ...config,
    diagnostics: {
      ...diagnostics,
      enabled: true,
      otel: {
        ...otelOptions,
        enabled: true,
        endpoint,
        protocol: 'http/protobuf',
        serviceName: otel.serviceName ?? 'openclaw',
        traces: true,
        metrics: otel.metrics ?? false,
        headers: { ...headers, Authorization: 'Bearer ' + key },
      },
    },
    plugins: {
      ...plugins,
      ...(plugins.allow?.length && !plugins.allow.includes(pluginName) ? { allow: [...plugins.allow, pluginName] } : {}),
      entries: { ...entries, [pluginName]: { ...entries[pluginName], enabled: true } },
    },
  };

  const endpoints = { tracesEndpoint: endpoint + '/v1/traces', metricsEndpoint: endpoint + '/v1/metrics', logsEndpoint: endpoint + '/v1/logs' };
  const staging = join(dirname(path), '.agent-insight-openclaw-' + randomUUID() + '.json');
  const stagedEnvironment = { ...process.env, OPENCLAW_CONFIG_PATH: staging };
  delete stagedEnvironment.AGENT_INSIGHT_CAPTURE_TOKEN;
  delete stagedEnvironment.AGENT_INSIGHT_API_KEY;
  const modern = { ...next, diagnostics: { ...next.diagnostics, otel: { ...next.diagnostics.otel, ...endpoints } } };
  writeFileSync(staging, JSON.stringify(modern, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  try {
    const supportsSignalEndpoints = validate(stagedEnvironment);
    if (!supportsSignalEndpoints) {
      writeFileSync(staging, JSON.stringify(next, null, 2) + '\n');
      if (!validate(stagedEnvironment)) throw new SetupError('OpenClaw rejected the proposed diagnostics config. Check the active profile.');
    }
    verifyPlugin(stagedEnvironment, supportsSignalEndpoints);
    if (readConfig(path) !== original) throw new SetupError('The active OpenClaw config changed while installing. Retry the command.');
    renameSync(staging, path);
  } finally {
    rmSync(staging, { force: true });
  }
}

try {
  const address = new URL(process.env.AGENT_INSIGHT_OTLP_TRACES_URL ?? '');
  const key = process.env.AGENT_INSIGHT_CAPTURE_TOKEN ?? process.env.AGENT_INSIGHT_API_KEY ?? '';
  if (!['http:', 'https:'].includes(address.protocol) ||
      address.username || address.password || address.search || address.hash ||
      address.pathname !== '/v1/projects/default/observation/otlp/v1/traces' || !/^[!-~]{24,512}$/.test(key)) {
    throw new SetupError('Open the Agent Insight installation page to obtain a valid personal OTLP installer.');
  }
  const path = configPath();
  configure(path, readConfig(path), address.origin + address.pathname.slice(0, -'/v1/traces'.length), key);
  retireLegacyOpenClaw();
  process.stdout.write('OpenClaw OTLP configured. Restart the OpenClaw Gateway for this profile, then run an agent task to verify reporting.\n');
} catch (error) {
  process.stderr.write('Agent Insight OpenClaw setup: ' + (error instanceof SetupError ? error.message :
    'Could not safely update the active profile. See the OpenClaw configuration guide.') + '\n');
  process.exitCode = 1;
}
