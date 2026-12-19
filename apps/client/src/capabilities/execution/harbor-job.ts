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
import { deviceSearchPath, probeCommand } from './environment-probe';
import { harborJobScript } from './harbor-assets';
import { openHarborTraceDelivery, uploadHarborTrace, type HarborTraceFile } from './harbor-trace-delivery';
import { checkHarborVersion, type HarborRuntime } from './harbor-runtime';
import { resolveHarborJiuwenModel, resolveMountedHarborOpenCode } from './device-platforms';
import { enterpriseTraceToken, prepareHarborEnterprise } from './harbor-enterprise';

type HarborModel = Awaited<ReturnType<typeof resolveMountedHarborOpenCode>>['connection'] | undefined;

const exists = (path: string) => access(path).then(() => true, (error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT') return false;
  throw error;
});
const maxConcurrentTrialDeliveries = 4;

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
  let trialDeliveries = 0;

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
    model: HarborModel, selection: HarborJobInput['selection'],
    mounted?: NonNullable<Awaited<ReturnType<typeof resolveMountedHarborOpenCode>>>) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
      /^(?:HOME|XDG_CONFIG_HOME|XDG_DATA_HOME|XIAOO_CONFIG|XIAOO_MCP_CONFIG|JIUWENSWARM_DATA_DIR|EXTENSION_DIRS|TMPDIR|DOCKER_HOST|DOCKER_CONTEXT|DOCKER_DEFAULT_PLATFORM|DOCKER_CONFIG|HTTP_PROXY|HTTPS_PROXY|NO_PROXY|HARBOR_[A-Z0-9_]+|OPENAI_[A-Z0-9_]+|ANTHROPIC_[A-Z0-9_]+|DEVICE_HARBOR_(?:OPENCODE_CONFIG|XIAOO_CONFIG|MIRRORS)|INSIGHT_HARBOR_[A-Z0-9_]+|AGENT_INSIGHT_(?:HOME|HARBOR_ENTERPRISE_CONFIG|JIUWEN_[A-Z0-9_]+))$/.test(name)));
    env.PATH = deviceSearchPath();
    env.LITELLM_LOCAL_MODEL_COST_MAP = 'True';
    if (model) {
      env.INSIGHT_HARBOR_MODEL_CONFIG = model.config;
      env.INSIGHT_HARBOR_MODEL_API_KEY = model.apiKey;
      env.INSIGHT_HARBOR_MODEL_BASE_URL = model.baseURL;
    }
    if (mounted) {
      env.DEVICE_HARBOR_OPENCODE_CONFIG = join(workspace, 'opencode-client.json');
      env.DEVICE_HARBOR_OPENCODE_AGENT = mounted.adapter.agent;
      env.INSIGHT_HARBOR_OPENCODE = JSON.stringify(mounted.adapter);
      for (const match of JSON.stringify([mounted.adapter, mounted.descriptor.profile, model?.config]).matchAll(/\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
        const name = match[1];
        if (!/^(?:PATH$|HOME$|XDG_|OPENCODE_|AGENT_INSIGHT_|INSIGHT_|DEVICE_|API_(?:HOST|PORT|INSTANCE_ID)$|WORKER_|STORAGE_|LOG_|OBSERVATION_|EVALUATION_|PLATFORM_)/.test(name)) env[name] = process.env[name];
      }
    }
    delete env.INSIGHT_HARBOR_TRACE_TOKEN;
    if (selection?.platform === 'openjiuwen' && isEnterpriseEvaluationAgent(selection.agent)) {
      if (selection.agent !== 'jiuwenswarm-enterprise') env.INSIGHT_HARBOR_ENTERPRISE_AGENT = selection.agent;
      const token = enterpriseTraceToken(config, captureKey);
      if (token) env.INSIGHT_HARBOR_TRACE_TOKEN = token;
    }
    if (captureKey) env.DEVICE_HARBOR_TRACE = '1';
    const apiKeyName = env.HARBOR_MODEL_API_KEY_NAME;
    if (apiKeyName && /^[A-Z][A-Z0-9_]{0,63}$/.test(apiKeyName) && !/^(?:DEVICE_|EVALUATION_|AGENT_INSIGHT_|API_(?:HOST|PORT|INSTANCE_ID)$|WORKER_|STORAGE_|LOG_|OBSERVATION_|PLATFORM_)/.test(apiKeyName)) {
      env[apiKeyName] = process.env[apiKeyName];
    }
    const child = spawn(python, [script, 'execute', archive, workspace, binary, cache], {
      cwd: workspace, env, detached: true, shell: false, stdio: ['ignore', 'ignore', 'inherit'],
    });
    let timer: NodeJS.Timeout | undefined;
    let closed = false;
    function stop() {
      if (closed || !child.pid || timer) return;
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
        closed = true;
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

  async function markerTime(workspace: string, directory: 'trial-started' | 'scoring-started', runId: string) {
    const marker = await lstat(join(workspace, directory, runId)).catch(() => undefined);
    if (marker?.isFile()) return Math.trunc(marker.mtimeMs);
  }

  async function deliver(job: HarborJobInput, workspace: string, runId: string, reporter: HarborJobReporter, signal: AbortSignal) {
      const path = join(workspace, 'ready', runId + '.json');
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      let bytes: Buffer;
      try {
        const metadata = await handle.stat();
        if (!metadata.isFile() || metadata.size < 1 || metadata.size > maximumHarborTrialBytes) throw new Error('DEVICE_HARBOR_TRIAL_INVALID');
        bytes = await handle.readFile();
      } finally { await handle.close(); }
      const sha256 = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
      const delivery = { runId, callbackToken: job.callbackToken };
      const packet = JSON.parse(bytes.toString('utf8')) as { runId?: string; error?: unknown; errorCode?: unknown;
        enterpriseTrace?: { sessionId: string; requestId: string } };
      if (packet.runId !== runId) throw new Error('DEVICE_HARBOR_TRIAL_INVALID');
      const receipt = await channel.upload(delivery, { name: harborTrialArtifactName, mediaType: 'application/json', sha256, bytes }, signal);
      const error = typeof packet.error === 'string'
        ? { code: typeof packet.errorCode === 'string' && /^[A-Z][A-Z0-9_]{1,79}$/.test(packet.errorCode) ? packet.errorCode : 'HARBOR_TRIAL_FAILED',
          message: packet.error.trim().slice(0, 512) || 'The Harbor Trial did not produce a valid result.' } : undefined;
      const reference = packet.enterpriseTrace;
      const trace = reference ? undefined : (job.selection && job.selection.platform !== 'opencode' && isEnterpriseEvaluationAgent(job.selection.agent))
        ? 'missing_trace' : await traceReceipt(job, workspace, runId, signal);
      const runFacts: BenchmarkExecutionCompletion['runFacts'] = reference
        ? { jiuwenSessionId: reference.sessionId, jiuwenRequestId: reference.requestId }
        : harborTraceFailure(trace) || trace === 'queued' ? { harborTraceStatus: trace } : trace ? { traceId: trace } : {};
      const [startedAt, scoringStartedAt] = await Promise.all([
        markerTime(workspace, 'trial-started', runId), markerTime(workspace, 'scoring-started', runId),
      ]);
      if (startedAt && startedAt > 0) runFacts.harborTrialStartedAt = startedAt;
      if (scoringStartedAt && scoringStartedAt > 0) runFacts.harborScoringStartedAt = scoringStartedAt;
      const completion: BenchmarkExecutionCompletion = { kind: 'execution', status: error ? 'failed' : 'succeeded',
        artifacts: [receipt], runFacts, cleanup: {}, ...(error && { error }) };
      await reporter.complete({ kind: 'harbor-case', runId, completion }, signal);
      await writeFile(join(workspace, runId + '.received'), '', { mode: 0o600 });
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
    const announced = new Set<string>();
    const announcedScoring = new Set<string>();
    const sending = new Map<string, Promise<void>>();
    const retryAfter = new Map<string, number>();
    const rejected = new Map<string, unknown>();
    const fenced = new Set<string>();
    const rejectedDirectory = workspace + '.rejected-trials';
    for (const id of pending) if (await exists(join(rejectedDirectory, id + '.json'))) fenced.add(id);
    const progressStop = new AbortController();
    const progressSignal = AbortSignal.any([signal, progressStop.signal]);
    let progressTask: Promise<void> | undefined;
    let scoringProgressTask: Promise<void> | undefined;
    let progressUnavailable = false;
    let scoringProgressUnavailable = false;
    let sendInitialProgress = true;
    let reportedRemaining = pending.size;
    function retryable(error: unknown) {
      return error instanceof TypeError || error instanceof DOMException && error.name === 'TimeoutError' ||
        error instanceof DeviceRequestError && (error.status >= 500 || error.status === 408 || error.status === 429);
    }
    async function startReady() {
      let waiting = false;
      for (const runId of pending) {
        if (sending.has(runId) || rejected.has(runId) || fenced.has(runId)) continue;
        if (!await exists(join(workspace, 'ready', runId + '.json'))) {
          retryAfter.delete(runId);
          continue;
        }
        if (trialDeliveries >= maxConcurrentTrialDeliveries) return true;
        if ((retryAfter.get(runId) ?? 0) > Date.now()) {
          waiting = true;
          continue;
        }
        trialDeliveries++;
        const attempt = deliver(job, workspace, runId, reporter, signal).then(() => {
          pending.delete(runId);
          retryAfter.delete(runId);
        }, async error => {
          if (retryable(error)) {
            retryAfter.set(runId, Date.now() + 1000);
          } else {
            retryAfter.delete(runId);
            if (error instanceof DeviceRequestError &&
                ['BENCHMARK_CALLBACK_FORBIDDEN', 'BENCHMARK_CALLBACK_UNAUTHENTICATED', 'HARBOR_CASE_STALE',
                  'BENCHMARK_DEVICE_ATTEMPT_STALE'].includes(error.code)) {
              await mkdir(rejectedDirectory, { recursive: true, mode: 0o700 });
              const directory = await lstat(rejectedDirectory);
              if (!directory.isDirectory() || (directory.mode & 0o077)) throw error;
              await rename(join(workspace, 'ready', runId + '.json'), join(rejectedDirectory, runId + '.json'));
              fenced.add(runId);
            } else {
              rejected.set(runId, error);
            }
          }
        }).catch(error => { rejected.set(runId, error); }).finally(() => {
          trialDeliveries--;
          sending.delete(runId);
        });
        sending.set(runId, attempt);
      }
      return waiting;
    }
    async function unreportedMarkers(directory: 'trial-started' | 'scoring-started', reported: ReadonlySet<string>) {
      const entries = await readdir(join(workspace, directory)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      return entries.filter(id => knownRuns.has(id) && !reported.has(id));
    }
    async function reportStarted(force = false) {
      const fresh = await unreportedMarkers('trial-started', announced);
      if (!fresh.length && force) {
        await reporter.progress({ kind: 'harbor-job', completedTrials: job.runIds.length - pending.size, startedRunIds: [] }, progressSignal);
      }
      // Bound frame size and only acknowledge markers after the server accepts the batch.
      for (let offset = 0; offset < fresh.length; offset += 100) {
        const startedRunIds = fresh.slice(offset, offset + 100);
        const times = await Promise.all(startedRunIds.map(async id => [id, await markerTime(workspace, 'trial-started', id)] as const));
        await reporter.progress({ kind: 'harbor-job', completedTrials: job.runIds.length - pending.size,
          startedRunIds, startedAtByRunId: Object.fromEntries(times.flatMap(([id, time]) => time && time > 0 ? [[id, time] as const] : [])),
        }, progressSignal);
        for (const id of startedRunIds) announced.add(id);
      }
    }
    async function reportScoringStarted() {
      const fresh = await unreportedMarkers('scoring-started', announcedScoring);
      for (let offset = 0; offset < fresh.length; offset += 100) {
        const batch = fresh.slice(offset, offset + 100);
        const times = await Promise.all(batch.map(async id => [id, await markerTime(workspace, 'scoring-started', id)] as const));
        const valid = times.flatMap(([id, time]) => time && time > 0 ? [[id, time] as const] : []);
        if (!valid.length) continue;
        await reporter.progress({ kind: 'harbor-job', completedTrials: job.runIds.length - pending.size,
          scoringStartedAtByRunId: Object.fromEntries(valid),
        }, progressSignal);
        for (const [id] of valid) announcedScoring.add(id);
      }
    }
    function startProgress() {
      if (progressTask || progressUnavailable || progressSignal.aborted) return;
      progressTask = reportStarted(sendInitialProgress).then(async () => {
        sendInitialProgress = false;
        const remaining = pending.size;
        if (remaining !== reportedRemaining) {
          await reporter.progress({ kind: 'harbor-job', completedTrials: job.runIds.length - remaining }, progressSignal);
          reportedRemaining = remaining;
        }
      }).catch(error => {
        if (!retryable(error)) progressUnavailable = true;
      }).finally(() => { progressTask = undefined; });
    }
    function startScoringProgress() {
      if (sendInitialProgress || scoringProgressTask || scoringProgressUnavailable || progressSignal.aborted) return;
      scoringProgressTask = reportScoringStarted().catch(error => {
        if (!retryable(error)) scoringProgressUnavailable = true;
      }).finally(() => { scoringProgressTask = undefined; });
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
        let model: HarborModel;
        let mounted: Awaited<ReturnType<typeof resolveMountedHarborOpenCode>> | undefined;
        try {
          const selection = job.selection;
          if (job.reliability && (!selection || (selection.platform === 'opencode'
            ? selection.agent === 'opencode'
            : selection.platform === 'xiaoo'
              ? selection.agent !== 'xiaoo'
              : selection.platform === 'openjiuwen'
                ? selection.agent !== 'jiuwenswarm' && !isEnterpriseEvaluationAgent(selection.agent)
                : true))) {
            throw new Error('DEVICE_HARBOR_RELIABILITY_AGENT_UNSUPPORTED');
          }
          if (selection?.platform === 'opencode' && selection.agent === 'opencode') {
            throw new Error('DEVICE_HARBOR_OPENCODE_AGENT_UNAVAILABLE');
          }
          runtime = await prepare(signal);
          if (selection?.platform === 'openjiuwen' && selection.agent === 'jiuwenswarm') {
            model = await resolveHarborJiuwenModel(selection.model, signal);
          } else if (selection?.platform === 'opencode') {
            mounted = await resolveMountedHarborOpenCode(configuration.openCode, selection.agent.replace(/^opencode-host\./, ''), selection.model, signal);
            model = mounted.connection;
          } else if (selection?.agent === 'xiaoo') {
            const output = await probeCommand(runtime.python, [script, 'xiaoo-model-env', '--', selection.model], { signal });
            if (!output) throw new Error('DEVICE_HARBOR_AGENT_CONFIGURATION_UNAVAILABLE');
            model = JSON.parse(output) as NonNullable<typeof model>;
          } else if (selection?.platform === 'openjiuwen' && isEnterpriseEvaluationAgent(selection.agent)) {
            await prepareHarborEnterprise(runtime.python, script, selection.agent, signal);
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
        if (mounted) await writeFile(join(workspace, 'opencode-client.json'), JSON.stringify(mounted.descriptor), { mode: 0o600 });
        const mark = await open(started, 'wx', 0o600);
        try { await mark.sync(); } finally { await mark.close(); }
        const directoryHandle = await open(workspace, 'r');
        try { await directoryHandle.sync(); } finally { await directoryHandle.close(); }
        enforceDeadline(Date.now() + job.timeoutSeconds * 1000);
        running = start(runtime, workspace, archive, AbortSignal.any([signal, deadline.signal]), model, job.selection, mounted);
      }
      startProgress();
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
          await startReady();
          startProgress();
          startScoringProgress();
        }
      }
      // Finished Trials stay in the spool until their receipts are acknowledged.
      // Only a missing result can require the platform to recover an interrupted Case.
      for (;;) {
        signal.throwIfAborted();
        startProgress();
        startScoringProgress();
        const waiting = await startReady();
        if (waiting) await delay(250, undefined, { signal });
        else if (sending.size) await Promise.race(sending.values());
        else break;
      }
      signal.throwIfAborted();
      if (rejected.size) throw rejected.values().next().value;
      if (outcome === 'failed' && job.selection?.agent === 'jiuwenswarm' && await exists(join(workspace, 'jiuwen-runtime-failed'))) {
        return { kind: 'harbor-job', status: 'failed', issue: 'DEVICE_HARBOR_JIUWEN_RUNTIME_PREPARATION_FAILED' };
      }
      return { kind: 'harbor-job', status: pending.size === fenced.size ? outcome ?? 'succeeded' : outcome === 'failed' ? 'failed' : 'interrupted' };
    } finally {
      progressStop.abort();
      if (timeout) clearTimeout(timeout);
      running?.stop();
      await running?.finished;
      await Promise.all(sending.values());
      await Promise.all([progressTask, scoringProgressTask]);
    }
  }
  return Object.assign(run, { deliverTraces: traces?.work });
}
