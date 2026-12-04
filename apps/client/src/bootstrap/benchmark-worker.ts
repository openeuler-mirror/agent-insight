import { lstat, mkdir, rm } from 'node:fs/promises';
import type { BenchmarkExecutionCompletion } from '../../../../packages/core/evaluation/interfaces/benchmark-service';
import type { BenchmarkDeviceDelivery } from '../../../../packages/core/foundation/device-protocol/benchmark-execution';
import type { BenchmarkChannel } from '../communication/benchmark-channel';
import { openDeviceSpool } from '../communication/device-spool';
import { DeviceRequestError } from '../communication/device-request';
import { benchmarkLocalFailure, readBenchmarkArtifact, type BenchmarkLocalResult, type createBenchmarkRunner } from '../handlers/benchmark-execution';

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

export function createBenchmarkWorker(
  spool: Awaited<ReturnType<typeof openBenchmarkSpool>>, channel: BenchmarkChannel,
  run: Awaited<ReturnType<typeof createBenchmarkRunner>>,
  onRejected?: (code: string) => void,
) {
  async function collect(record: StoredBenchmark, workspace: string, signal?: AbortSignal) {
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

  async function prepareCompletion(record: StoredBenchmark, workspace: string, signal?: AbortSignal) {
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

  async function process(record: StoredBenchmark, signal?: AbortSignal) {
    const { command } = record;
    const workspace = spool.workspace(command.runId);
    try {
      const prepared = record.completion ?? await prepareCompletion(await collect(record, workspace, signal), workspace, signal);
      await channel.complete(command, prepared, signal);
      await spool.remove(command.runId);
    } catch (error) {
      if (!(error instanceof DeviceRequestError) ||
          !((error.status === 409 && error.code === 'BENCHMARK_CALLBACK_CONFLICT') ||
            (error.status === 404 && error.code === 'BENCHMARK_NOT_FOUND'))) throw error;
      await spool.archive(command.runId);
      onRejected?.(error.code);
    }
  }

  return {
    async work(signal?: AbortSignal) {
      signal?.throwIfAborted();
      const [stored] = await spool.pending();
      if (stored) {
        await process(stored, signal);
        return true;
      }
      const [command] = await channel.poll(signal);
      if (!command) return false;
      const record = { command: { ...command, messageId: command.runId } };
      await spool.save(record);
      await process(record, signal);
      return true;
    },
  };
}
