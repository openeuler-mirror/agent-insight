import { isEnterpriseEvaluationAgent } from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import { access, lstat, mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { harborTraceFailure, maximumHarborTrialBytes, type HarborCaseResult, type HarborJobInput, type HarborJobProgress, type HarborTraceFailure,
  type HarborJobResult } from '../../../../../packages/core/foundation/device-protocol/benchmark-execution';
import type { BenchmarkExecutionCompletion } from '../../../../../packages/core/evaluation/interfaces/benchmark-service';
import { harborTrialArtifactName } from '../../../../../packages/core/evaluation/interfaces/harbor-benchmark';
import { createBenchmarkChannel } from '../../communication/benchmark-channel';
import { DeviceRequestError, deviceBaseUrl } from '../../communication/device-request';
import { deviceSearchPath } from './environment-probe';
import { harborJobScript } from './harbor-assets';
import { openHarborTraceDelivery, uploadHarborTrace, type HarborTraceFile } from './harbor-trace-delivery';
import { checkHarborVersion, type HarborRuntime } from './harbor-runtime';
import { resolveHarborOpenCodeModel, resolveOpenCodeAgent } from './device-platforms';

const exists = (path: string) => access(path).then(() => true, (error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT') return false;
  throw error;
});

interface HarborJobReporter {
  progress(input: HarborJobProgress, signal: AbortSignal): Promise<void>;
  complete(input: HarborCaseResult<BenchmarkExecutionCompletion>, signal: AbortSignal): Promise<void>;
}

type RuntimeSource = { binary: string; python?: string } | { prepare: (signal: AbortSignal) => Promise<HarborRuntime> };

export async function createHarborJobRunner(configuration: RuntimeSource & { cache: string; script?: string; captureKey?: string; openCode?: string },
  config: Parameters<typeof createBenchmarkChannel>[0]) {
  const { cache, captureKey } = configuration;
  const script = configuration.script ?? await harborJobScript(cache);
  if (!isAbsolute(cache) || !isAbsolute(script) || !await exists(script)) {
    throw new Error('DEVICE_HARBOR_CONFIGURATION_INVALID');
  }
  if ('binary' in configuration) {
    if (!isAbsolute(configuration.binary)) throw new Error('DEVICE_HARBOR_CONFIGURATION_INVALID');
    if (!await checkHarborVersion(configuration.binary)) throw new Error('DEVICE_HARBOR_VERSION_UNSUPPORTED');
  }
  const prepare = 'prepare' in configuration ? configuration.prepare :
    async () => ({ binary: configuration.binary, python: configuration.python ?? 'python3' });
  const project = deviceBaseUrl(config).href.replace(/\/$/, '') + '/v1/projects/' + config.projectId;
  const base = project + '/evaluation/benchmark';
  const channel = createBenchmarkChannel(config);
  const traces = captureKey ? await openHarborTraceDelivery(cache, config, project, captureKey) : undefined;

  async function download(job: HarborJobInput, path: string, signal: AbortSignal) {
    const response = await fetch(base + '/artifacts/' + job.runIds[0] + '/content?view=harbor-job-tasks', {
      headers: { Authorization: 'Bearer ' + job.callbackToken }, signal: AbortSignal.any([signal, AbortSignal.timeout(300_000)]),
      redirect: 'error', cache: 'no-store',
    });
    if (!response.ok) throw new DeviceRequestError(response.status, response.status === 404 ? 'BENCHMARK_NOT_FOUND' : 'DEVICE_HARBOR_BUNDLE_DOWNLOAD_FAILED');
    if (!response.body || Number(response.headers.get('content-length')) !== job.bundle.sizeBytes) throw new Error('DEVICE_HARBOR_BUNDLE_INVALID');
    const digest = createHash('sha256');
    let length = 0;
    const check = new Transform({ transform(chunk: Buffer, _encoding, done) {
      length += chunk.length;
      if (length > job.bundle.sizeBytes) return done(new Error('DEVICE_HARBOR_BUNDLE_INVALID'));
      digest.update(chunk);
      done(null, chunk);
    } });
    const pending = path + '.part';
    await rm(pending, { force: true });
    try {
      await pipeline(Readable.fromWeb(response.body as NodeReadableStream<Uint8Array>), check,
        createWriteStream(pending, { flags: 'wx', mode: 0o600 }), { signal });
      if (length !== job.bundle.sizeBytes || 'sha256:' + digest.digest('hex') !== job.bundle.digest) throw new Error('DEVICE_HARBOR_BUNDLE_INVALID');
      await rename(pending, path);
    } finally {
      await rm(pending, { force: true });
    }
  }

  function start({ python, binary }: HarborRuntime, workspace: string, archive: string, signal: AbortSignal,
    model: Awaited<ReturnType<typeof resolveHarborOpenCodeModel>>, selection: HarborJobInput['selection'], definition?: string) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
      /^(?:HOME|XDG_CONFIG_HOME|XDG_DATA_HOME|XIAOO_CONFIG|JIUWENSWARM_DATA_DIR|EXTENSION_DIRS|TMPDIR|DOCKER_HOST|DOCKER_CONTEXT|DOCKER_CONFIG|HTTP_PROXY|HTTPS_PROXY|NO_PROXY|HARBOR_[A-Z0-9_]+|OPENAI_[A-Z0-9_]+|ANTHROPIC_[A-Z0-9_]+|DEVICE_HARBOR_(?:OPENCODE_CONFIG|XIAOO_CONFIG|MIRRORS)|INSIGHT_HARBOR_[A-Z0-9_]+|AGENT_INSIGHT_(?:HOME|HARBOR_ENTERPRISE_CONFIG|JIUWEN_[A-Z0-9_]+))$/.test(name)));
    env.PATH = deviceSearchPath();
    env.LITELLM_LOCAL_MODEL_COST_MAP = 'True';
    if (model) {
      env.INSIGHT_HARBOR_MODEL_CONFIG = model.config;
      env.INSIGHT_HARBOR_MODEL_API_KEY = model.apiKey;
      env.INSIGHT_HARBOR_MODEL_BASE_URL = model.baseURL;
    }
    if (definition && selection) {
      env.DEVICE_HARBOR_OPENCODE_AGENT = selection.agent;
      env.DEVICE_HARBOR_OPENCODE_AGENT_DEFINITION = definition;
    }
    if (selection?.platform === 'openjiuwen' && selection.agent !== 'jiuwenswarm-enterprise' && isEnterpriseEvaluationAgent(selection.agent)) {
      env.INSIGHT_HARBOR_ENTERPRISE_AGENT = selection.agent;
    }
    if (captureKey) env.DEVICE_HARBOR_TRACE = '1';
    const apiKeyName = env.HARBOR_MODEL_API_KEY_NAME;
    if (apiKeyName && /^[A-Z][A-Z0-9_]{0,63}$/.test(apiKeyName) && !/^(?:DEVICE_|EVALUATION_|AGENT_INSIGHT_|OBS_|PLATFORM_)/.test(apiKeyName)) {
      env[apiKeyName] = process.env[apiKeyName];
    }
    const child = spawn(python, [script, 'execute', archive, workspace, binary, cache], {
      cwd: workspace, env, detached: true, shell: false, stdio: ['ignore', 'ignore', 'inherit'],
    });
    let timer: NodeJS.Timeout | undefined;
    function stop() {
      if (!child.pid || timer) return;
      try { process.kill(-child.pid, 'SIGTERM'); } catch {}
      timer = setTimeout(() => {
        try { process.kill(-child.pid!, 'SIGKILL'); } catch {}
      }, 1000);
      timer.unref();
    }
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    return { stop, finished: new Promise<boolean>(resolve => {
      child.once('error', () => resolve(false));
      child.once('close', code => {
        signal.removeEventListener('abort', stop);
        if (timer) clearTimeout(timer);
        if (child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }
        resolve(code === 0);
      });
    }) };
  }

  async function traceSource(workspace: string, runId: string): Promise<HarborTraceFile | HarborTraceFailure> {
    const directory = join(workspace, 'traces');
    const metadata = join(directory, runId + '.id');
    if (!await exists(metadata)) {
      const status = join(directory, runId + '.status');
      if (await exists(status)) {
        const reason = await readFile(status, 'utf8');
        if (harborTraceFailure(reason)) return reason;
      }
      return 'missing_trace';
    }
    const match = /^([0-9a-f]{32})\.(json|pb)$/.exec(await readFile(metadata, 'utf8'));
    if (!match) return 'conversion_failed';
    const [, traceId, extension] = match;
    return { traceId, path: join(directory, runId + '.' + extension), extension: extension === 'pb' ? 'pb' : 'json' };
  }

  async function traceReceipt(job: HarborJobInput, workspace: string, runId: string, signal: AbortSignal) {
    if (!captureKey) return 'missing_key';
    const receipt = join(workspace, runId + '.trace-receipt');
    if (await exists(receipt)) return (await readFile(receipt, 'utf8')).trim() || undefined;
    const source = await traceSource(workspace, runId).catch(() => 'conversion_failed' as const);
    let trace: string;
    if (typeof source === 'string') trace = source;
    else if (job.deferredTrace && traces) {
      trace = await traces.queue(runId, job.callbackToken, source).then(() => 'queued', () => 'upload_failed');
    } else {
      trace = 'upload_failed';
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          if (await uploadHarborTrace(project, captureKey, runId, source, signal)) trace = source.traceId;
          break;
        } catch {
          signal.throwIfAborted();
        }
      }
    }
    await writeFile(receipt + '.pending', trace, { mode: 0o600 });
    await rename(receipt + '.pending', receipt);
    return trace;
  }

  function reportProgress(job: HarborJobInput, pending: ReadonlySet<string>, reporter: HarborJobReporter, signal: AbortSignal) {
    return reporter.progress({ kind: 'harbor-job', completedTrials: job.runIds.length - pending.size }, signal);
  }

  async function deliver(job: HarborJobInput, workspace: string, pending: Set<string>, reporter: HarborJobReporter, signal: AbortSignal) {
    for (const runId of pending) {
      const path = join(workspace, 'ready', runId + '.json');
      if (!await exists(path)) continue;
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      let bytes: Buffer;
      try {
        const metadata = await handle.stat();
        if (!metadata.isFile() || metadata.size < 1 || metadata.size > maximumHarborTrialBytes) throw new Error('DEVICE_HARBOR_TRIAL_INVALID');
        bytes = await handle.readFile();
      } finally { await handle.close(); }
      const sha256 = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
      const delivery = { runId, callbackToken: job.callbackToken };
      const packet = JSON.parse(bytes.toString('utf8')) as { runId?: string; error?: unknown;
        enterpriseTrace?: { sessionId: string; requestId: string } };
      if (packet.runId !== runId) throw new Error('DEVICE_HARBOR_TRIAL_INVALID');
      const receipt = await channel.upload(delivery, { name: harborTrialArtifactName, mediaType: 'application/json', sha256, bytes }, signal);
      const error = typeof packet.error === 'string'
        ? { code: 'HARBOR_TRIAL_FAILED', message: 'The Harbor Trial did not produce a valid result. See the submitted Trial packet.' } : undefined;
      const reference = packet.enterpriseTrace;
      const trace = reference ? undefined : (job.selection && job.selection.platform !== 'opencode' && isEnterpriseEvaluationAgent(job.selection.agent))
        ? 'missing_trace' : await traceReceipt(job, workspace, runId, signal);
      const runFacts: BenchmarkExecutionCompletion['runFacts'] = reference
        ? { jiuwenSessionId: reference.sessionId, jiuwenRequestId: reference.requestId }
        : harborTraceFailure(trace) || trace === 'queued' ? { harborTraceStatus: trace } : trace ? { traceId: trace } : {};
      const completion: BenchmarkExecutionCompletion = { kind: 'execution', status: error ? 'failed' : 'succeeded',
        artifacts: [receipt], runFacts, cleanup: {}, ...(error && { error }) };
      await reporter.complete({ kind: 'harbor-case', runId, completion }, signal);
      await writeFile(join(workspace, runId + '.received'), '', { mode: 0o600 });
      pending.delete(runId);
      await reportProgress(job, pending, reporter, signal);
    }
  }

  async function run(job: HarborJobInput, directory: string, reporter: HarborJobReporter, outer?: AbortSignal): Promise<HarborJobResult> {
    const workspace = resolve(directory);
    await mkdir(workspace, { recursive: true, mode: 0o700 });
    const info = await lstat(workspace);
    if (!info.isDirectory() || (info.mode & 0o077)) throw new Error('DEVICE_HARBOR_WORKSPACE_INVALID');
    const pending = new Set(job.runIds);
    for (const id of pending) if (await exists(join(workspace, id + '.received'))) pending.delete(id);
    const signal = outer ?? new AbortController().signal;
    const knownRuns = new Set(job.runIds);
    let announced = new Set<string>();
    async function reportStarted(force = false) {
      const entries = await readdir(join(workspace, 'trial-started')).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      const next = new Set([...announced, ...entries.filter(id => knownRuns.has(id))]);
      if (!force && next.size === announced.size) return;
      await reporter.progress({ kind: 'harbor-job', completedTrials: job.runIds.length - pending.size, startedRunIds: [...next] }, signal);
      announced = next;
    }
    const started = join(workspace, 'started');
    const finished = join(workspace, 'finished');
    let running: ReturnType<typeof start> | undefined;
    const deadline = new AbortController();
    let timeout: NodeJS.Timeout | undefined;
    function enforceDeadline(at: number) {
      const remaining = at - Date.now();
      if (remaining <= 0) deadline.abort();
      else timeout = setTimeout(() => enforceDeadline(at), Math.min(remaining, 2 ** 31 - 1)).unref();
    }
    try {
      if (!await exists(started)) {
        let runtime: HarborRuntime;
        let model: Awaited<ReturnType<typeof resolveHarborOpenCodeModel>>;
        let definition: string | undefined;
        try {
          runtime = await prepare(signal);
          const selection = job.selection;
          if (selection && (selection.platform === 'opencode' || selection.agent === 'opencode')) {
            if (selection.agent !== 'opencode' && !selection.agent.startsWith('opencode-host.')) {
              definition = await resolveOpenCodeAgent(configuration.openCode, selection.agent, signal);
            }
            if (configuration.openCode && !selection.agent.startsWith('opencode-host.')) {
              model = await resolveHarborOpenCodeModel(configuration.openCode, selection.model, signal);
            }
          }
        } catch (error) {
          signal.throwIfAborted();
          const code = error instanceof Error && /^(?:DEVICE_HARBOR_[A-Z0-9_]+|DEVICE_OPENCODE_AGENT_UNAVAILABLE)$/.test(error.message)
            ? error.message : 'DEVICE_HARBOR_PREPARATION_FAILED';
          process.stderr.write(code + '\n');
          return { kind: 'harbor-job', status: 'failed', issue: code };
        }
        const archive = join(workspace, 'job.zip');
        await download(job, archive, signal);
        const mark = await open(started, 'wx', 0o600);
        try { await mark.sync(); } finally { await mark.close(); }
        const directoryHandle = await open(workspace, 'r');
        try { await directoryHandle.sync(); } finally { await directoryHandle.close(); }
        enforceDeadline(Date.now() + job.timeoutSeconds * 1000);
        running = start(runtime, workspace, archive, AbortSignal.any([signal, deadline.signal]), model, job.selection, definition);
      }
      await reportStarted(true);
      let outcome: 'failed' | 'succeeded' | undefined = await exists(finished)
        ? (await readFile(finished, 'utf8') === 'failed' ? 'failed' : 'succeeded') : undefined;
      if (running) {
        for (;;) {
          signal.throwIfAborted();
          const exit = await Promise.race([running.finished, delay(250, undefined, { signal })]);
          if (exit !== undefined) {
            signal.throwIfAborted();
            outcome = exit ? 'succeeded' : 'failed';
            await writeFile(finished, outcome, { mode: 0o600 });
            break;
          }
          try {
            await reportStarted();
            await deliver(job, workspace, pending, reporter, signal);
          } catch (error) {
            signal.throwIfAborted();
            if (!(error instanceof TypeError) &&
                !(error instanceof DOMException && error.name === 'TimeoutError') &&
                !(error instanceof DeviceRequestError && (error.status >= 500 || error.status === 408 || error.status === 429))) throw error;
            await Promise.race([running.finished, delay(1000, undefined, { signal })]);
          }
        }
      }
      await reportStarted();
      await deliver(job, workspace, pending, reporter, signal);
      return { kind: 'harbor-job', status: !pending.size ? outcome ?? 'succeeded' : outcome === 'failed' ? 'failed' : 'interrupted' };
    } finally {
      if (timeout) clearTimeout(timeout);
      running?.stop();
      await running?.finished;
    }
  }
  return Object.assign(run, { deliverTraces: traces?.work });
}
