import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, open, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { isBenchmarkArtifactName as validName, type BenchmarkDeviceTask } from '../../../../packages/core/foundation/device-protocol/benchmark-execution';

const manifestLimit = 128 * 1024;
const artifactLimit = 16 * 1024 ** 2;
const bundleLimit = 32 * 1024 ** 2;
const validType = (value: unknown): value is string => typeof value === 'string' && value.length <= 128 && /^[\w!#$&.+^_-]+\/[\w!#$&.+^_-]+$/.test(value);

interface LocalArtifact {
  readonly name: string;
  readonly mediaType: string;
  readonly byteLength: number;
  readonly sha256: string;
}

interface LocalFacts {
  readonly elapsedSeconds: number;
  readonly traceId?: string;
}

export type BenchmarkLocalResult = {
  readonly status: 'succeeded';
  readonly facts: LocalFacts;
  readonly artifacts: readonly LocalArtifact[];
} | {
  readonly status: 'failed';
  readonly facts: LocalFacts;
  readonly artifacts: readonly [];
  readonly error: { code: string; message: string };
};

const failures: Record<string, string> = {
  DEVICE_BENCHMARK_COMMAND_INVALID: 'The device received an invalid Benchmark task.',
  DEVICE_BENCHMARK_RUNNER_FAILED: 'The configured Benchmark runner did not exit successfully.',
  DEVICE_BENCHMARK_RUNNER_TIMEOUT: 'The Benchmark runner exceeded the selected time limit.',
  DEVICE_BENCHMARK_RUNNER_OUTPUT_INVALID: 'The Benchmark runner output did not contain a valid artifact manifest.',
  DEVICE_BENCHMARK_ARTIFACT_INVALID: 'The Benchmark runner did not produce a supported regular artifact within the size limit.',
  DEVICE_BENCHMARK_RUN_INTERRUPTED: 'The device stopped before recording the Benchmark runner result.',
};

export function benchmarkLocalFailure(code: string, elapsedSeconds = 0): Extract<BenchmarkLocalResult, { status: 'failed' }> {
  const message = failures[code] ?? failures.DEVICE_BENCHMARK_RUNNER_FAILED;
  return { status: 'failed', facts: { elapsedSeconds }, artifacts: [], error: { code, message } };
}

async function readArtifact(workspace: string, name: string, durable = false) {
  if (!validName(name)) throw new Error('DEVICE_BENCHMARK_ARTIFACT_INVALID');
  let handle;
  try {
    handle = await open(join(workspace, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.nlink !== 1 || metadata.size < 1 || metadata.size > artifactLimit) {
      throw new Error('DEVICE_BENCHMARK_ARTIFACT_INVALID');
    }
    const bytes = Buffer.alloc(metadata.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (metadata.size !== length) throw new Error('DEVICE_BENCHMARK_ARTIFACT_INVALID');
    if (durable) await handle.sync();
    return { bytes: bytes.subarray(0, length), sha256: 'sha256:' + createHash('sha256').update(bytes.subarray(0, length)).digest('hex') };
  } catch {
    throw new Error('DEVICE_BENCHMARK_ARTIFACT_INVALID');
  } finally {
    await handle?.close();
  }
}

export async function readBenchmarkArtifact(workspace: string, file: LocalArtifact) {
  const result = await readArtifact(workspace, file.name);
  if (result.sha256 !== file.sha256 || result.bytes.length !== file.byteLength) {
    throw new Error('DEVICE_BENCHMARK_ARTIFACT_INVALID');
  }
  return { ...file, bytes: result.bytes };
}

function run(binary: string, configPath: string | undefined, workspace: string, task: BenchmarkDeviceTask, signal?: AbortSignal) {
  signal?.throwIfAborted();
  return new Promise<Buffer>((resolve, reject) => {
    const child = spawn(binary, [], {
      cwd: workspace, detached: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'],
      env: {
        PATH: process.env.PATH || '/usr/bin:/bin',
        ...(configPath && { AGENT_INSIGHT_BENCHMARK_RUNNER_CONFIG: configPath }),
      },
    });
    let failure: Error | undefined;
    let forceStop: NodeJS.Timeout | undefined;
    let size = 0;
    const output: Buffer[] = [];
    function terminate(code: string) {
      if (failure) return;
      failure = new Error(code);
      if (!child.pid) return;
      const group = -child.pid;
      try { process.kill(group, 'SIGTERM'); } catch {}
      forceStop = setTimeout(() => {
        try { process.kill(group, 'SIGKILL'); } catch {}
      }, 500);
    }
    const cancel = () => terminate('DEVICE_BENCHMARK_RUN_INTERRUPTED');
    const timer = setTimeout(() => terminate('DEVICE_BENCHMARK_RUNNER_TIMEOUT'), task.timeoutSeconds * 1000);
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    child.on('error', () => terminate('DEVICE_BENCHMARK_RUNNER_FAILED'));
    child.stdout.on('data', (bytes: Buffer) => {
      size += bytes.length;
      if (size > manifestLimit) return terminate('DEVICE_BENCHMARK_RUNNER_OUTPUT_INVALID');
      output.push(bytes);
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(JSON.stringify(task));
    child.on('close', code => {
      clearTimeout(timer);
      if (forceStop) clearTimeout(forceStop);
      if (child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }
      signal?.removeEventListener('abort', cancel);
      if (failure) return reject(failure);
      if (code !== 0) return reject(new Error('DEVICE_BENCHMARK_RUNNER_FAILED'));
      resolve(Buffer.concat(output, size));
    });
  });
}

function parseManifest(raw: Buffer) {
  let manifest: unknown;
  try {
    manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  } catch {
    throw new Error('DEVICE_BENCHMARK_RUNNER_OUTPUT_INVALID');
  }
  const value = manifest as { artifacts?: unknown; traceId?: unknown } | null;
  const artifacts = value?.artifacts;
  const traceId = value?.traceId;
  if (!Array.isArray(artifacts) || artifacts.length < 1 || artifacts.length > 32 ||
      !artifacts.every(item => item && validName(item.name) && validType(item.mediaType)) ||
      new Set(artifacts.map(item => item.name)).size !== artifacts.length ||
      (traceId !== undefined && (typeof traceId !== 'string' || !/^[0-9a-f]{32}$/.test(traceId) || /^0+$/.test(traceId)))) {
    throw new Error('DEVICE_BENCHMARK_RUNNER_OUTPUT_INVALID');
  }
  return { artifacts: artifacts as { name: string; mediaType: string }[], traceId };
}

export async function createBenchmarkRunner(binaryPath: string, configPath?: string) {
  if (!isAbsolute(binaryPath) || (configPath !== undefined && !isAbsolute(configPath))) {
    throw new Error('DEVICE_BENCHMARK_RUNNER_CONFIGURATION_INVALID');
  }
  const binary = await realpath(binaryPath).catch(() => undefined);
  if (!binary || !(await stat(binary)).isFile()) throw new Error('DEVICE_BENCHMARK_RUNNER_CONFIGURATION_INVALID');
  await access(binary, constants.X_OK).catch(() => { throw new Error('DEVICE_BENCHMARK_RUNNER_CONFIGURATION_INVALID'); });
  return async (task: BenchmarkDeviceTask, workspace: string, signal?: AbortSignal): Promise<BenchmarkLocalResult> => {
    const started = performance.now();
    const elapsed = () => Math.ceil(performance.now() - started) / 1000;
    try {
      const manifest = parseManifest(await run(binary, configPath, workspace, task, signal));
      const artifacts: LocalArtifact[] = [];
      let total = 0;
      for (const file of manifest.artifacts) {
        const { bytes, sha256 } = await readArtifact(workspace, file.name, true);
        total += bytes.length;
        if (total > bundleLimit) throw new Error('DEVICE_BENCHMARK_ARTIFACT_INVALID');
        artifacts.push({ name: file.name, mediaType: file.mediaType, sha256, byteLength: bytes.length });
      }
      const directory = await open(workspace, 'r');
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
      return { status: 'succeeded', facts: { elapsedSeconds: elapsed(), traceId: manifest.traceId }, artifacts };
    } catch (error) {
      const code = error instanceof Error && Object.hasOwn(failures, error.message) ? error.message : 'DEVICE_BENCHMARK_RUNNER_FAILED';
      return benchmarkLocalFailure(code, elapsed());
    }
  };
}
