import type { AppError } from '../foundation/common/errors/app-error';
import type { ErrorCategory } from '../foundation/common/errors/error-code';
import { ApplicationError } from '../foundation/common/errors/runtime';
import type { CaseTraceSelection, ExperimentDraft } from './experiment-service';

export const maxExperimentCases = 100;
const evaluatorLimit = 3;
const traceIdPattern = /^[0-9a-f]{32}$/;
const revisionPattern = /^[0-9a-f]{64}$/;
const datasetRevision = /^[1-9][0-9]{0,18}$/;
const digestPattern = /^sha256:[0-9a-f]{64}$/;
const evaluatorPart = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const isOrdinaryExperimentId = (id: string) => idPattern.test(id);

export function experimentError(code: string, category: ErrorCategory, safeMessage: string, retryable = false, cause?: unknown): AppError {
  return new ApplicationError({ code, category, safeMessage, retryable }, { cause });
}

export const invalidExperimentPlan = () => experimentError('EXPERIMENT_INVALID_PLAN', 'invalid-input', '请检查实验名称、数据版本、评估器和用例映射。');

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidExperimentPlan();
  return value as Record<string, unknown>;
}

function match(value: unknown, pattern: RegExp): string {
  if (typeof value !== 'string' || !pattern.test(value)) throw invalidExperimentPlan();
  return value;
}

export function experimentName(value: unknown) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 100 || name.includes('\0')) throw invalidExperimentPlan();
  return name;
}

export function parseExperimentDraft(value: unknown): ExperimentDraft {
  const body = object(value);
  const name = experimentName(body.name);
  const plan = object(body.plan);
  const dataset = object(plan.dataset);
  const assets = {
    dataset: {
      id: match(dataset.id, idPattern), revision: match(dataset.revision, datasetRevision), digest: match(dataset.digest, digestPattern),
    },
    evaluators: [] as { key: string; version: string }[],
  };
  if (!Array.isArray(plan.evaluators) || !plan.evaluators.length || plan.evaluators.length > evaluatorLimit) throw invalidExperimentPlan();
  const selected = new Set<string>();
  for (const item of plan.evaluators) {
    const evaluator = object(item);
    const key = match(evaluator.key, evaluatorPart);
    const version = match(evaluator.version, evaluatorPart);
    const id = `${key}@${version}`;
    if (selected.has(id)) throw invalidExperimentPlan();
    selected.add(id);
    assets.evaluators.push({ key, version });
  }
  if (plan.mode === 'execute_then_score') {
    return { name, plan: { ...assets, mode: plan.mode, executionTarget: match(plan.executionTarget, evaluatorPart) } };
  }
  if (plan.mode === 'device_execute_then_score') {
    const selected = object(plan.deviceSelection);
    if (Object.keys(selected).some(key => !['clientId', 'platform', 'agent', 'model'].includes(key))) throw invalidExperimentPlan();
    const model = selected.model === '' || selected.model === undefined ? undefined :
      match(selected.model, /^[A-Za-z0-9_-]+\/[A-Za-z0-9_.:/-]+$/);
    if (model && model.length > 256) throw invalidExperimentPlan();
    return { name, plan: { ...assets, mode: plan.mode, executionTarget: match(plan.executionTarget, evaluatorPart), deviceSelection: {
      clientId: match(selected.clientId, /^[A-Za-z0-9_-]{1,128}$/),
      platform: match(selected.platform, evaluatorPart), agent: match(selected.agent, evaluatorPart),
      ...(model && { model }),
    } } };
  }
  if (plan.mode !== 'score_only' || !Array.isArray(plan.evidence) || !plan.evidence.length || plan.evidence.length > maxExperimentCases) throw invalidExperimentPlan();
  const caseIds = new Set<string>();
  const evidence: CaseTraceSelection[] = plan.evidence.map(item => {
    const selection = object(item);
    const caseId = match(selection.caseId, /^[^\u0000-\u001f]{1,128}$/);
    if (caseIds.has(caseId)) throw invalidExperimentPlan();
    caseIds.add(caseId);
    return {
      caseId, traceId: match(selection.traceId, traceIdPattern), revision: match(selection.revision, revisionPattern),
      spanId: match(selection.spanId, /^[0-9a-f]{16}$/),
    };
  });
  return { name, plan: { ...assets, mode: plan.mode, evidence } };
}

export function parseExperimentRetryKey(value: unknown) {
  if (typeof value !== 'string' || !/^[!-~]{1,128}$/u.test(value)) {
    throw experimentError('EXPERIMENT_INVALID_KEY', 'invalid-input', '请提供有效的 Idempotency-Key。');
  }
  return value;
}
