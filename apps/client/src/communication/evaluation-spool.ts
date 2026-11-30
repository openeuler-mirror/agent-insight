import type { DeviceEvaluationCommand, DeviceEvaluationResult } from '../../../../packages/core/foundation/device-protocol/evaluation-execution';
import { openDeviceSpool } from './device-spool';

export interface StoredEvaluation {
  readonly command: DeviceEvaluationCommand;
  readonly result?: DeviceEvaluationResult;
}

export function openEvaluationSpool(root: string, scope: string) {
  return openDeviceSpool<StoredEvaluation>(root, scope);
}

export type EvaluationSpool = Awaited<ReturnType<typeof openEvaluationSpool>>;
