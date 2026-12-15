'use strict';

const { execFileSync } = require('node:child_process');
const { readFileSync, statSync } = require('node:fs');
const { homedir } = require('node:os');
const { basename, dirname, join, resolve } = require('node:path');
const { MANIFEST, atomicFile, readRegularFile, validatePackage, withFileRollback, writeManifest } =
  require('./shared/install-modules.cjs');
const { acquireProcessLock, releaseProcessLock } = require('./shared/trace-transport.cjs');
const { selfCheck, validTraceEndpoint } = require('./lib/pi-trace-core.cjs');

const files = ['package.json', 'LICENSE', 'NOTICE', 'extensions/pi-agent-insight.ts', 'lib/pi-trace-core.cjs',
  'scripts/self-check.cjs', 'scripts/uninstall.cjs', 'shared/trace-transport.cjs', 'shared/pi-trace-helpers.cjs',
  'shared/install-modules.cjs'];

function profileSettings(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

function packagePath(entry, profile) {
  const source = typeof entry === 'string' ? entry : entry?.source;
  return typeof source === 'string' ? resolve(profile, source) : '';
}

async function isPreviousCollector(directory, current) {
  if (directory === current || basename(directory) !== 'pi-agent' || basename(dirname(directory)) !== 'collectors') return false;
  try {
    const manifest = JSON.parse((await readRegularFile(join(directory, 'package.json')))?.toString('utf8') || '{}');
    return manifest.name === '@agent-insight/pi-agent-trace-collector' &&
      Array.isArray(manifest.pi?.extensions) && manifest.pi.extensions.includes('./extensions/pi-agent-insight.ts');
  } catch {
    return false;
  }
}

function registrationEnvironment(profile) {
  const env = { ...process.env, PI_CODING_AGENT_DIR: profile };
  delete env.AGENT_INSIGHT_CAPTURE_TOKEN;
  delete env.AGENT_INSIGHT_API_KEY;
  return env;
}

async function install() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || major === 22 && minor < 19) throw new Error('Pi Agent setup requires Node.js 22.19 or later.');
  const endpoint = validTraceEndpoint(process.env.AGENT_INSIGHT_OTLP_TRACES_URL);
  const apiKey = process.env.AGENT_INSIGHT_CAPTURE_TOKEN;
  const origin = process.env.AGENT_INSIGHT_PLATFORM_URL;
  if (!endpoint || !/^[A-Za-z0-9._~+/-]+=*$/.test(apiKey || '') ||
      (origin && (!URL.canParse(origin) || new URL(endpoint).origin !== new URL(origin).origin))) {
    throw new Error('Get a valid personal OTLP installer from the Agent Insight client installation page.');
  }
  const home = homedir();
  const insight = resolve(process.env.AGENT_INSIGHT_HOME || join(home, '.agent-insight'));
  const packageDir = join(insight, 'collectors', 'pi-agent');
  const profile = resolve(process.env.PI_CODING_AGENT_DIR || join(home, '.pi', 'agent'));
  const settings = join(profile, 'settings.json');
  const config = join(packageDir, 'config.json');
  const env = registrationEnvironment(profile);
  let version;
  try {
    version = execFileSync('pi', ['--version'], { env, encoding: 'utf8', timeout: 15_000 }).match(/(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number);
  } catch {
    throw new Error('Install the Pi CLI before configuring observability.');
  }
  if (!version || version[0] === 0 && (version[1] < 82 || version[1] === 82 && version[2] < 1)) {
    throw new Error('Pi Agent setup requires Pi CLI 0.82.1 or later.');
  }
  const registered = () => (profileSettings(settings).packages || []).some(item => packagePath(item, profile) === packageDir);

  const locks = [];
  try {
    for (const directory of [profile, packageDir]) {
      const lock = await acquireProcessLock(join(directory, '.agent-insight-pi-install.lock'));
      if (!lock) throw new Error('Another Pi Agent setup is running. Retry after it finishes.');
      locks.push(lock);
    }
    await validatePackage(__dirname, packageDir, files);
    await withFileRollback([...files.map(file => join(packageDir, file)), settings, config, join(packageDir, MANIFEST)], async () => {
      const previous = JSON.parse((await readRegularFile(config))?.toString('utf8') || '{}');
      for (const file of files) await atomicFile(join(packageDir, file), await readRegularFile(join(__dirname, file)));
      const contents = { version: 1, enabled: true, apiKey, endpoint, uploadIntervalMs: previous.uploadIntervalMs || 300_000,
        shutdownTimeoutMs: previous.shutdownTimeoutMs || 2200 };
      await atomicFile(config, JSON.stringify(contents, null, 2) + '\n');
      await writeManifest(packageDir, files);
      if (!registered()) {
        try {
          execFileSync('pi', ['install', packageDir], { env, stdio: 'pipe', timeout: 30_000 });
        } catch {
          throw new Error('Pi could not register the local observability package.');
        }
      }
      if (!registered()) throw new Error('The package is missing from the active Pi profile.');
      const check = await selfCheck({ configPath: config });
      if (!check.ok) throw new Error('The local Pi Agent collector did not pass its self-check.');
      const active = profileSettings(settings);
      const retained = [];
      for (const item of active.packages) {
        if (!await isPreviousCollector(packagePath(item, profile), packageDir)) retained.push(item);
      }
      if (retained.length !== active.packages.length) {
        await atomicFile(settings, JSON.stringify({ ...active, packages: retained }, null, 2) + '\n', statSync(settings).mode & 0o777);
      }
    });
  } finally {
    for (const lock of locks.reverse()) await releaseProcessLock(lock);
  }
  console.log('Pi Agent observability installed. Restart Pi to start reporting.');
}

if (require.main === module) {
  install().catch(error => {
    process.stderr.write('Pi Agent setup: ' + error.message + '\n');
    process.exitCode = 1;
  });
}

module.exports = { files };
