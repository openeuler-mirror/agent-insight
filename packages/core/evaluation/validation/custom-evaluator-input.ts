import type { CustomEvaluator, EvaluationSkillReference, PublishCustomEvaluator } from '../interfaces/custom-evaluator-service';
import type { ErrorCategory } from '../../foundation/common/errors/error-code';
import { ApplicationError } from '../../foundation/common/errors/runtime';

export function customEvaluatorError(code: string, category: ErrorCategory, safeMessage: string) {
  return new ApplicationError({ code, category, safeMessage, retryable: false });
}

function invalid() {
  return customEvaluatorError('CUSTOM_EVALUATOR_INVALID', 'invalid-input', 'Invalid custom evaluator definition.');
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}

function string(value: unknown, min = 1, max = Infinity) {
  if (typeof value !== 'string' || value.length < min || value.length > max || (min > 0 && !value.trim())) throw invalid();
  return value;
}

function optional(value: unknown, max?: number) {
  return value === undefined ? undefined : string(value, 0, max);
}

function positiveInteger(value: unknown, minimum = 1) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) throw invalid();
  return value;
}

function choice<T extends string>(value: unknown, values: readonly T[]) {
  const selected = values.find(item => item === value);
  if (!selected) throw invalid();
  return selected;
}

function list<T>(value: unknown, parse: (item: unknown) => T, max = Infinity) {
  if (!Array.isArray(value) || value.length > max) throw invalid();
  return value.map(parse);
}

function parseSkill(value: unknown): EvaluationSkillReference {
  const item = object(value);
  const name = string(item.name);
  switch (item.kind) {
    case 'library': return { kind: 'library', name, version: positiveInteger(item.version, 0),
      sourceOwner: item.sourceOwner === null ? null : optional(item.sourceOwner) };
    case 'local': return { kind: 'local', name, importToken: string(item.importToken) };
    case 'snapshot': {
      const source = item.source === undefined ? undefined : object(item.source);
      return { kind: 'snapshot', name, snapshotHash: string(item.snapshotHash), ...(source && { source:
        choice(source.kind, ['library', 'local'] as const) === 'library'
          ? { kind: 'library' as const, version: positiveInteger(source.version, 0),
            sourceOwner: source.sourceOwner === null ? null : optional(source.sourceOwner) }
          : { kind: 'local' as const, folder: optional(source.folder, 512) },
      }) };
    }
    default: throw invalid();
  }
}

export function parseCustomEvaluator(value: unknown): CustomEvaluator {
  const input = object(value);
  const name = string(input.name);
  if (!/^[A-Za-z][A-Za-z0-9_-]{1,63}$/.test(name)) throw invalid();
  const definition = {
    id: string(input.id), name, description: string(input.description, 0, 200),
    category: choice(input.category, ['res', 'traj'] as const), status: choice(input.status, ['draft', 'ready'] as const),
    pointsDef: input.pointsDef === undefined ? undefined : list(input.pointsDef, value => {
      const point = object(value);
      return { label: string(point.label), note: optional(point.note) };
    }),
  };
  if (input.evaluatorType === 'LLM') {
    const config = object(input.llmConfig);
    const systemPrompt = string(config.systemPrompt);
    const userPrompt = optional(config.userPrompt);
    const supported = ['input', 'dataset_input', 'output', 'reference_output', 'trajectory'];
    for (const [, key] of [systemPrompt, userPrompt].join('\n').matchAll(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g)) {
      if (!supported.includes(key)) throw invalid();
    }
    return { ...definition, evaluatorType: 'LLM', llmConfig: { systemPrompt, userPrompt, model: optional(config.model),
      skills: config.skills === undefined ? undefined : list(config.skills, parseSkill, 8) } };
  }
  if (input.evaluatorType !== 'Code') throw invalid();
  const config = object(input.codeConfig);
  return { ...definition, evaluatorType: 'Code', codeConfig: {
    language: choice(config.language, ['python', 'javascript'] as const),
    scoreMode: choice(config.scoreMode, ['0-100', '0-1', 'pass-fail'] as const), sourceCode: string(config.sourceCode),
  } };
}

export function parseCustomEvaluatorCollection(value: unknown) {
  const evaluators = list(object(value).evaluators, parseCustomEvaluator);
  if (new Set(evaluators.map(item => item.id)).size !== evaluators.length ||
      new Set(evaluators.map(item => item.name.toLowerCase())).size !== evaluators.length) throw invalid();
  return evaluators;
}

export function parseCustomEvaluatorPublication(value: unknown): PublishCustomEvaluator {
  const input = object(value);
  return { evaluator: parseCustomEvaluator(input.evaluator), baseVersion: positiveInteger(input.baseVersion), note: optional(input.note, 200) };
}
