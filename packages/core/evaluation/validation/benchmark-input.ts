import type { BenchmarkAgentOptions, BenchmarkDraft, BenchmarkPreparation, BenchmarkSelection, PreparationReference, SkillBenchmarkGeneration } from '../interfaces/benchmark-service';
import type { ReliabilitySelection } from '../interfaces/harbor-benchmark';
import type { DatasetValue } from '../interfaces/dataset-service';
import type { ErrorCategory } from '../../foundation/common/errors/error-code';
import { ApplicationError } from '../../foundation/common/errors/runtime';

const digestPattern = /^sha256:[0-9a-f]{64}$/;
const revisionPattern = /^[1-9][0-9]{0,18}$/;

export function benchmarkError(code: string, category: ErrorCategory, safeMessage: string, retryable = false) {
  return new ApplicationError({ code, category, safeMessage, retryable });
}

function invalid(field: string) {
  return benchmarkError('BENCHMARK_INVALID_INPUT', 'invalid-input', 'Invalid Benchmark field: ' + field);
}

export function benchmarkObject(input: unknown, field: string): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid(field);
  return input as Record<string, unknown>;
}

export function benchmarkString(value: unknown, field: string, max = 256, allowEmpty = false): string {
  if (typeof value !== 'string' || value.length > max || (!allowEmpty && !value.trim()) || /[\u0000-\u001F\u007F]/.test(value)) {
    throw invalid(field);
  }
  return value;
}

function matches(value: unknown, field: string, pattern: RegExp) {
  const text = benchmarkString(value, field);
  if (!pattern.test(text)) throw invalid(field);
  return text;
}

export function benchmarkInteger(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw invalid(field);
  return value;
}

export function benchmarkBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw invalid(field);
  return value;
}

function agentOptions(raw: unknown): BenchmarkAgentOptions | undefined {
  if (raw === undefined) return;
  const value = benchmarkObject(raw, 'agentOptions');
  const version = value.version;
  if (version !== undefined && version !== 2) throw invalid('agentOptions.version');
  const options = benchmarkObject(value.values, 'agentOptions.values');
  return {
    version,
    runtimeKey: benchmarkString(value.runtimeKey, 'agentOptions.runtimeKey'),
    definitionDigest: matches(value.definitionDigest, 'agentOptions.definitionDigest', digestPattern),
    values: options as Record<string, DatasetValue>,
  };
}

function reliability(raw: unknown): ReliabilitySelection | undefined {
  if (raw === undefined) return;
  const value = benchmarkObject(raw, 'reliability');
  if (Object.keys(value).some(key => key !== 'classes' && key !== 'conditions')) {
    throw benchmarkError('RELIABILITY_CLASS_INVALID', 'invalid-input', 'Reliability selection only accepts classes and conditions.');
  }
  if (!Array.isArray(value.classes)) {
    throw benchmarkError('RELIABILITY_CLASS_INVALID', 'invalid-input', 'Select at least one valid reliability perturbation class.');
  }
  const classes = value.classes.map(item => benchmarkString(item, 'reliability.classes'));
  let conditions: string[] | undefined;
  if (value.conditions !== undefined) {
    if (!Array.isArray(value.conditions)) {
      throw benchmarkError('RELIABILITY_CONDITION_INVALID', 'invalid-input', 'Select valid reliability perturbation conditions.');
    }
    conditions = value.conditions.map(item => benchmarkString(item, 'reliability.conditions'));
  }
  return { classes, ...(conditions !== undefined && { conditions }) };
}

function selection(input: Record<string, unknown>, preparation: boolean): BenchmarkSelection {
  if (!Array.isArray(input.caseIds) || input.caseIds.length < 1 || input.caseIds.length > (preparation ? 500 : 10000)) {
    throw invalid('caseIds');
  }
  const caseIds = input.caseIds.map(id => benchmarkString(id, 'caseIds'));
  if (new Set(caseIds).size !== caseIds.length) throw invalid('caseIds');
  const reliabilitySelection = reliability(input.reliability);
  let agentSkill: BenchmarkSelection['agentSkill'];
  if (input.agentSkill !== undefined) {
    const ref = benchmarkObject(input.agentSkill, 'agentSkill');
    if (reliabilitySelection || (preparation ? input.mode !== 'generate' : input.adapterKey !== 'harbor') ||
        Object.keys(ref).some(key => !['name', 'version', 'compare', 'groups'].includes(key))) throw invalid('agentSkill');
    agentSkill = { name: matches(ref.name, 'agentSkill.name', /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/),
      version: benchmarkInteger(ref.version, 'agentSkill.version', 0, 2147483647),
      compare: ref.compare !== undefined && benchmarkBoolean(ref.compare, 'agentSkill.compare') };
    if (ref.groups !== undefined) {
      const groups = benchmarkObject(ref.groups, 'agentSkill.groups');
      const readVersion = (key: 'control' | 'skill') => groups[key] === null ? null :
        benchmarkInteger(groups[key], 'agentSkill.groups.' + key, 0, 2147483647);
      const control = readVersion('control');
      const skill = readVersion('skill');
      if (!agentSkill.compare || Object.keys(groups).length !== 2 || control === skill ||
          (control !== null && control !== agentSkill.version)) throw invalid('agentSkill.groups');
      agentSkill.groups = { control, skill };
    }
  }
  const allowsTaskTimeout = !reliabilitySelection && (preparation ? input.mode === 'generate' : input.adapterKey === 'harbor');
  return {
    caseIds, ...(agentSkill && { agentSkill }),
    clientId: benchmarkString(input.clientId, 'clientId'),
    platform: matches(input.platform, 'platform', /^[a-z][a-z0-9-]{0,63}$/),
    agent: benchmarkString(input.agent, 'agent'),
    model: benchmarkString(preparation ? input.model ?? '' : input.model, 'model', 256, true),
    ...(input.timeoutSeconds === undefined && allowsTaskTimeout ? {} : {
      timeoutSeconds: benchmarkInteger(input.timeoutSeconds, 'timeoutSeconds', 30, allowsTaskTimeout ? 86_400 : 3600),
    }),
    concurrency: benchmarkInteger(input.concurrency, 'concurrency', 1, 1024),
    agentOptions: agentOptions(input.agentOptions),
    ...(reliabilitySelection !== undefined && { reliability: reliabilitySelection }),
  };
}

export function parseBenchmarkPreparation(raw: unknown): BenchmarkPreparation {
  const value = benchmarkObject(raw, 'body');
  const requestId = matches(value.requestId, 'requestId', /^[A-Za-z0-9_-]{8,100}$/);
  if ('sourceExperimentId' in value) {
    if (Object.keys(value).some(key => key !== 'requestId' && key !== 'sourceExperimentId')) throw invalid('sourceExperimentId');
    return { requestId, sourceExperimentId: benchmarkString(value.sourceExperimentId, 'sourceExperimentId') };
  }
  const mode = value.mode;
  if (mode !== 'generate' && mode !== 'skill-ab' && mode !== 'trigger') throw invalid('mode');
  return {
    requestId, mode,
    datasetId: benchmarkString(value.datasetId, 'datasetId'),
    datasetRevision: value.datasetRevision === undefined ? undefined : matches(value.datasetRevision, 'datasetRevision', revisionPattern),
    datasetDigest: value.datasetDigest === undefined ? undefined : matches(value.datasetDigest, 'datasetDigest', digestPattern),
    ...selection(value, true),
  };
}

export function parseBenchmarkEnvironment(raw: unknown): PreparationReference | undefined {
  if (raw === undefined) return;
  const value = benchmarkObject(raw, 'environment');
  return {
    taskId: benchmarkString(value.taskId, 'environment.taskId'),
    contextDigest: matches(value.contextDigest, 'environment.contextDigest', digestPattern),
  };
}

export function isBenchmarkDraft(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || !('plan' in raw)) return false;
  const plan = raw.plan;
  return !!plan && typeof plan === 'object' && 'mode' in plan && plan.mode === 'benchmark';
}

export function parseBenchmarkDraft(raw: unknown): BenchmarkDraft {
  const draft = benchmarkObject(raw, 'body');
  const input = benchmarkObject(draft.plan, 'plan');
  if (input.mode !== 'benchmark') throw invalid('plan.mode');
  const dataset = benchmarkObject(input.dataset, 'dataset');
  if (input.additionalEvaluators !== undefined && (!Array.isArray(input.additionalEvaluators) || input.additionalEvaluators.length > 100)) {
    throw invalid('additionalEvaluators');
  }
  const additionalEvaluators = (input.additionalEvaluators as unknown[] | undefined)?.map(rawRef => {
    const ref = benchmarkObject(rawRef, 'additionalEvaluators');
    return { key: benchmarkString(ref.key, 'additionalEvaluators.key'), version: benchmarkString(ref.version, 'additionalEvaluators.version') };
  });
  return {
    name: benchmarkString(draft.name, 'name', 100).trim(),
    plan: {
      mode: 'benchmark', ...selection(input, false),
      dataset: { id: benchmarkString(dataset.id, 'dataset.id'), revision: matches(dataset.revision, 'dataset.revision', revisionPattern),
        digest: matches(dataset.digest, 'dataset.digest', digestPattern) },
      adapterKey: benchmarkString(input.adapterKey, 'adapterKey'),
      evaluatorKey: benchmarkString(input.evaluatorKey, 'evaluatorKey'),
      executionProfileDigest: input.executionProfileDigest === undefined ? undefined : matches(input.executionProfileDigest, 'executionProfileDigest', digestPattern),
      environment: parseBenchmarkEnvironment(input.environment),
      additionalEvaluators,
    },
  };
}

export function parseSkillBenchmarkGeneration(raw: unknown): SkillBenchmarkGeneration {
  const value = benchmarkObject(raw, 'body');
  const includeRouting = value.includeRouting === undefined || benchmarkBoolean(value.includeRouting, 'includeRouting');
  const includeOutcome = value.includeOutcome === undefined || benchmarkBoolean(value.includeOutcome, 'includeOutcome');
  if (!includeRouting && !includeOutcome) throw invalid('includeRouting');
  return {
    version: benchmarkInteger(value.version, 'version', 0, Number.MAX_SAFE_INTEGER),
    includeRouting, includeOutcome,
    routingCount: value.routingCount === undefined ? 4 : benchmarkInteger(value.routingCount, 'routingCount', 1, 8),
  };
}
