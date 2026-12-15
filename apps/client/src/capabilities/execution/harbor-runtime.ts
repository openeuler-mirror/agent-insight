import { access, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { execute, findExecutable, findPython, probeCommand, probeEnvironment } from './environment-probe';

const version = '0.27.0';
const runtimeProbe = [
  'from importlib.metadata import version',
  'import harbor',
  'from harbor_atif2otel import convert_trajectory',
  'from harbor_atif2otel.ids import sha256_span_id, trajectory_span_seed',
  'from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import ExportTraceServiceRequest',
  'print(version("harbor"))',
].join('\n');
const harborEnvironment = () => ({ ...probeEnvironment(), LITELLM_LOCAL_MODEL_COST_MAP: 'True' });
export type HarborRuntime = { binary: string; python: string };
export type PrepareHarborRuntime = (signal: AbortSignal, validate?: () => Promise<void>) => Promise<HarborRuntime>;

export async function checkHarborVersion(binary: string, signal?: AbortSignal) {
  return await probeCommand(binary, ['--version'], { signal, timeout: 5000, env: harborEnvironment() }) === version;
}

async function installedRuntime(entry: string, pythonOverride?: string, signal?: AbortSignal): Promise<HarborRuntime | undefined> {
  const binary = await realpath(entry).catch(() => undefined);
  if (!binary) return;
  const python = pythonOverride ?? join(dirname(binary), 'python');
  const env = harborEnvironment();
  const [cli, library] = await Promise.all([
    checkHarborVersion(binary, signal),
    probeCommand(python, ['-I', '-c', runtimeProbe],
      { signal, timeout: 5000, env }),
  ]);
  if (cli && library === version) return { binary, python };
}

export async function detectHarborRuntime(directory: string, legacyDirectory: string, pythonOverride?: string, script?: string) {
  const managed = join(directory, 'bin', 'harbor');
  const configuredDirectory = process.env.AGENT_INSIGHT_BENCHMARK_RUNTIME;
  const [docker, harbor, uv, python] = await Promise.all([
    findExecutable('docker'), findExecutable('harbor'), findExecutable('uv'), findPython(12, pythonOverride),
  ]);
  if (!docker) return;
  const dockerReady = (signal?: AbortSignal) => probeCommand(docker, ['info', '--format', '{{.ServerVersion}}'], { signal, timeout: 5000 });
  const [configured, current, legacy, onPath, dockerVersion, uvVersion] = await Promise.all([
    configuredDirectory && isAbsolute(configuredDirectory) ? installedRuntime(join(configuredDirectory, 'bin', 'harbor')) : undefined,
    installedRuntime(managed), installedRuntime(join(legacyDirectory, 'bin', 'harbor')),
    harbor && installedRuntime(harbor, pythonOverride && python), dockerReady(), uv && probeCommand(uv, ['--version']),
  ]);
  if (!dockerVersion) return;
  const runtime = configured ?? current ?? legacy ?? onPath ??
    (harbor && !pythonOverride && await installedRuntime(harbor, python));
  if (!runtime && !uvVersion && !python) return;

  async function install(signal: AbortSignal): Promise<HarborRuntime> {
    const existing = await installedRuntime(managed, undefined, signal);
    if (existing) return existing;
    if (!uvVersion && !python) throw new Error('DEVICE_HARBOR_BOOTSTRAP_UNAVAILABLE');
    let staging: string | undefined;
    let link: string | undefined;
    try {
      await mkdir(dirname(managed), { recursive: true, mode: 0o700 });
      staging = await mkdtemp(join(directory, `runtime-${version}-`));
      const venvPython = join(staging, 'bin', 'python');
      const requirements = [`harbor==${version}`, 'harbor-atif2otel==0.1.1'];
      const env: NodeJS.ProcessEnv = harborEnvironment();
      if (script) {
        const defaults = JSON.parse(await readFile(join(dirname(script), 'benchmark-mirrors.json'), 'utf8'));
        const overrides = process.env.DEVICE_HARBOR_MIRRORS
          ? JSON.parse(await readFile(process.env.DEVICE_HARBOR_MIRRORS, 'utf8')) : {};
        const mirrors = { ...defaults.common, ...overrides.common };
        for (const [key, names] of [
          ['pypiIndexUrl', ['PIP_INDEX_URL', 'UV_DEFAULT_INDEX']],
          ['uvReleaseBaseUrl', ['UV_INSTALLER_GITHUB_BASE_URL']],
          ['pythonInstallMirror', ['UV_PYTHON_INSTALL_MIRROR']],
        ] as const) {
          const value: unknown = mirrors[key];
          if (value == null) continue;
          const url = typeof value === 'string' && !/\s/.test(value) && URL.canParse(value) ? new URL(value) : undefined;
          if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
            throw new Error('DEVICE_HARBOR_CONFIGURATION_INVALID');
          }
          for (const name of names) env[name] = url.href;
        }
      }
      const options = { signal, timeout: 10 * 60_000, maxBuffer: 1024 * 1024, env };
      if (uvVersion && uv) {
        await execute(uv, ['venv', '--python', '3.12', staging], options);
        await execute(uv, ['pip', 'install', '--python', venvPython, ...requirements], options);
      } else {
        await execute(python!, ['-m', 'venv', staging], options);
        await execute(venvPython, ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', ...requirements], options);
      }
      const installed = await installedRuntime(join(staging, 'bin', 'harbor'), undefined, signal);
      if (!installed) throw new Error('DEVICE_HARBOR_VERSION_UNSUPPORTED');
      signal.throwIfAborted();
      link = join(directory, basename(staging) + '.link');
      await symlink(installed.binary, link);
      await rename(link, managed);
      staging = undefined;
      return installed;
    } catch {
      signal.throwIfAborted();
      throw new Error('DEVICE_HARBOR_INSTALL_FAILED');
    } finally {
      if (link) await rm(link, { force: true });
      if (staging) await rm(staging, { recursive: true, force: true });
    }
  }

  let installation: { controller: AbortController; result: Promise<HarborRuntime>; waiters: number } | undefined;
  async function ensureRuntime(signal: AbortSignal): Promise<HarborRuntime> {
    if (runtime && await access(runtime.binary).then(() => true, () => false)) return runtime;
    signal.throwIfAborted();
    if (!installation) {
      const controller = new AbortController();
      const result = install(controller.signal).finally(() => { installation = undefined; });
      installation = { controller, result, waiters: 0 };
    }
    const shared = installation;
    shared.waiters++;
    let removeAbortListener: (() => void) | undefined;
    try {
      return await new Promise<HarborRuntime>((resolve, reject) => {
        const cancel = () => reject(signal.reason);
        signal.addEventListener('abort', cancel, { once: true });
        removeAbortListener = () => signal.removeEventListener('abort', cancel);
        shared.result.then(resolve, reject);
        if (signal.aborted) cancel();
      });
    } catch (error) {
      signal.throwIfAborted();
      if (!shared.controller.signal.aborted) throw error;
      // A new caller arrived while the previous install was unwinding.
      return ensureRuntime(signal);
    } finally {
      removeAbortListener?.();
      if (--shared.waiters === 0) shared.controller.abort();
    }
  }
  const prepare: PrepareHarborRuntime = async (signal, validate) => {
    const [ready] = await Promise.all([dockerReady(signal), validate?.()]);
    if (!ready) throw new Error('DEVICE_HARBOR_DOCKER_UNAVAILABLE');
    signal.throwIfAborted();
    return ensureRuntime(signal);
  };
  return prepare;
}
