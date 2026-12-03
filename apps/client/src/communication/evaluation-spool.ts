import { maximumDeviceEvaluationResultBytes, type DeviceEvaluationCommand, type DeviceEvaluationResult } from '../../../../packages/core/foundation/device-protocol/evaluation-execution';
import { openDeviceSpool } from './device-spool';

export interface StoredEvaluation {
  readonly command: DeviceEvaluationCommand;
  readonly started?: boolean;
  readonly result?: DeviceEvaluationResult;
}

export function openEvaluationSpool(root: string, scope: string) {
  // Leave space for the queued command, including JSON escaping of its prompt.
  return openDeviceSpool<StoredEvaluation>(root, scope, maximumDeviceEvaluationResultBytes + 256 * 1024);
}

export type EvaluationSpool = Awaited<ReturnType<typeof openEvaluationSpool>>;
