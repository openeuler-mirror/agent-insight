import type { ErrorCategory } from '../../foundation/common/errors/error-code';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { EvaluationAsset } from '../interfaces/evaluation-service';
import type { TrajectoryExperimentDraft } from '../interfaces/trajectory-experiment-service';
import type { TrajectoryDraft, TrajectoryInput, TrajectoryPair, TrajectoryWatchInput } from '../interfaces/trajectory-evaluation-service';

export function trajectoryError(code: string, category: ErrorCategory, safeMessage: string, retryable = false) {
  return new ApplicationError({ code, category, safeMessage, retryable });
}

export function invalidTrajectoryInput() {
  return trajectoryError('TRAJECTORY_INVALID_INPUT', 'invalid-input', '请检查轨迹评测任务、用例配对和评估器配置。');
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidTrajectoryInput();
  return value as Record<string, unknown>;
}

export function trajectoryIdentifier(value: unknown) {
  if (typeof value !== 'string' || value.length > 256 || !value.trim() || /[\u0000-\u001f\u007f]/u.test(value)) throw invalidTrajectoryInput();
  return value.trim();
}

function optionalIdentifier(value: unknown) {
  return value === undefined ? undefined : trajectoryIdentifier(value);
}

function text(value: unknown, maxLength: number) {
  if (typeof value !== 'string' || value.length > maxLength || value.includes('\0')) throw invalidTrajectoryInput();
  return value.trim();
}

function boundedArray(value: unknown, max: number): unknown[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) throw invalidTrajectoryInput();
  return value;
}

function distinct<T>(items: T[], key: (item: T) => string) {
  if (new Set(items.map(key)).size !== items.length) throw invalidTrajectoryInput();
  return items;
}

function dataset(value: unknown): EvaluationAsset {
  const item = object(value);
  return { id: trajectoryIdentifier(item.id), revision: trajectoryIdentifier(item.revision), digest: trajectoryIdentifier(item.digest) };
}

function pair(value: unknown): TrajectoryPair {
  const item = object(value);
  const caseId = trajectoryIdentifier(item.caseId);
  const taskId = optionalIdentifier(item.taskId);
  const executionId = optionalIdentifier(item.executionId);
  if (taskId !== undefined && executionId === undefined) return { caseId, taskId };
  if (executionId !== undefined && taskId === undefined) return { caseId, executionId };
  throw invalidTrajectoryInput();
}

function input(value: unknown): TrajectoryInput {
  const body = object(value);
  switch (body.mode) {
    case 'empty': {
      if (Object.keys(body).some(key => key !== 'mode' && key !== 'watchedAgent')) throw invalidTrajectoryInput();
      return { mode: body.mode, watchedAgent: optionalIdentifier(body.watchedAgent) };
    }
    case 'traces': {
      const taskIds = distinct(boundedArray(body.taskIds, 500).map(trajectoryIdentifier), id => id);
      if (body.referenceDatasets === undefined) return { mode: body.mode, taskIds };
      if (!Array.isArray(body.referenceDatasets) || body.referenceDatasets.length > 10) throw invalidTrajectoryInput();
      const referenceDatasets = distinct(body.referenceDatasets.map(dataset), item => JSON.stringify(item));
      return { mode: body.mode, taskIds, referenceDatasets };
    }
    case 'pairs':
      return {
        mode: body.mode, dataset: dataset(body.dataset),
        pairs: distinct(boundedArray(body.pairs, 500).map(pair), item => JSON.stringify(item)),
      };
    default:
      throw invalidTrajectoryInput();
  }
}

export function parseTrajectoryDraft(value: unknown): TrajectoryDraft {
  const body = object(value);
  const taskTitle = text(body.taskTitle, 120);
  const taskDescription = body.taskDescription === undefined ? undefined : text(body.taskDescription, 500);
  const skillName = optionalIdentifier(body.skillName);
  const skillVersion = body.skillVersion;
  const evaluatorRunId = optionalIdentifier(body.evaluatorRunId);
  const targets = input(body.input);
  if (!taskTitle || (targets.mode === 'empty' && evaluatorRunId)) throw invalidTrajectoryInput();
  if (skillVersion !== undefined && (typeof skillVersion !== 'number' || !Number.isSafeInteger(skillVersion) || skillVersion < 0)) {
    throw invalidTrajectoryInput();
  }
  if (skillVersion !== undefined && !skillName) throw invalidTrajectoryInput();
  if (!Array.isArray(body.evaluators) || !body.evaluators.length) throw invalidTrajectoryInput();
  const evaluators = distinct(body.evaluators.map(trajectoryIdentifier), id => id);
  return { taskTitle, taskDescription, skillName, skillVersion, evaluators, input: targets, evaluatorRunId };
}

export function parseTrajectoryWatch(value: unknown): TrajectoryWatchInput {
  const body = object(value);
  if (typeof body.autoWatch !== 'boolean') throw invalidTrajectoryInput();
  return { evaluatorRunId: trajectoryIdentifier(body.evaluatorRunId), autoWatch: body.autoWatch };
}

export function parseTrajectoryExperimentDraft(value: unknown): TrajectoryExperimentDraft {
  const body = object(value);
  if (body.evaluatorRunId !== undefined) throw invalidTrajectoryInput();
  const { evaluatorRunId: experimentId, input, ...draft } = parseTrajectoryDraft({
    ...body, evaluatorRunId: body.experimentId,
  });
  if (input.mode === 'empty') {
    if (input.watchedAgent !== undefined) throw invalidTrajectoryInput();
    return { ...draft, experimentId, input: { mode: 'empty' } };
  }
  if (input.mode === 'pairs') {
    const pairs = input.pairs.map(({ taskId, caseId }) => {
      if (!taskId) throw invalidTrajectoryInput();
      return { taskId, caseId };
    });
    return { ...draft, experimentId, input: { ...input, pairs } };
  }
  return { ...draft, experimentId, input };
}


export const trajectoryRunMissing = () => trajectoryError('TRAJECTORY_RUN_NOT_FOUND', 'not-found', '未找到该轨迹评测批次。');
export const trajectoryResultMissing = () => trajectoryError('TRAJECTORY_RESULT_NOT_FOUND', 'not-found', '未找到该轨迹评分结果。');
