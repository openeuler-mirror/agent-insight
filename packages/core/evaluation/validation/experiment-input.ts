import { isEnterpriseEvaluationAgent, isTeamExecution, availableTeams, matchesTeamAsset } from '../../foundation/device-protocol/evaluation-execution';
import type { AppError } from '../../foundation/common/errors/app-error';
import type { ErrorCategory } from '../../foundation/common/errors/error-code';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import { ordinaryExecutionLimits, type ExperimentDraft, type ExperimentDeviceAgent, type ExperimentDeviceTarget, type ExperimentPlan, type ScoreExperimentCase } from '../interfaces/experiment-service';
import type { ExperimentWatchScope } from '../interfaces/experiment-agent-identity';
import type { EvaluatorRunSettings } from '../interfaces/evaluation-service';

export const maxExperimentCases = 100;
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

/** Snapshot reads also wrap malformed bundles. Only a confirmed transient storage failure is recoverable. */
export function isTemporaryTraceError(error: unknown) {
  if (!(error instanceof ApplicationError) || !error.definition.retryable) return false;
  const cause = error.definition.code === 'EXPERIMENT_EVIDENCE_UNAVAILABLE' ? error.cause : error;
  if (!(cause instanceof ApplicationError)) {
    // The filesystem artifact store can surface a native error during open or streaming.
    return cause instanceof Error && 'code' in cause && typeof cause.code === 'string' &&
      ['EAGAIN', 'EBUSY', 'EMFILE', 'ENFILE', 'ESTALE', 'ETIMEDOUT'].includes(cause.code);
  }
  return cause.definition.retryable &&
    (cause.definition.category === 'unavailable' ||
      cause.definition.category === 'conflict' && cause.definition.code === 'TRACE_INDEXING');
}

export const invalidExperimentPlan = () => experimentError('EXPERIMENT_INVALID_PLAN', 'invalid-input', '请检查实验名称、数据版本、评估器和用例映射。');

// Both a new experiment and a frozen replay must be runnable on the selected device.
export function validateExperimentTarget(plan: Extract<ExperimentPlan, { mode: 'device_execute_then_score' }>,
  agents: readonly ExperimentDeviceAgent[], caseCount: number, requiresFaultInjection = false) {
  const { clientId, platform, agent, model } = plan.deviceSelection;
  const matchesTarget = (item: ExperimentDeviceTarget) => item.targetKey === plan.executionTarget &&
    item.clientId === clientId && item.platform === platform && item.agent === agent;
  const candidate = agents.find(entry => entry.targets.some(matchesTarget));
  const target = candidate?.targets.find(matchesTarget);
  if (!target?.supportsGenericTrace || (plan.collaboration && !matchesTeamAsset(target.teamAssets, plan.collaboration.assetRef)) || (requiresFaultInjection && !target.supportsFaultInjection) ||
      (model && !target.models.some(item => item.id === model))) {
    throw experimentError('EXPERIMENT_DEVICE_TARGET_UNAVAILABLE', 'invalid-input', '所选设备、Agent 或模型当前不可用于实验执行。');
  }
  if (plan.collaboration && target.teamSync && target.teamSync[plan.collaboration.assetRef.kind].state !== 'ready') {
    throw experimentError('EXPERIMENT_TEAM_CATALOG_PENDING', 'unavailable', '团队目录正在重新同步，请稍后提交。', true);
  }
  if (plan.collaboration && (availableTeams(target.teamQuota) ?? Infinity) < caseCount) {
    throw experimentError('EXPERIMENT_TEAM_CAPACITY', 'invalid-input', '企业版剩余团队名额不足以运行所选用例。');
  }
  return { candidate, target };
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidExperimentPlan();
  return value as Record<string, unknown>;
}

function match(value: unknown, pattern: RegExp): string {
  if (typeof value !== 'string' || !pattern.test(value)) throw invalidExperimentPlan();
  return value;
}

export function parseAgentVersionRef(value: unknown) {
  const version = object(value);
  return {
    id: match(version.id, /^agent-[0-9a-f]{64}$/),
    revision: match(version.revision, datasetRevision),
    digest: match(version.digest, digestPattern),
  };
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

function attemptInteger(value: unknown, minimum: number, maximum: number) {
  if (value === undefined) return;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < minimum || value > maximum) throw invalidExperimentPlan();
  return value;
}

function evaluatorDefaults(value: unknown) {
  if (value === undefined) return;
  const fields = object(value);
  const timeoutSeconds = attemptInteger(fields.timeoutSeconds, 30, 3600);
  const maxRetries = attemptInteger(fields.maxRetries, 0, 3);
  if (Object.keys(fields).length !== 2 || timeoutSeconds === undefined || maxRetries === undefined) throw invalidExperimentPlan();
  return { timeoutSeconds, maxRetries };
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
    const timeoutSeconds = attemptInteger(setting.timeoutSeconds, 30, 3600);
    const maxRetries = attemptInteger(setting.maxRetries, 0, 3);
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
  if (plan.collaboration !== undefined && plan.mode !== 'device_execute_then_score') throw invalidExperimentPlan();
  if (plan.agentVersion !== undefined && plan.mode !== 'device_execute_then_score') throw invalidExperimentPlan();
  if (plan.mode !== 'score_only' && (plan.watch !== undefined || plan.comparison !== undefined)) throw invalidExperimentPlan();
  const evaluators: { key: string; version: string }[] = [];
  if (!Array.isArray(plan.evaluators) || !plan.evaluators.length) throw invalidExperimentPlan();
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
  const defaults = evaluatorDefaults(plan.evaluatorDefaults);
  if (plan.watch !== undefined && (settings?.length || defaults)) throw invalidExperimentPlan();
  const assets = { evaluators, ...(defaults && { evaluatorDefaults: defaults }), ...(settings?.length && { evaluatorSettings: settings }) };
  const { concurrency, agentTimeoutSeconds } = plan;
  if ((concurrency !== undefined && (typeof concurrency !== 'number' || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > ordinaryExecutionLimits.maxConcurrency)) ||
      (agentTimeoutSeconds !== undefined && (typeof agentTimeoutSeconds !== 'number' || !Number.isInteger(agentTimeoutSeconds) || agentTimeoutSeconds < ordinaryExecutionLimits.minTimeoutSeconds || agentTimeoutSeconds > ordinaryExecutionLimits.maxTimeoutSeconds)) ||
      (plan.mode === 'score_only' && (concurrency !== undefined || agentTimeoutSeconds !== undefined))) throw invalidExperimentPlan();
  const limits = { ...(concurrency !== undefined && { concurrency }), ...(agentTimeoutSeconds !== undefined && { agentTimeoutSeconds }) };
  if (plan.mode === 'execute_then_score') {
    return { name, plan: { ...assets, dataset: datasetVersion(plan.dataset), mode: plan.mode,
      executionTarget: match(plan.executionTarget, evaluatorPart), ...limits, ...executionCaseIds(plan.caseIds) } };
  }
  if (plan.mode === 'device_execute_then_score') {
    const selected = object(plan.deviceSelection);
    const team = plan.collaboration;
    if (team !== undefined && (!isTeamExecution(team) || selected.platform !== 'openjiuwen' ||
        typeof selected.agent !== 'string' || !isEnterpriseEvaluationAgent(selected.agent))) throw invalidExperimentPlan();
    if (Object.keys(selected).some(key => !['clientId', 'platform', 'agent', 'model'].includes(key))) throw invalidExperimentPlan();
    const model = selected.model === '' || selected.model === undefined ? undefined :
      match(selected.model, selected.platform === 'openjiuwen' ? /^[^\x00-\x1f\x7f]{1,256}$/ : /^[A-Za-z0-9_-]+\/[A-Za-z0-9_.:/-]+$/);
    if (model && model.length > 256) throw invalidExperimentPlan();
    return { name, plan: { ...assets, dataset: datasetVersion(plan.dataset), mode: plan.mode, executionTarget: match(plan.executionTarget, evaluatorPart), ...limits, ...executionCaseIds(plan.caseIds), ...(team && { collaboration: team }), deviceSelection: {
      clientId: match(selected.clientId, /^[A-Za-z0-9_-]{1,128}$/),
      platform: match(selected.platform, evaluatorPart), agent: match(selected.agent, evaluatorPart),
      ...(model && { model }),
    }, ...(plan.agentVersion !== undefined && { agentVersion: parseAgentVersionRef(plan.agentVersion) }) } };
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
  function watchScope(raw: Record<string, unknown>): ExperimentWatchScope {
    if (!('allAgents' in raw)) return traceAgent(raw);
    if (raw.allAgents !== true || Object.keys(raw).length !== 1) throw invalidExperimentPlan();
    return { allAgents: true };
  }
  const watch = plan.watch === undefined ? undefined : watchScope(object(plan.watch));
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
    function sourceRef(value: unknown) {
      const source = object(value);
      return { dataset: datasetVersion(source.dataset), caseId: match(source.caseId, /^[^\u0000-\u001f]{1,128}$/) };
    }
    return {
      caseId, traceId: match(selection.traceId, traceIdPattern), revision: match(selection.revision, revisionPattern),
      spanId: match(selection.spanId, /^[0-9a-f]{16}$/),
      ...(selection.executionSpanId !== undefined && { executionSpanId: match(selection.executionSpanId, /^[0-9a-f]{16}$/) }),
      ...(referenceOutput !== undefined && { referenceOutput }),
      ...(selection.inputSource !== undefined && { inputSource: sourceRef(selection.inputSource) }),
      ...(selection.contextSource !== undefined && { contextSource: sourceRef(selection.contextSource) }),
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
