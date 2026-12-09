import { createHash } from 'node:crypto';
import { lstat, mkdir, rm } from 'node:fs/promises';
import type { BenchmarkCallbackProgress, BenchmarkExecutionCompletion } from '../../../../packages/core/evaluation/interfaces/benchmark-service';
import type { BenchmarkDeviceDelivery, HarborPreparationInput, HarborPreparationResult } from '../../../../packages/core/foundation/device-protocol/benchmark-execution';
import type { DeviceSocketCommand, DeviceSocketState } from '../../../../packages/core/foundation/device-protocol/schemas/socket';
import { createBenchmarkChannel, parseBenchmarkDelivery, parseHarborJob, type BenchmarkChannel } from '../communication/benchmark-channel';
import { openDeviceSpool } from '../communication/device-spool';
import { DeviceRequestError } from '../communication/device-request';
import { retryDeviceSocketReceipt, type DeviceCommandSocket } from '../communication/evaluation-websocket';
import { benchmarkLocalFailure, readBenchmarkArtifact, type BenchmarkLocalResult, type createBenchmarkRunner } from '../handlers/benchmark-execution';
import type { DeviceCommandHandler } from './device-command-worker';
import type { createHarborJobRunner } from '../capabilities/execution/harbor-job';

type ArtifactReceipt = BenchmarkExecutionCompletion['artifacts'][number];

export interface StoredBenchmark {
  command: BenchmarkDeviceDelivery & { messageId: string };
  started?: boolean;
  local?: BenchmarkLocalResult;
  uploading?: boolean;
  receipts?: ArtifactReceipt[];
  completion?: BenchmarkExecutionCompletion;
}

export function openBenchmarkSpool(root: string, scope: string) {
  return openDeviceSpool<StoredBenchmark>(root, scope);
}

export function benchmarkSpoolScope(config: { url: string; projectId: string; clientId: string }) {
  return createHash('sha256').update(JSON.stringify(['benchmark', new URL(config.url).href.replace(/\/$/, ''),
    config.projectId, config.clientId])).digest('hex');
}

type BenchmarkSpool = Awaited<ReturnType<typeof openBenchmarkSpool>>;
type Run = Awaited<ReturnType<typeof createBenchmarkRunner>>;
type Transfers = {
  progress(command: BenchmarkDeviceDelivery, stage: Extract<BenchmarkCallbackProgress, { kind: 'execution' }>['stage'], signal?: AbortSignal): Promise<void>;
  upload: BenchmarkChannel['upload'];
};
export const benchmarkExecutionCapability = { type: 'benchmark.execute', version: '1' } as const;

function benchmarkFence(error: DeviceRequestError) {
  return error.status === 409 && error.code === 'BENCHMARK_CALLBACK_CONFLICT' ||
    error.status === 404 && error.code === 'BENCHMARK_NOT_FOUND';
}

function persistedBenchmarkExecution(spool: BenchmarkSpool, run: Run) {
  async function collect(record: StoredBenchmark, workspace: string, channel: Transfers, signal?: AbortSignal) {
    if (!record.local) {
      let local: BenchmarkLocalResult;
      if (record.started) {
        local = benchmarkLocalFailure('DEVICE_BENCHMARK_RUN_INTERRUPTED');
      } else {
        await channel.progress(record.command, 'preparing', signal);
        await channel.progress(record.command, 'agent_running', signal);
        await mkdir(workspace, { recursive: true, mode: 0o700 });
        const workDirectory = await lstat(workspace);
        if (!workDirectory.isDirectory() || (workDirectory.mode & 0o077)) {
          throw new Error('DEVICE_BENCHMARK_WORKSPACE_INVALID');
        }
        await spool.save({ ...record, started: true });
        // A durable start marker avoids executing a job again after an uncertain local interruption.
        const { messageId: _messageId, callbackToken: _callbackToken, ...task } = record.command;
        local = await run(task, workspace, signal);
      }
      record = { ...record, local };
      await spool.save(record);
    }
    return record;
  }

  async function prepareCompletion(record: StoredBenchmark, workspace: string, channel: Transfers, signal?: AbortSignal) {
    let local = record.local!;
    if (!record.uploading && local.status === 'succeeded') {
      await channel.progress(record.command, 'collecting', signal);
      await channel.progress(record.command, 'uploading', signal);
      record = { ...record, uploading: true };
      await spool.save(record);
    }
    const receipts = [...(record.receipts ?? [])];
    for (const artifact of local.artifacts) {
      if (receipts.some(receipt => receipt.name === artifact.name && receipt.sha256 === artifact.sha256)) continue;
      const file = await readBenchmarkArtifact(workspace, artifact).catch(() => undefined);
      if (!file) {
        local = benchmarkLocalFailure('DEVICE_BENCHMARK_ARTIFACT_INVALID', local.facts.elapsedSeconds);
        record = { ...record, local };
        await spool.save(record);
        break;
      }
      receipts.push(await channel.upload(record.command, file, signal));
      record = { ...record, receipts: [...receipts] };
      await spool.save(record);
    }
    if (local.status === 'succeeded') await channel.progress(record.command, 'cleaning', signal);
    const workspaceRemoved = await rm(workspace, { recursive: true, force: true }).then(() => true, () => false);
    const completion: BenchmarkExecutionCompletion = {
      kind: 'execution', status: local.status, artifacts: receipts, runFacts: { ...local.facts },
      cleanup: { workspaceRemoved }, ...(local.status === 'failed' && { error: local.error }),
    };
    await spool.save({ ...record, completion });
    return completion;
  }

  return async (record: StoredBenchmark, channel: Transfers, signal?: AbortSignal) => {
    if (record.completion) return record.completion;
    const workspace = spool.workspace(record.command.runId);
    return prepareCompletion(await collect(record, workspace, channel, signal), workspace, channel, signal);
  };
}

async function reportHarborFrame(send: () => Promise<DeviceSocketState>, signal: AbortSignal) {
  if (await retryDeviceSocketReceipt(send, signal) !== 'received') throw new DeviceRequestError(409, 'BENCHMARK_DEVICE_ATTEMPT_STALE');
}

export function createBenchmarkCommandHandler(
  spool: BenchmarkSpool, socket: Pick<DeviceCommandSocket, 'progress' | 'upload'>, config: Parameters<typeof createBenchmarkChannel>[0], run?: Run,
  harbor?: Awaited<ReturnType<typeof createHarborJobRunner>>,
  checkHarbor?: (input: HarborPreparationInput, signal: AbortSignal) => Promise<HarborPreparationResult>,
): DeviceCommandHandler {
  const prepare = run && persistedBenchmarkExecution(spool, run);
  const { upload } = createBenchmarkChannel(config);
  async function execute(command: DeviceSocketCommand, signal?: AbortSignal) {
    const input = command.input as Partial<HarborPreparationInput> | null;
    if (input?.kind === 'harbor-prepare' && typeof input.agent === 'string' && typeof input.model === 'string' && typeof input.platform === 'string') {
      return checkHarbor ? checkHarbor(input as HarborPreparationInput, signal ?? new AbortController().signal)
        : { kind: 'harbor-prepare', issue: 'DEVICE_HARBOR_PREPARATION_UNAVAILABLE' };
    }
    const job = parseHarborJob(command.input, command.messageId);
    if (job) return harbor ? harbor(job, spool.workspace(command.messageId), {
      progress: (progress, requestSignal) => reportHarborFrame(() => socket.progress(command, progress, requestSignal), requestSignal),
      complete: (result, requestSignal) => reportHarborFrame(() => socket.upload(command, result, requestSignal), requestSignal),
    }, signal) : { kind: 'harbor-job', status: 'failed' };
    if (!prepare) return failureCompletion('DEVICE_BENCHMARK_COMMAND_INVALID');
    let delivery: BenchmarkDeviceDelivery;
    try {
      delivery = parseBenchmarkDelivery(command.input);
      if (delivery.runId !== command.messageId) throw new Error('DEVICE_BENCHMARK_COMMAND_INVALID');
    } catch {
      return failureCompletion('DEVICE_BENCHMARK_COMMAND_INVALID');
    }
    const existing = await spool.read(command.messageId);
    const stored = { ...delivery, messageId: command.messageId };
    if (existing && JSON.stringify(existing.command) !== JSON.stringify(stored)) {
      throw new DeviceRequestError(409, 'BENCHMARK_CALLBACK_CONFLICT');
    }
    const record = existing ?? { command: stored };
    if (!existing) await spool.save(record);
    return prepare(record, {
      async progress(_delivery, stage, progressSignal) {
        if (await socket.progress(command, { kind: 'execution', stage, occurredAt: new Date().toISOString() }, progressSignal) !== 'received') {
          throw new DeviceRequestError(409, 'BENCHMARK_CALLBACK_CONFLICT');
        }
      },
      upload,
    }, signal);
  }
  return {
    capability: { ...benchmarkExecutionCapability, ...(harbor && { inventory: { harborJob: true } }) },
    execute,
    resume: execute,
    async cancelled(command) {
      if (parseHarborJob(command.input, command.messageId)) {
        await rm(spool.workspace(command.messageId), { recursive: true, force: true });
        return { kind: 'harbor-job', status: 'cancelled' };
      }
      const record = await spool.read(command.messageId);
      const workspaceRemoved = await rm(spool.workspace(command.messageId), { recursive: true, force: true }).then(() => true, () => false);
      return failureCompletion('DEVICE_BENCHMARK_RUN_INTERRUPTED', workspaceRemoved, record?.receipts, record?.local?.facts.elapsedSeconds);
    },
    async settled(command) {
      if (parseHarborJob(command.input, command.messageId)) {
        await rm(spool.workspace(command.messageId), { recursive: true, force: true });
        return;
      }
      const record = await spool.read(command.messageId);
      if (!record) return;
      await rm(spool.workspace(command.messageId), { recursive: true, force: true });
      await spool.remove(command.messageId);
    },
    async fenced(command, error) {
      if (!benchmarkFence(error)) return false;
      if (await spool.read(command.messageId)) await spool.archive(command.messageId);
      return true;
    },
  };
}

function failureCompletion(code: string, workspaceRemoved = false, artifacts: ArtifactReceipt[] = [], elapsedSeconds = 0): BenchmarkExecutionCompletion {
  const local = benchmarkLocalFailure(code, elapsedSeconds);
  return { kind: 'execution', status: 'failed', artifacts, runFacts: { ...local.facts }, cleanup: { workspaceRemoved }, error: local.error };
}
