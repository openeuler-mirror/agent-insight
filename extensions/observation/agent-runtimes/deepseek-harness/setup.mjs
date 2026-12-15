import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { accessSync, constants, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import * as runtime from 'node:module';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';

const profiles = ['headless', 'web'];
const captureName = 'AGENT_INSIGHT_DSH_CAPTURE';
const launcherMarker = '# Managed by the Agent Insight DeepSeek Harness installer';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const quotedArgument = String.raw`'(?:[^'\r\n]|'\\'')*'`;
const legacyReplayLauncher = new RegExp(String.raw`^#!/bin/sh\nexec ${quotedArgument} --import (${quotedArgument}) ${quotedArgument} "\$@"\n$`);

class SetupError extends Error {}

function executable(name) {
  for (const directory of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const candidate = resolve(directory, name);
    try {
      accessSync(candidate, constants.X_OK);
      if (lstatSync(candidate).isDirectory()) continue;
      return candidate;
    } catch {}
  }
  throw new SetupError('Install ' + name + ' before configuring DeepSeek Harness.');
}

function native(cli, args, env) {
  const result = spawnSync(cli, args, { env, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024 });
  if (result.status !== 0) {
    const profile = args.includes('--profile') ? ' for profile ' + args[args.indexOf('--profile') + 1] : '';
    throw new SetupError('dsh ' + (args[0] === 'plugin' ? 'plugin add' : args.at(-1)) + ' failed' + profile + '. Check the Harness runtime and retry.');
  }
  return result.stdout.trim();
}

function fileSnapshot(file) {
  try {
    const info = lstatSync(file);
    if (!info.isFile() || (process.getuid && info.uid !== process.getuid())) {
      throw new SetupError('The installer requires a regular config file owned by the current user.');
    }
    return readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

function writePrivate(file, content, mode) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = file + '.' + randomUUID();
  writeFileSync(temporary, content, { mode, flag: 'wx' });
  try {
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function installPackage(root, bundle) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const destination = join(root, bundle.digest);
  const sourceHash = createHash('sha256');
  const files = bundle.files.map(({ name, data, sha256 }) => {
    const bytes = Buffer.from(data, 'base64');
    if (hash(bytes) !== sha256) throw new SetupError('The published Harness plugin failed integrity verification.');
    sourceHash.update(name).update('\0').update(bytes).update('\0');
    return { name, bytes, sha256 };
  });
  if (sourceHash.digest('hex') !== bundle.digest) throw new SetupError('The published Harness plugin bundle failed integrity verification.');
  let exists = false;
  try {
    if (!lstatSync(destination).isDirectory()) throw new SetupError('The Harness plugin release path is already in use.');
    exists = true;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (!exists) {
    const temporary = mkdtempSync(join(root, '.release-'));
    try {
      for (const { name, bytes } of files) writeFileSync(join(temporary, name), bytes, { flag: 'wx' });
      renameSync(temporary, destination);
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  }
  for (const { name, sha256 } of files) {
    const file = join(destination, name);
    if (!lstatSync(file).isFile() || hash(readFileSync(file)) !== sha256) {
      throw new SetupError('The existing Harness plugin release failed integrity verification.');
    }
  }
  return destination;
}

function captureConfig(cli, environment) {
  const endpoint = URL.canParse(process.env.AGENT_INSIGHT_OTLP_TRACES_URL)
    ? new URL(process.env.AGENT_INSIGHT_OTLP_TRACES_URL) : undefined;
  const token = process.env.AGENT_INSIGHT_CAPTURE_TOKEN ?? process.env.AGENT_INSIGHT_API_KEY ?? '';
  if (!endpoint || !['http:', 'https:'].includes(endpoint.protocol) ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      endpoint.pathname !== '/v1/projects/default/observation/otlp/v1/traces' || !/^[A-Za-z0-9._-]{24,512}$/.test(token)) {
    throw new SetupError('Open the Agent Insight installation page to obtain a valid personal OTLP installer.');
  }
  endpoint.pathname = endpoint.pathname.replace(/traces$/, 'logs');
  const version = native(cli, ['--version'], environment);
  if (!['0.1.0-rc.8', '0.2.2-rc.1'].includes(version)) {
    throw new SetupError('This installer requires Harness 0.1.0-rc.8 or 0.2.2-rc.1. Existing settings were not changed.');
  }
  const live = version === '0.2.2-rc.1';
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (live && (typeof runtime.registerHooks !== 'function' || major < 24 || (major === 24 && minor < 9))) {
    throw new SetupError('Harness 0.2.2-rc.1 requires Node.js 24.9 or newer. Existing settings were not changed.');
  }
  return { endpoint: endpoint.href, token, live };
}

function settingsFile(existing, capture) {
  const lines = (existing ?? '').split(/\r?\n/);
  const keys = new Set([captureName]);
  const keyOf = line => /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1];
  if (lines.some(line => keyOf(line) === 'AGENT_INSIGHT_DSH_LIVE')) {
    for (const key of ['AGENT_INSIGHT_DSH_LIVE', 'AGENT_INSIGHT_BASE_URL', 'AGENT_INSIGHT_API_KEY']) keys.add(key);
  }
  return lines.filter(line => !keys.has(keyOf(line))).join('\n').trimEnd() + '\n' + captureName + "='" + capture + "'\n";
}

function redirectLegacyLauncher(launcher, cli, root) {
  const home = homedir();
  const legacy = join(home, '.local', 'bin', 'dsh-agent-insight');
  let old;
  try {
    const info = lstatSync(legacy);
    if (!info.isFile() || (process.getuid && info.uid !== process.getuid())) return;
    old = readFileSync(legacy, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  if (!old) return;

  const replay = legacyReplayLauncher.exec(old)?.[1]?.slice(1, -1).replaceAll("'\\''", "'");
  const release = replay && dirname(replay);
  const oldRelease = release && basename(replay) === 'replay-compat.mjs' &&
    /^[0-9a-f]{64}$/.test(basename(release)) && dirname(release) === join(home, '.agent-insight', 'deepseek-harness');
  const managed = old.startsWith('#!/bin/sh\n' + launcherMarker + '\n');
  if (!managed && !oldRelease && old !== '#!/bin/sh\nexec ' + quote(cli) + ' "$@"\n') return;

  const redirect = '#!/bin/sh\n' + launcherMarker + '\nexec ' + quote(launcher) + ' "$@"\n';
  if (old === redirect) return;
  if (!managed) writePrivate(join(root, '.legacy-launcher-' + hash(old)), old, 0o700);
  writePrivate(legacy, redirect, 0o700);
}

function main() {
  const cli = executable('dsh');
  executable('pnpm');
  const environment = {
    ...process.env,
    DSH_HOME: resolve(process.env.DSH_HOME ?? join(homedir(), '.dsh')),
    npm_config_ignore_scripts: 'true',
  };
  for (const key of ['AGENT_INSIGHT_CAPTURE_TOKEN', 'AGENT_INSIGHT_API_KEY', 'AGENT_INSIGHT_OTLP_TRACES_URL']) delete environment[key];
  const settings = captureConfig(cli, environment);
  const capture = JSON.stringify(settings);
  const configFile = join(environment.DSH_HOME, '.env');
  const existing = fileSnapshot(configFile);
  const insight = resolve(process.env.AGENT_INSIGHT_HOME ?? join(homedir(), '.agent-insight'));
  const root = join(insight, 'deepseek-harness');
  const launcher = join(root, 'bin', 'dsh-agent-insight');
  const existingLauncher = fileSnapshot(launcher);
  if (existingLauncher !== undefined && !existingLauncher.startsWith('#!/bin/sh\n' + launcherMarker + '\n')) {
    throw new SetupError('A different launcher already uses the Agent Insight Harness launcher path.');
  }

  const release = installPackage(root, bundle);
  for (const profile of profiles) {
    native(cli, ['plugin', '--profile', profile, 'add', release], environment);
    const composed = native(cli, ['--profile', profile, '--dump-config'], { ...environment, [captureName]: capture });
    if (!/^- id: agent-insight-deepseek-harness-observability$/m.test(composed)) {
      throw new SetupError('The Agent Insight plugin is not active for profile ' + profile + '.');
    }
  }
  if (fileSnapshot(configFile) !== existing) throw new SetupError('The Harness environment changed during installation. Retry the command.');

  const command = settings.live ? [process.execPath, '--import', join(release, 'replay-compat.mjs'), cli] : [cli];
  writePrivate(launcher, '#!/bin/sh\n' + launcherMarker + '\n' +
    'export DSH_HOME=' + quote(environment.DSH_HOME) + ' AGENT_INSIGHT_HOME=' + quote(insight) + '\n' +
    'exec ' + command.map(quote).join(' ') + ' "$@"\n', 0o700);
  writePrivate(configFile, settingsFile(existing, capture), 0o600);
  redirectLegacyLauncher(launcher, cli, root);
  process.stdout.write('DeepSeek Harness OTLP Logs configured for headless and web. Start the desired profile with ' + launcher + '.\n');
}

try {
  main();
} catch (error) {
  process.stderr.write('Agent Insight DeepSeek Harness setup: ' + (error instanceof SetupError ? error.message :
    'Could not safely configure the current Harness profiles.') + '\n');
  process.exitCode = 1;
}
