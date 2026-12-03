import { randomUUID } from 'node:crypto';
import type { DeviceEvaluationCommand, DeviceEvaluationResult } from '../../../../packages/core/foundation/device-protocol/evaluation-execution';
import { DeviceRequestError, type EvaluationChannel } from '../communication/evaluation-channel';
import type { EvaluationSpool, StoredEvaluation } from '../communication/evaluation-spool';

type Execute = (command: DeviceEvaluationCommand, signal?: AbortSignal) => Promise<DeviceEvaluationResult>;

function failed(command: DeviceEvaluationCommand, code: string, message: string): DeviceEvaluationResult {
  return { messageId: command.messageId, attempt: command.attempt, outcome: 'failed', error: {
    code, message, error_id: randomUUID(), request_id: randomUUID(), retryable: false,
  } };
}

export function createEvaluationWorker(spool: EvaluationSpool, channel: EvaluationChannel, execute: Execute) {
  async function process(record: StoredEvaluation, signal?: AbortSignal): Promise<boolean> {
    signal?.throwIfAborted();
    try {
      const acknowledged = await channel.ack(record.command, signal);
      if (acknowledged === 'processed' || acknowledged === 'failed') {
        await spool.remove(record.command.messageId);
        return true;
      }
      let result = record.result;
      if (!result) {
        if (record.started) {
          result = failed(record.command, 'DEVICE_EVALUATION_INTERRUPTED', '设备执行中断，无法确认工具调用的结果。');
        } else {
          await spool.save({ ...record, started: true });
          result = await execute(record.command, signal);
        }
        await spool.save({ ...record, started: true, result });
      }
      try {
        await channel.upload(result, signal);
      } catch (error) {
        if (result.outcome !== 'processed' || !(error instanceof DeviceRequestError) ||
            ![400, 413, 422].includes(error.status)) throw error;
        const rejected = failed(record.command, error.code, '平台拒绝了设备提交的 Trace。');
        await spool.save({ ...record, started: true, result: rejected });
        await channel.upload(rejected, signal);
      }
      await spool.remove(record.command.messageId);
      return true;
    } catch (error) {
      if (error instanceof DeviceRequestError && error.code === 'DEVICE_COMMAND_ATTEMPT_STALE') return false;
      if (error instanceof DeviceRequestError && error.code === 'DEVICE_COMMAND_RESULT_CONFLICT') {
        await spool.remove(record.command.messageId);
      }
      throw error;
    }
  }

  return {
    async work(signal?: AbortSignal) {
      for (const record of await spool.pending()) {
        if (await process(record, signal)) return true;
      }
      for (const command of await channel.poll(signal)) {
        const previous = await spool.read(command.messageId);
        if (previous && previous.command.payload.digest !== command.payload.digest) {
          throw new Error('DEVICE_COMMAND_DIGEST_MISMATCH');
        }
        if (previous && previous.command.attempt > command.attempt) continue;
        const record: StoredEvaluation = {
          command,
          started: previous?.started,
          result: previous?.result ? { ...previous.result, attempt: command.attempt } : undefined,
        };
        await spool.save(record);
        if (await process(record, signal)) return true;
      }
      return false;
    },
  };
}
