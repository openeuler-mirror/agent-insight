import type { AppError } from '../../foundation/common/errors/app-error';
import type { ErrorCategory } from '../../foundation/common/errors/error-code';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { ExperimentDraft, ScoreExperimentCase } from '../interfaces/experiment-service';
import type { EvaluatorRunSettings } from '../interfaces/evaluation-service';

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

function datasetVersion(value: unknown) {
  const dataset = object(value);
  return {
    id: match(dataset.id, idPattern),
    revision: match(dataset.revision, datasetRevision),
    digest: match(dataset.digest, digestPattern),
  };
}

export function experimentName(value: unknown) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 100 || name.includes('\0')) throw invalidExperimentPlan();
  return name;
}

function selector(value: unknown, maxLength: number) {
  const text = match(typeof value === 'string' ? value.trim() : value, /^[^\u0000-\u001f\u007f]+$/u);
  if (text.length > maxLength) throw invalidExperimentPlan();
  return text;
}

function executionCaseIds(value: unknown) {
  if (value === undefined) return {};
  if (!Array.isArray(value) || !value.length || value.length > maxExperimentCases) throw invalidExperimentPlan();
  const caseIds = value.map(id => match(id, /^[^\u0000-\u001f]{1,128}$/));
  if (new Set(caseIds).size !== caseIds.length) throw invalidExperimentPlan();
  return { caseIds };
}

function evaluatorSettings(value: unknown, selected: ReadonlySet<string>): EvaluatorRunSettings[] | undefined {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length > selected.size) throw invalidExperimentPlan();
  const seen = new Set<string>();
  return value.map(item => {
    const setting = object(item);
    const key = match(setting.key, evaluatorPart);
    const version = match(setting.version, evaluatorPart);
    const id = key + '@' + version;
    if (!selected.has(id) || seen.has(id) ||
      Object.keys(setting).some(field => !['key', 'version', 'timeoutSeconds', 'maxRetries', 'matching'].includes(field))) throw invalidExperimentPlan();
    seen.add(id);
    const integer = (input: unknown, minimum: number, maximum: number) => {
      if (input === undefined) return;
      if (typeof input !== 'number' || !Number.isInteger(input) || input < minimum || input > maximum) throw invalidExperimentPlan();
      return input;
    };
    const timeoutSeconds = integer(setting.timeoutSeconds, 30, 3600);
    const maxRetries = integer(setting.maxRetries, 0, 3);
    const matching = setting.matching === undefined ? undefined : evaluatorMatching(key, object(setting.matching));
    if (timeoutSeconds === undefined && maxRetries === undefined && !matching) throw invalidExperimentPlan();
    return { key, version, ...(timeoutSeconds !== undefined && { timeoutSeconds }),
      ...(maxRetries !== undefined && { maxRetries }), ...(matching && { matching }) };
  });
}

function evaluatorMatching(key: string, fields: Record<string, unknown>): NonNullable<EvaluatorRunSettings['matching']> {
  const common = ['caseSensitive', 'whitespaceNormalization', 'widthNormalization'];
  const options = key === 'preset-text-exact-match' ? [...common, 'punctuationInsensitive', 'multiCandidateScoring']
    : key === 'preset-text-entity-f1' ? [...common, 'matchMode', 'fuzzyThreshold']
    : key === 'preset-similarity-text' ? ['threshold'] : [];
  if (!Object.keys(fields).length || Object.entries(fields).some(([name, value]) => {
    if (!options.includes(name)) return true;
    if (name === 'multiCandidateScoring') return value !== 'any' && value !== 'fraction';
    if (name === 'matchMode') return value !== 'exact' && value !== 'fuzzy' && value !== 'substring';
    if (name === 'threshold' || name === 'fuzzyThreshold') return typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100;
    return typeof value !== 'boolean';
  })) throw invalidExperimentPlan();
  return fields as NonNullable<EvaluatorRunSettings['matching']>;
}

export function parseExperimentDraft(value: unknown): ExperimentDraft {
  const body = object(value);
  const name = experimentName(body.name);
  const plan = object(body.plan);
  if (plan.agentVersion !== undefined && plan.mode !== 'device_execute_then_score') throw invalidExperimentPlan();
  if (plan.mode !== 'score_only' && (plan.watch !== undefined || plan.comparison !== undefined)) throw invalidExperimentPlan();
  const evaluators: { key: string; version: string }[] = [];
  if (!Array.isArray(plan.evaluators) || !plan.evaluators.length || plan.evaluators.length > evaluatorLimit) throw invalidExperimentPlan();
  const selected = new Set<string>();
  for (const item of plan.evaluators) {
    const evaluator = object(item);
    const key = match(evaluator.key, evaluatorPart);
    const version = match(evaluator.version, evaluatorPart);
    const id = `${key}@${version}`;
    if (selected.has(id)) throw invalidExperimentPlan();
    selected.add(id);
    evaluators.push({ key, version });
  }
  const settings = evaluatorSettings(plan.evaluatorSettings, selected);
  if (plan.watch !== undefined && settings?.length) throw invalidExperimentPlan();
  const assets = { evaluators, ...(settings?.length && { evaluatorSettings: settings }) };
  if (plan.mode === 'execute_then_score') {
    return { name, plan: { ...assets, dataset: datasetVersion(plan.dataset), mode: plan.mode,
      executionTarget: match(plan.executionTarget, evaluatorPart), ...executionCaseIds(plan.caseIds) } };
  }
  if (plan.mode === 'device_execute_then_score') {
    const selected = object(plan.deviceSelection);
    const agentVersion = plan.agentVersion === undefined ? undefined : object(plan.agentVersion);
    if (Object.keys(selected).some(key => !['clientId', 'platform', 'agent', 'model'].includes(key))) throw invalidExperimentPlan();
    const model = selected.model === '' || selected.model === undefined ? undefined :
      match(selected.model, selected.platform === 'openjiuwen' ? /^[^\x00-\x1f\x7f]{1,256}$/ : /^[A-Za-z0-9_-]+\/[A-Za-z0-9_.:/-]+$/);
    if (model && model.length > 256) throw invalidExperimentPlan();
    return { name, plan: { ...assets, dataset: datasetVersion(plan.dataset), mode: plan.mode, executionTarget: match(plan.executionTarget, evaluatorPart), ...executionCaseIds(plan.caseIds), deviceSelection: {
      clientId: match(selected.clientId, /^[A-Za-z0-9_-]{1,128}$/),
      platform: match(selected.platform, evaluatorPart), agent: match(selected.agent, evaluatorPart),
      ...(model && { model }),
    }, ...(agentVersion && { agentVersion: {
      id: match(agentVersion.id, /^agent-[0-9a-f]{64}$/),
      revision: match(agentVersion.revision, datasetRevision),
      digest: match(agentVersion.digest, digestPattern),
    } }) } };
  }
  if (plan.mode !== 'score_only' || plan.caseIds !== undefined || !Array.isArray(plan.evidence) || plan.evidence.length > maxExperimentCases) {
    throw invalidExperimentPlan();
  }
  function traceAgent(raw: Record<string, unknown>) {
    const agentHarness = raw.agentHarness === undefined ? undefined : raw.agentHarness === '' ? '' : selector(raw.agentHarness, 128);
    const traceAgentName = raw.traceAgentName === undefined ? undefined : selector(raw.traceAgentName, 128);
    return { agentName: selector(raw.agentName, 128), ...(agentHarness !== undefined && { agentHarness }),
      ...(traceAgentName && { traceAgentName }) };
  }
  const watch = plan.watch === undefined ? undefined : traceAgent(object(plan.watch));
  const sourceAgent = plan.sourceAgent === undefined ? undefined : traceAgent(object(plan.sourceAgent));
  const models = plan.comparison === undefined ? undefined : object(plan.comparison);
  const comparison = models && { ...traceAgent(models), modelA: selector(models.modelA, 256), modelB: selector(models.modelB, 256) };
  if (comparison && (watch || sourceAgent || plan.evidence.length || comparison.modelA === comparison.modelB) ||
      watch && (plan.dataset !== undefined || sourceAgent) || !comparison && !watch && !plan.evidence.length) throw invalidExperimentPlan();
  const caseIds = new Set<string>();
  const evidence: ScoreExperimentCase[] = plan.evidence.map(item => {
    const selection = object(item);
    const caseId = match(selection.caseId, /^[^\u0000-\u001f]{1,128}$/);
    if (caseIds.has(caseId)) throw invalidExperimentPlan();
    caseIds.add(caseId);
    const referenceOutput = selection.referenceOutput;
    if (referenceOutput !== undefined &&
        (typeof referenceOutput !== 'string' || referenceOutput.length > 200_000 || referenceOutput.includes('\0'))) {
      throw invalidExperimentPlan();
    }
    const contextSource = selection.contextSource === undefined ? undefined : object(selection.contextSource);
    return {
      caseId, traceId: match(selection.traceId, traceIdPattern), revision: match(selection.revision, revisionPattern),
      spanId: match(selection.spanId, /^[0-9a-f]{16}$/),
      ...(referenceOutput !== undefined && { referenceOutput }),
      ...(contextSource && { contextSource: {
        dataset: datasetVersion(contextSource.dataset), caseId: match(contextSource.caseId, /^[^\u0000-\u001f]{1,128}$/),
      } }),
    };
  });
  const dataset = plan.dataset === undefined ? undefined : datasetVersion(plan.dataset);
  return { name, plan: { ...assets, ...(dataset && { dataset }), mode: plan.mode, evidence,
    ...(sourceAgent && { sourceAgent }), ...(watch && { watch }), ...(comparison && { comparison }) } };
}

export function parseExperimentRetryKey(value: unknown) {
  if (typeof value !== 'string' || !/^[!-~]{1,128}$/u.test(value)) {
    throw experimentError('EXPERIMENT_INVALID_KEY', 'invalid-input', '请提供有效的 Idempotency-Key。');
  }
  return value;
}
