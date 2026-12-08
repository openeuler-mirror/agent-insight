import { access, mkdir, mkdtemp, realpath, rename, rm, symlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { execute, findExecutable, findPython, probeCommand, probeEnvironment } from './environment-probe';

const version = '0.27.0';
const harborEnvironment = () => ({ ...probeEnvironment(), LITELLM_LOCAL_MODEL_COST_MAP: 'True' });
export type HarborRuntime = { binary: string; python: string };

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
    probeCommand(python, ['-I', '-c', 'import harbor; from importlib.metadata import version; print(version("harbor"))'],
      { signal, timeout: 5000, env }),
  ]);
  if (cli && library === version) return { binary, python };
}

export async function detectHarborRuntime(directory: string, legacyDirectory: string, pythonOverride?: string) {
  const managed = join(directory, 'bin', 'harbor');
  const [docker, harbor, uv, python] = await Promise.all([
    findExecutable('docker'), findExecutable('harbor'), findExecutable('uv'), findPython(12, pythonOverride),
  ]);
  if (!docker) return;
  const dockerReady = (signal?: AbortSignal) => probeCommand(docker, ['info', '--format', '{{.ServerVersion}}'], { signal, timeout: 5000 });
  const [current, legacy, onPath, dockerVersion, uvVersion] = await Promise.all([
    installedRuntime(managed), installedRuntime(join(legacyDirectory, 'bin', 'harbor')),
    harbor && installedRuntime(harbor, pythonOverride && python), dockerReady(), uv && probeCommand(uv, ['--version']),
  ]);
  if (!dockerVersion) return;
  const runtime = current ?? legacy ?? onPath ??
    (harbor && !pythonOverride && await installedRuntime(harbor, python));
  if (!runtime && !uvVersion && !python) return;

  return async (signal: AbortSignal): Promise<HarborRuntime> => {
    if (!await dockerReady(signal)) throw new Error('DEVICE_HARBOR_DOCKER_UNAVAILABLE');
    if (runtime && await access(runtime.binary).then(() => true, () => false)) return runtime;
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
      const options = { signal, timeout: 10 * 60_000, maxBuffer: 1024 * 1024, env: harborEnvironment() };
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
  };
}
