import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, link, lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, unlink } from 'node:fs/promises';
import type { ErrorReporter } from '../../foundation/common/errors/app-error';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import { constants } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { benchmarkAdapterKeyPattern, isBenchmarkArtifactName } from '../../foundation/device-protocol/benchmark-execution';
import { parseBenchmarkEvaluationCompletion } from '../validation/benchmark-callback-input';
import type { BenchmarkEvaluationCompletion, BenchmarkEvaluationDispatch, BenchmarkEvaluatorAdmissionService, BenchmarkScoringEnvelope } from '../interfaces/benchmark-service';
import {
  benchmarkCallbackUrl, benchmarkEndpoint, benchmarkResourceId, benchmarkServiceToken, benchmarkSha256, boundedBenchmarkBytes,
} from './benchmark-evaluator-http';

const execute = promisify(execFile);
const maxArtifactBytes = 16 * 1024 ** 2;
const maxSubmissionBytes = 128 * 1024 ** 2;
const digestPattern = /^sha256:[0-9a-f]{64}$/;

export interface BenchmarkEvaluatorCommandConfig {
  binary: string;
  evaluatorKey: string;
  platformUrl: string;
  stateDirectory: string;
}

type Journal = { digest: string; request?: BenchmarkScoringEnvelope; completion?: BenchmarkEvaluationCompletion };

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validateJob(raw: unknown, key: string, platform: string): BenchmarkScoringEnvelope {
  const row = raw as BenchmarkScoringEnvelope | null;
  if (!object(row) || row.version !== 1 || row.evaluatorKey !== key ||
      typeof row.projectId !== 'string' || !benchmarkResourceId.test(row.projectId) ||
      typeof row.evaluationId !== 'string' || !benchmarkResourceId.test(row.evaluationId) ||
      typeof row.executionRunId !== 'string' || !benchmarkResourceId.test(row.executionRunId) ||
      typeof row.experimentId !== 'string' || !benchmarkResourceId.test(row.experimentId) ||
      typeof row.caseId !== 'string' || row.caseId.length > 256 ||
      typeof row.datasetContentHash !== 'string' || !digestPattern.test(row.datasetContentHash) ||
      typeof row.adapterKey !== 'string' || row.adapterKey.length > 128 ||
      typeof row.agentModel !== 'string' || row.agentModel.length > 256 || !Object.hasOwn(row, 'payload') ||
      !Number.isSafeInteger(row.timeoutSeconds) || row.timeoutSeconds < 1 || row.timeoutSeconds > 86_400 ||
      !object(row.callback) || typeof row.callback.token !== 'string' || !benchmarkServiceToken.test(row.callback.token) ||
      row.callback.url !== benchmarkCallbackUrl(platform, row.projectId, row.evaluationId) ||
      !Array.isArray(row.artifacts) || row.artifacts.length < 1 || row.artifacts.length > 32) {
    throw new Error('BENCHMARK_EVALUATOR_JOB_INVALID');
  }
  let bytes = 0;
  for (const artifact of row.artifacts) {
    if (!object(artifact) || typeof artifact.artifactId !== 'string' || !benchmarkResourceId.test(artifact.artifactId) ||
        !isBenchmarkArtifactName(artifact.name) ||
        typeof artifact.mediaType !== 'string' || artifact.mediaType.length > 128 ||
        typeof artifact.sha256 !== 'string' || !digestPattern.test(artifact.sha256) ||
        !Number.isSafeInteger(artifact.sizeBytes) || artifact.sizeBytes < 0 || artifact.sizeBytes > maxArtifactBytes) {
      throw new Error('BENCHMARK_EVALUATOR_ARTIFACT_INVALID');
    }
    bytes += artifact.sizeBytes;
  }
  if (bytes > maxSubmissionBytes || new Set(row.artifacts.map(item => item.name)).size !== row.artifacts.length) {
    throw new Error('BENCHMARK_EVALUATOR_ARTIFACT_INVALID');
  }
  return row;
}

async function persist(filename: string, row: Journal, newFile = false) {
  const temporary = filename + '.' + randomUUID() + '.tmp';
  const handle = await open(temporary, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(row));
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (newFile) await link(temporary, filename);
    else await rename(temporary, filename);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

class CallbackError extends Error {
  constructor(readonly status: number) { super('BENCHMARK_EVALUATOR_CALLBACK_FAILED'); }
}

async function callback(request: BenchmarkScoringEnvelope, path: string, signal: AbortSignal, body?: unknown) {
  const response = await fetch(request.callback.url + path, {
    method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error', cache: 'no-store', headers: {
      Authorization: 'Bearer ' + request.callback.token,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    }, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new CallbackError(response.status);
  }
  return response;
}

function completion(input: Partial<BenchmarkEvaluationCompletion>): BenchmarkEvaluationCompletion {
  return parseBenchmarkEvaluationCompletion({
    rawResult: {}, evidenceArtifactIds: [], runtimeFacts: { executor: 'configured-command' }, cleanup: { status: 'succeeded' }, ...input,
  });
}

export async function createBenchmarkEvaluatorCommand(config: BenchmarkEvaluatorCommandConfig, reporter: ErrorReporter, instanceId: string):
  Promise<BenchmarkEvaluatorAdmissionService> {
  const platform = benchmarkEndpoint(config.platformUrl);
  if (!isAbsolute(config.binary) || !isAbsolute(config.stateDirectory) || !benchmarkAdapterKeyPattern.test(config.evaluatorKey)) {
    throw new Error('BENCHMARK_EVALUATOR_CONFIGURATION_INVALID');
  }
  await access(config.binary, constants.X_OK);
  await mkdir(config.stateDirectory, { mode: 0o700, recursive: true });
  const directory = await lstat(config.stateDirectory);
  const owner = process.getuid?.();
  if (!directory.isDirectory() || (directory.mode & 0o077) || (owner !== undefined && directory.uid !== owner)) {
    throw new Error('BENCHMARK_EVALUATOR_STATE_DIRECTORY_INVALID');
  }
  const shutdown = new AbortController();
  const queue = new Set<string>();
  const deferred = new Set<string>();
  let active: string | undefined;
  let nextFailureLogAt = 0;
  const path = (id: string) => join(config.stateDirectory, id + '.json');

  async function load(id: string): Promise<Journal> {
    return JSON.parse(await readFile(path(id), 'utf8')) as Journal;
  }

  async function score(request: BenchmarkScoringEnvelope) {
    const signal = shutdown.signal;
    const work = await mkdtemp(join(config.stateDirectory, 'score-'));
    try {
      const progress = await callback(request, '/progress', signal, {
        kind: 'evaluation', stage: 'downloading_artifacts', occurredAt: new Date().toISOString(),
      });
      await progress.body?.cancel();
      const artifactDirectory = join(work, 'artifacts');
      await mkdir(artifactDirectory, { mode: 0o700 });
      const artifacts: (BenchmarkEvaluationDispatch['artifacts'][number] & { path: string })[] = [];
      for (const artifact of request.artifacts) {
        const response = await callback(request, '/submissions/' + artifact.artifactId + '/content', signal);
        const bytes = await boundedBenchmarkBytes(response, artifact.sizeBytes).catch(error => {
          if (error instanceof Error && error.message === 'BENCHMARK_REMOTE_RESPONSE_TOO_LARGE') return undefined;
          throw error;
        });
        if (!bytes || bytes.length !== artifact.sizeBytes || benchmarkSha256(bytes) !== artifact.sha256) {
          return completion({ status: 'submission_invalid', error: {
            code: 'BENCHMARK_SUBMISSION_DIGEST_MISMATCH', message: 'The submitted artifact failed checksum verification.', retryable: false,
          } });
        }
        const filename = join(artifactDirectory, artifact.name);
        const file = await open(filename, 'wx', 0o600);
        try { await file.writeFile(bytes); } finally { await file.close(); }
        artifacts.push({ ...artifact, path: filename });
      }
      const ready = await callback(request, '/progress', signal, {
        kind: 'evaluation', stage: 'running_harness', occurredAt: new Date().toISOString(),
      });
      await ready.body?.cancel();
      const { callback: _credential, ...job } = request;
      const input = join(work, 'request.json');
      const inputFile = await open(input, 'wx', 0o600);
      try { await inputFile.writeFile(JSON.stringify({ ...job, artifacts })); } finally { await inputFile.close(); }
      try {
        const { stdout } = await execute(config.binary, [input], {
          cwd: work, timeout: request.timeoutSeconds * 1000, signal, maxBuffer: 1024 ** 2,
          env: Object.fromEntries(Object.entries(process.env).filter(([key, value]) => value !== undefined &&
            (key === 'PATH' || key === 'LANG' || key === 'LC_ALL' || key.startsWith('BENCHMARK_RUNNER_')))),
        });
        const raw: unknown = JSON.parse(stdout);
        if (!object(raw) || typeof raw.score !== 'number' || !Number.isFinite(raw.score) || raw.score < 0 || raw.score > 100 ||
            (raw.verdict !== 'pass' && raw.verdict !== 'warn' && raw.verdict !== 'fail') ||
            typeof raw.summary !== 'string' || !raw.summary.length || raw.summary.length > 4096) {
          throw new Error('BENCHMARK_EVALUATOR_RESULT_INVALID');
        }
        return completion({ status: 'completed', rawResult: raw as BenchmarkEvaluationCompletion['rawResult'] });
      } catch (error) {
        if (signal.aborted) throw error;
        return completion({ status: 'failed', error: { code: 'BENCHMARK_EVALUATOR_COMMAND_FAILED',
          message: 'The evaluator command failed or returned an invalid result.', retryable: false } });
      }
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }

  async function processJob(id: string) {
    const state = await load(id);
    const request = state.request;
    if (!request) return;
    try {
      const result = state.completion ?? await score(request);
      if (!state.completion) await persist(path(id), { ...state, completion: result });
      const response = await callback(request, '/complete', shutdown.signal, result);
      const receipt = JSON.parse((await boundedBenchmarkBytes(response, 64 * 1024)).toString('utf8')) as { accepted?: boolean };
      if (receipt.accepted !== true) throw new Error('BENCHMARK_EVALUATOR_COMPLETION_ACK_INVALID');
      await persist(path(id), { digest: state.digest });
    } catch (error) {
      if (shutdown.signal.aborted) return;
      if (error instanceof CallbackError && [401, 403, 404, 409, 410].includes(error.status)) {
        await persist(path(id), { digest: state.digest });
        return;
      }
      throw error;
    }
  }

  function drain() {
    if (active || shutdown.signal.aborted) return;
    const [id] = queue;
    if (!id) return;
    queue.delete(id);
    active = id;
    void processJob(id).then(() => { nextFailureLogAt = 0; }).catch((cause: unknown) => {
      if (shutdown.signal.aborted) return;
      if (Date.now() >= nextFailureLogAt) {
        reporter.capture(new ApplicationError({ code: 'BENCHMARK_EVALUATOR_JOB_RETRYING', category: 'unavailable',
          safeMessage: 'Benchmark scoring will retry.', retryable: true }, { cause }),
        { module: 'benchmark-evaluator', instanceId, requestId: randomUUID(), jobId: id });
        nextFailureLogAt = Date.now() + 10_000;
      }
      deferred.add(id);
      setTimeout(() => {
        deferred.delete(id);
        schedule(id);
      }, 1000).unref();
    }).finally(() => {
      active = undefined;
      drain();
    });
  }

  function schedule(id: string) {
    if (active === id || deferred.has(id) || shutdown.signal.aborted) return;
    queue.add(id);
    drain();
  }

  for (const name of await readdir(config.stateDirectory)) {
    const id = name.endsWith('.json') ? name.slice(0, -5) : '';
    if (benchmarkResourceId.test(id) && (await load(id)).request) schedule(id);
  }
  return {
    validate(raw: unknown) { return validateJob(raw, config.evaluatorKey, platform); },
    async admit(job: BenchmarkScoringEnvelope, digest: string) {
      try {
        await persist(path(job.evaluationId), { digest, request: job }, true);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        const prior = await load(job.evaluationId);
        if (prior.digest !== digest) return false;
        if (!prior.request) return true;
      }
      schedule(job.evaluationId);
      return true;
    },
    stop() { shutdown.abort(); },
  };
}
