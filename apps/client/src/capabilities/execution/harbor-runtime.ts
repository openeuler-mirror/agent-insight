import { realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { findExecutable, probeCommand, probeEnvironment } from './environment-probe';

// Check the APIs used by native_trial.py and insight_native.py, independent of release numbers.
const nativeProbe = [
  'from harbor.models.trial.config import TrialConfig',
  'from harbor.environments.base import BaseEnvironment, ExecResult',
  'from harbor.trial.trial import Trial',
  'print("ok")',
].join('\n');
const runtimeProbe = [
  'from harbor.cli.utils import parse_env_vars, parse_kwargs',
  'from harbor.models.trial.config import EnvironmentConfig',
  'from harbor_atif2otel import convert_trajectory',
  'from harbor_atif2otel.ids import sha256_span_id, trajectory_span_seed',
  'from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import ExportTraceServiceRequest',
  nativeProbe,
].join('\n');
export const harborEnvironment = () => ({ ...probeEnvironment(), LITELLM_LOCAL_MODEL_COST_MAP: 'True' });
export type HarborRuntime = { binary: string; python: string };
export type PrepareHarborRuntime = (signal: AbortSignal, validate?: () => Promise<void>) => Promise<HarborRuntime>;

export async function checkHarborVersion(binary: string, signal?: AbortSignal) {
  return Boolean(await probeCommand(binary, ['--version'], { signal, timeout: 5000, env: harborEnvironment() }));
}

export async function installedRuntime(entry: string, pythonOverride?: string, signal?: AbortSignal): Promise<HarborRuntime | undefined> {
  const binary = await realpath(entry).catch(() => undefined);
  if (!binary) return;
  const python = pythonOverride ?? join(dirname(binary), 'python');
  const env = harborEnvironment();
  const [cli, library] = await Promise.all([
    checkHarborVersion(binary, signal),
    probeCommand(python, ['-I', '-B', '-c', runtimeProbe],
      { signal, timeout: 5000, env }),
  ]);
  if (cli && library) return { binary, python };
}

export async function inspectHarborRuntime(directory: string, legacyDirectory: string, pythonOverride?: string,
  options: { configured?: string; signal?: AbortSignal; uvEntry?: string } = {}) {
  const { configured = process.env.AGENT_INSIGHT_BENCHMARK_RUNTIME, signal, uvEntry } = options;
  const paths = new Set<string>();
  if (pythonOverride && isAbsolute(pythonOverride)) paths.add(join(dirname(pythonOverride), 'harbor'));
  if (configured && isAbsolute(configured)) paths.add(join(configured, 'bin', 'harbor'));
  const onPath = await findExecutable('harbor');
  if (onPath) paths.add(onPath);
  if (uvEntry) paths.add(uvEntry);
  const caches = [directory, legacyDirectory].filter(isAbsolute).map(root => join(root, 'bin', 'harbor'));
  const checked = new Set<string>();
  let userInstallation = false;
  for (const path of [...paths, ...caches]) {
    signal?.throwIfAborted();
    const binary = await realpath(path).catch(() => undefined);
    if (!binary || checked.has(binary)) continue;
    checked.add(binary);
    if (paths.has(path)) userInstallation = true;
    const runtime = await installedRuntime(binary, undefined, signal);
    if (runtime) return { runtime, userInstallation };
  }
  signal?.throwIfAborted();
  return { runtime: undefined, userInstallation };
}

export async function detectHarborRuntime(directory: string, legacyDirectory: string, pythonOverride?: string) {
  const docker = await findExecutable('docker');
  if (!docker) return;
  const dockerReady = (signal?: AbortSignal) => probeCommand(docker, ['info', '--format', '{{.ServerVersion}}'], { signal, timeout: 5000 });
  const [{ runtime }, dockerVersion] = await Promise.all([
    inspectHarborRuntime(directory, legacyDirectory, pythonOverride), dockerReady(),
  ]);
  if (!runtime || !dockerVersion) return;
  const prepare: PrepareHarborRuntime = async (signal, validate) => {
    const [ready, checked] = await Promise.all([dockerReady(signal), installedRuntime(runtime.binary, runtime.python, signal), validate?.()]);
    signal.throwIfAborted();
    if (!ready) throw new Error('DEVICE_HARBOR_DOCKER_UNAVAILABLE');
    if (!checked) throw new Error('DEVICE_HARBOR_VERSION_UNSUPPORTED');
    return checked;
  };
  return prepare;
}

// Native Trials may reuse a Python environment without the Benchmark CLI or ATIF exporter.
export async function findNativePython(directory: string, signal: AbortSignal, legacyDirectory?: string) {
  const override = process.env.DEVICE_HARBOR_PYTHON;
  const configured = process.env.AGENT_INSIGHT_BENCHMARK_RUNTIME;
  const candidates = new Set<string>();
  if (override) candidates.add(override);
  const addCli = async (path: string) => {
    const cli = await realpath(path).catch(() => undefined);
    if (cli) candidates.add(join(dirname(cli), 'python'));
  };
  const addRoot = async (root?: string) => {
    if (!root || !isAbsolute(root)) return;
    await addCli(join(root, 'bin', 'harbor'));
    candidates.add(join(root, 'bin', 'python'));
  };
  await addRoot(configured);
  if (!override && !configured) {
    const harbor = await findExecutable('harbor');
    if (harbor) await addCli(harbor);
  }
  await addRoot(directory);
  await addRoot(legacyDirectory);
  if (!override && !configured) {
    for (const name of ['python3.12', 'python3', 'python', 'python3.13', 'python3.14']) candidates.add(name);
  }
  // Native imports can take longer than a CLI probe under load. Bound the
  // whole search so slow fallback interpreters cannot starve the heartbeat.
  const deadline = performance.now() + 25_000;
  for (const candidate of candidates) {
    signal.throwIfAborted();
    const python = await findExecutable(candidate);
    if (!python) continue;
    const remaining = Math.floor(deadline - performance.now());
    if (remaining <= 0) break;
    if (await probeCommand(python, ['-I', '-B', '-c', nativeProbe],
      { signal, timeout: Math.min(15_000, remaining), env: harborEnvironment() })) return python;
  }
  signal.throwIfAborted();
}

/** Probe only, without installing dependencies. */
export async function nativeHarborPython(stateDirectory: string, signal: AbortSignal) {
  const python = await findNativePython(resolve(stateDirectory, 'benchmark-runtime'), signal);
  if (!python) throw new Error('DEVICE_HARBOR_VERSION_UNSUPPORTED');
  return python;
}
