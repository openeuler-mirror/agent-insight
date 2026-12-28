import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { ErrorCategory } from '../../foundation/common/errors/error-code';
import type { WorkbenchAsset, WorkbenchExperimentDraft } from '../interfaces/workbench-evaluation-service';
import { ordinaryExecutionLimits } from '../interfaces/experiment-service';
import type { EvaluationAsset, EvaluatorRef } from '../interfaces/evaluation-service';
import { parseAgentVersionRef } from './experiment-input';

export const workbenchCaseFieldLimit = 16 * 1024;

export function workbenchError(code: string, safeMessage: string, category: ErrorCategory = 'invalid-input') {
  return new ApplicationError({ code, category, safeMessage, retryable: false });
}

export function workbenchOperationKey(value: unknown) {
  if (typeof value !== 'string' || !/^[!-~]{1,256}$/.test(value) || value.includes(',')) {
    throw workbenchError('WORKBENCH_OPERATION_KEY_REQUIRED', 'Provide a valid Idempotency-Key header.');
  }
  return value;
}

export function invalidWorkbench() {
  return workbenchError('WORKBENCH_INVALID_INPUT', 'Invalid workbench request.');
}

export function workbenchObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidWorkbench();
  return value as Record<string, unknown>;
}

export function workbenchText(value: unknown, limit = 256): string {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\u0000-\u001f\u007f]/u.test(value)) throw invalidWorkbench();
  return value.trim();
}

export function workbenchOptionalText(value: unknown, limit?: number): string | undefined {
  return value === undefined ? undefined : workbenchText(value, limit);
}

function integer(value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) throw invalidWorkbench();
  return value;
}

export function workbenchVersion(value: string | null): number {
  if (value === null || !/^\d+$/.test(value)) throw invalidWorkbench();
  return integer(Number(value));
}

function optionalInteger(value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER) {
  return value === undefined ? undefined : integer(value, minimum, maximum);
}

export function workbenchOptionalBoolean(value: unknown): boolean | undefined {
  if (value !== undefined && typeof value !== 'boolean') throw invalidWorkbench();
  return value;
}

function list<T>(value: unknown, project: (item: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 500) throw invalidWorkbench();
  return value.map(project);
}

export function workbenchCaseIds(value: unknown) {
  const cases = list(value, item => workbenchText(item));
  if (new Set(cases).size !== cases.length) throw invalidWorkbench();
  return cases;
}

function evaluationAsset(value: unknown): EvaluationAsset {
  const asset = workbenchObject(value);
  return { id: workbenchText(asset.id), revision: workbenchText(asset.revision), digest: workbenchText(asset.digest) };
}

function evaluators(value: unknown): readonly EvaluatorRef[] | undefined {
  if (value === undefined || Array.isArray(value) && !value.length) return undefined;
  const refs = list(value, value => {
    const ref = workbenchObject(value);
    return { key: workbenchText(ref.key), version: workbenchText(ref.version) };
  });
  if (new Set(refs.map(ref => ref.key)).size !== refs.length) throw invalidWorkbench();
  return refs;
}

export function workbenchStaticCommand(data: Record<string, unknown>) {
  const formal = workbenchOptionalBoolean(data.formalAsset);
  const force = workbenchOptionalBoolean(data.force) ?? false;
  if (formal !== true || data.sessionId !== undefined) throw invalidWorkbench();
  return { force };
}

export function workbenchExperimentCommand(name: string, value: unknown): { asset: WorkbenchAsset; draft: WorkbenchExperimentDraft } {
  const data = workbenchObject(value);
  if (data.sessionId !== undefined) throw invalidWorkbench();
  const asset = { name, version: integer(data.version) };
  const { preset, traceSource } = data;
  if (preset !== 'trigger' && preset !== 'use-case' && preset !== 'skill-ab') throw invalidWorkbench();
  const disableSkill = workbenchOptionalBoolean(data.disableSkill);
  if ((disableSkill || data.agentVersion !== undefined) && (preset !== 'use-case' || traceSource !== 'generate')) throw invalidWorkbench();
  const common = {
    ...(disableSkill && { disableSkill }),
    name: workbenchOptionalText(data.name, 120), evaluators: evaluators(data.evaluators),
    evaluatorConfigs: data.evaluatorConfigs === undefined ? undefined : workbenchObject(data.evaluatorConfigs) as WorkbenchExperimentDraft['evaluatorConfigs'],
    evaluatorExecutionConfig: data.evaluatorExecutionConfig === undefined ? undefined : workbenchObject(data.evaluatorExecutionConfig) as WorkbenchExperimentDraft['evaluatorExecutionConfig'],
    compareVersion: optionalInteger(data.compareVersion), versionAEnabled: workbenchOptionalBoolean(data.versionAEnabled),
    versionBEnabled: workbenchOptionalBoolean(data.versionBEnabled),
  };
  if (traceSource === 'existing' && preset === 'use-case') {
    const evidence = list(data.evidence, item => {
      const row = workbenchObject(item);
      const { referenceOutput } = row;
      if (referenceOutput !== undefined &&
          (typeof referenceOutput !== 'string' || !referenceOutput.trim() ||
            Buffer.byteLength(referenceOutput) > workbenchCaseFieldLimit || referenceOutput.includes('\0'))) {
        throw invalidWorkbench();
      }
      return { caseId: workbenchText(row.caseId), traceId: workbenchText(row.traceId),
        revision: workbenchText(row.revision), spanId: workbenchText(row.spanId),
        ...(referenceOutput !== undefined && { referenceOutput }) };
    });
    if (new Set(evidence.map(item => item.caseId)).size !== evidence.length) throw invalidWorkbench();
    return { asset, draft: { ...common, preset, traceSource, evidence,
      dataset: data.dataset === undefined ? undefined : evaluationAsset(data.dataset),
      caseIds: data.caseIds === undefined ? undefined : workbenchCaseIds(data.caseIds),
      watchMode: workbenchOptionalBoolean(data.watchMode),
    } };
  }
  const execution = {
    executionTarget: workbenchText(data.executionTarget), model: workbenchOptionalText(data.model),
    agentTimeoutSeconds: optionalInteger(data.agentTimeoutSeconds, 30, 3600),
    executionConcurrency: optionalInteger(data.executionConcurrency, 1, ordinaryExecutionLimits.maxConcurrency),
    agentOptions: data.agentOptions === undefined ? undefined : workbenchObject(data.agentOptions) as
      Extract<WorkbenchExperimentDraft, { traceSource: 'generate' }>['agentOptions'],
  };
  if (traceSource === 'generate') return { asset, draft: { ...common, ...execution, preset, traceSource,
    ...(data.agentVersion !== undefined && { agentVersion: parseAgentVersionRef(data.agentVersion) }),
    dataset: evaluationAsset(data.dataset), caseIds: workbenchCaseIds(data.caseIds),
  } };
  if (traceSource === 'existing' && preset === 'skill-ab') {
    const traces = list(data.traces, item => {
      const row = workbenchObject(item);
      return { traceId: workbenchText(row.traceId), revision: workbenchText(row.revision) };
    });
    if (new Set(traces.map(item => item.traceId)).size !== traces.length) throw invalidWorkbench();
    return { asset, draft: { ...common, ...execution, preset, traceSource, traces } };
  }
  throw invalidWorkbench();
}
