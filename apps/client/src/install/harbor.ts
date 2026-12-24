import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, symlink } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { execute, findExecutable, probeCommand } from '../capabilities/execution/environment-probe';
import { harborEnvironment, inspectHarborRuntime, installedRuntime } from '../capabilities/execution/harbor-runtime';

const requirements = ['harbor', 'harbor-atif2otel'];
const defaults = require('../../../../extensions/evaluation/benchmarks/harbor/benchmark-mirrors.json').common;
const maxArchive = 512 * 1024 ** 2;

function progress(message: string) {
  process.stdout.write(message + '\n');
}

async function online(uv: string, signal: AbortSignal) {
  const overrides = process.env.DEVICE_HARBOR_MIRRORS
    ? JSON.parse(await readFile(process.env.DEVICE_HARBOR_MIRRORS, 'utf8')).common : {};
  const mirrors = { ...defaults, ...overrides };
  const env: NodeJS.ProcessEnv = Object.assign(harborEnvironment(), {
    UV_HTTP_TIMEOUT: '20', UV_HTTP_RETRIES: '1',
  });
  for (const [key, names] of [
    ['pypiIndexUrl', ['UV_DEFAULT_INDEX']],
    ['uvReleaseBaseUrl', ['UV_INSTALLER_GITHUB_BASE_URL']],
    ['pythonInstallMirror', ['UV_PYTHON_INSTALL_MIRROR']],
  ] as const) {
    const value = mirrors[key];
    if (value == null) continue;
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error('DEVICE_HARBOR_CONFIGURATION_INVALID');
    }
    for (const name of names) env[name] = url.href;
  }
  progress('Installing Harbor and harbor-atif2otel with uv tool install...');
  await execute(uv, ['tool', 'install', 'harbor', '--with', 'harbor-atif2otel'], { signal, env, killSignal: 'SIGKILL' });
}

async function offline(staging: string, origin: string, key: string, arch: string, signal: AbortSignal) {
  if (arch !== 'x64' && arch !== 'arm64') throw new Error('DEVICE_HARBOR_ARCH_UNSUPPORTED');
  const url = new URL('/v1/platform/install-assets/harbor-runtime', origin);
  url.searchParams.set('file', arch === 'x64' ? 'linux-amd64.tar.gz' : 'linux-arm64.tar.gz');
  const response = await fetch(url, { signal, redirect: 'error', headers: { Authorization: 'Bearer ' + key } });
  const expected = response.headers.get('x-checksum-sha256');
  const size = Number(response.headers.get('content-length'));
  if (!response.ok || !response.body || !expected || !/^[a-f0-9]{64}$/.test(expected) || size > maxArchive) {
    await response.body?.cancel();
    throw new Error('DEVICE_HARBOR_PACKAGE_UNAVAILABLE');
  }
  const payload = join(staging, 'payload');
  await mkdir(payload, { mode: 0o700 });
  const archive = join(payload, 'package.tar.gz');
  const hash = createHash('sha256');
  let received = 0;
  const reader = response.body.getReader();
  async function* chunks() {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.length;
        if (received > maxArchive) throw new Error('DEVICE_HARBOR_PACKAGE_TOO_LARGE');
        hash.update(value);
        yield value;
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  }
  await pipeline(chunks(), createWriteStream(archive, { flags: 'wx', mode: 0o600 }), { signal });
  if ((size && size !== received) || hash.digest('hex') !== expected) throw new Error('DEVICE_HARBOR_PACKAGE_INVALID');

  progress('Checksum verified. Extracting Python and installing Harbor and harbor-atif2otel offline...');
  // Keep the standalone interpreter in its final location. Virtual environments refer to it by absolute path.
  const options = { signal, env: { PATH: process.env.PATH, HOME: process.env.HOME, PIP_CONFIG_FILE: '/dev/null' } };
  await execute('tar', ['--no-same-owner', '-xzf', archive, '-C', payload], options);
  await execute('tar', ['--no-same-owner', '-xzf', join(payload, 'python.tar.gz'), '-C', staging], options);
  await execute(join(staging, 'python/bin/python3'), ['-I', '-m', 'venv', staging], options);
  await execute(join(staging, 'bin/python'), ['-I', '-m', 'pip', '--isolated', 'install', '--no-index',
    '--disable-pip-version-check', '--no-input', '--only-binary=:all:', '--find-links', join(payload, 'wheels'), ...requirements], options);
  await rm(payload, { recursive: true, force: true });
}

// The enrollment installer holds the per-platform install lock throughout this operation.
type HarborInstallOptions = {
  directory: string; legacyDirectory: string; configured?: string; origin: string; key: string;
  platform: 'linux' | 'macos'; arch: string;
};

export async function installHarbor(options: HarborInstallOptions, signal: AbortSignal) {
  progress('Checking Harbor and harbor-atif2otel for ordinary experiments and Benchmark...');
  const start = Date.now();
  const reminder = setInterval(() => {
    progress('Harbor setup still in progress (' + Math.floor((Date.now() - start) / 1000) + 's elapsed)...');
  }, 10_000);
  try {
    return await prepareHarbor(options, signal);
  } finally {
    clearInterval(reminder);
  }
}

async function prepareHarbor(options: HarborInstallOptions, signal: AbortSignal) {
  const { directory, legacyDirectory, configured, origin, key, platform, arch } = options;
  signal.throwIfAborted();
  const uv = await findExecutable('uv');
  // uv may use a custom tools directory and its executable directory may be absent from PATH.
  const tools = uv && await probeCommand(uv, ['tool', 'dir'], { signal });
  const entry = tools && isAbsolute(tools) ? join(tools, 'harbor', 'bin', 'harbor') : undefined;
  const { runtime: existing, userInstallation } = await inspectHarborRuntime(
    directory, legacyDirectory, process.env.DEVICE_HARBOR_PYTHON, { configured, signal, uvEntry: entry });
  if (existing) {
    progress('Reusing existing Harbor at ' + existing.binary);
    return existing;
  }
  // Never reinstall over a user's incomplete tool, including one outside PATH.
  if (userInstallation) throw new Error('DEVICE_HARBOR_EXISTING_INCOMPATIBLE');

  try {
    if (!uv || !entry) throw new Error('DEVICE_HARBOR_BOOTSTRAP_UNAVAILABLE');
    await online(uv, AbortSignal.any([signal, AbortSignal.timeout(5 * 60_000)]));
  } catch (error) {
    signal.throwIfAborted();
    if (platform !== 'linux') throw error;
    progress('Harbor online setup unavailable. Downloading the Linux package from Agent Insight...');
    return installOffline(directory, origin, key, arch, signal);
  }
  return verify(entry, signal);
}

async function verify(entry: string, signal: AbortSignal) {
  progress('Verifying the Harbor CLI, Python API and harbor-atif2otel...');
  const runtime = await installedRuntime(entry, undefined, signal);
  signal.throwIfAborted();
  if (!runtime) throw new Error('DEVICE_HARBOR_VERSION_UNSUPPORTED');
  return runtime;
}

// The standalone Linux bundle is used only when online installation is unavailable.
async function installOffline(directory: string, origin: string, key: string, arch: string, signal: AbortSignal) {
  await mkdir(join(directory, 'bin'), { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(join(directory, 'runtime-'));
  const link = join(directory, basename(staging) + '.link');
  try {
    await offline(staging, origin, key, arch, signal);
    const runtime = await verify(join(staging, 'bin', 'harbor'), signal);
    await symlink(runtime.binary, link);
    await rename(link, join(directory, 'bin', 'harbor'));
    return runtime;
  } catch (error) {
    await rm(link, { force: true });
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}
