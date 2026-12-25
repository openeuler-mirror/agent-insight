import { clientMessage, createUiError } from '../../../../i18n/client-message';
import type { BenchmarkAgentOptions, BenchmarkRuntimeDefinition } from './benchmark';

type OptionValue = string | number | boolean;
type EvaluatorOption = { label: string } & (
  | { type: 'boolean'; defaultValue: boolean }
  | { type: 'number'; defaultValue: number; integer?: boolean }
  | { type: 'choice'; defaultValue: string; choices: Readonly<Record<string, string>> }
);

const caseSensitive = { label: 'web.labels.workbench-run-options.caseSensitive', type: 'boolean', defaultValue: true } as const;
const widthNormalization = { label: 'web.labels.workbench-run-options.normalizeWidth', type: 'boolean', defaultValue: false } as const;
const whitespaceNormalization = { label: 'web.labels.workbench-run-options.normalizeWhitespace', type: 'boolean', defaultValue: false } as const;

export const evaluatorOptions: Readonly<Record<string, Readonly<Record<string, EvaluatorOption>>>> = {
  'preset-text-exact-match': {
    caseSensitive, punctuationInsensitive: { label: 'web.labels.workbench-run-options.ignorePunctuation', type: 'boolean', defaultValue: false },
    whitespaceNormalization, widthNormalization,
    multiCandidateScoring: { label: 'web.labels.workbench-run-options.multiCandidateScoring', type: 'choice', defaultValue: 'any', choices: { any: 'web.labels.workbench-run-options.anyMatch', fraction: 'web.labels.workbench-run-options.matchFraction' } },
  },
  'preset-text-entity-f1': {
    matchMode: { label: 'web.labels.workbench-run-options.entityMatchMode', type: 'choice', defaultValue: 'exact', choices: { exact: 'web.labels.workbench-run-options.exactMatch', fuzzy: 'web.labels.workbench-run-options.fuzzyMatch', substring: 'web.labels.workbench-run-options.substringMatch' } },
    fuzzyThreshold: { label: 'web.labels.workbench-run-options.editDistance', type: 'number', defaultValue: 1, integer: true },
    caseSensitive, widthNormalization, whitespaceNormalization,
  },
  'preset-similarity-text': { threshold: { label: 'web.labels.workbench-run-options.similarityThreshold', type: 'number', defaultValue: 80 } },
};

export type EvaluatorConfiguration = Record<string, Record<string, OptionValue>>;
export interface EvaluatorAttemptOptions { attemptTimeoutSeconds: number; maxRetries: number }
export type EvaluatorExecutionConfiguration = {
  overrides: Record<string, EvaluatorAttemptOptions>;
} & ({ mode: 'system' } | { mode: 'uniform'; uniform: EvaluatorAttemptOptions });

export function evaluatorField(id: string, option: string) {
  return `evaluator.${id}.${option}`;
}

function attempt(form: FormData, prefix: string): EvaluatorAttemptOptions {
  const attemptTimeoutSeconds = Number(form.get(prefix + '.timeout'));
  const maxRetries = Number(form.get(prefix + '.retries'));
  if (!Number.isInteger(attemptTimeoutSeconds) || attemptTimeoutSeconds < 30 || attemptTimeoutSeconds > 3600 ||
      !Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 3) {
    throw createUiError("web.errors.workbenchRunOptions.workbenchEvaluatorAttempt", "WEB_WORKBENCH_EVALUATOR_ATTEMPT");
  }
  return { attemptTimeoutSeconds, maxRetries };
}

export function readWorkbenchEvaluatorConfiguration(form: FormData, selectedKeys: string[], executionKeys: string[]) {
  const configs: EvaluatorConfiguration = {};
  for (const id of selectedKeys) {
    if (!Object.hasOwn(evaluatorOptions, id)) continue;
    const options = evaluatorOptions[id];
    configs[id] = Object.fromEntries(Object.entries(options).map(([key, option]) => {
      const input = form.get(evaluatorField(id, key));
      if (input === null) return [key, option.defaultValue];
      if (option.type === 'boolean' && (input === 'true' || input === 'false')) return [key, input === 'true'];
      if (option.type === 'choice' && typeof input === 'string' && Object.hasOwn(option.choices, input)) return [key, input];
      if (option.type === 'number' && typeof input === 'string' && input.trim() && (!option.integer || Number.isInteger(Number(input))) &&
          Number(input) >= 0 && Number(input) <= 100) return [key, Math.round(Number(input))];
      throw createUiError("web.errors.workbenchRunOptions.workbenchEvaluatorOption", "WEB_WORKBENCH_EVALUATOR_OPTION", { label: clientMessage(option.label) });
    }));
  }
  const overrides = Object.fromEntries(executionKeys.filter(id => form.get(evaluatorField(id, 'override')) === 'on')
    .map(id => [id, attempt(form, evaluatorField(id, 'attempt'))]));
  const mode = form.get('evaluatorExecutionMode');
  const evaluatorExecutionConfig: EvaluatorExecutionConfiguration | undefined = mode === 'uniform'
    ? { mode, overrides, uniform: attempt(form, 'uniformAttempt') }
    : Object.keys(overrides).length ? { mode: 'system', overrides } : undefined;
  return {
    evaluatorConfigs: Object.keys(configs).length ? configs : undefined,
    evaluatorExecutionConfig,
  };
}

export function readWorkbenchRuntimeOptions(form: FormData, definitions: BenchmarkRuntimeDefinition[]): BenchmarkAgentOptions | undefined {
  const definition = definitions.find(runtime => runtime.runtimeKey === form.get('runtimeDefinition'));
  if (!definition) return undefined;
  const raw = form.get('runtimeParameters');
  try {
    const options: unknown = JSON.parse(typeof raw === 'string' ? raw : '{}');
    if (!options || Array.isArray(options) || typeof options !== 'object') throw new Error();
    if (!definition.configuration) {
      const params = options as Record<string, unknown>;
      if (definition.parameters.some(option => option.required && (!Object.hasOwn(params, option.key) || params[option.key] === ''))) {
        throw new Error();
      }
    }
    return {
      runtimeKey: definition.runtimeKey,
      definitionDigest: definition.definitionDigest,
      ...(definition.configuration ? { version: 2 as const } : {}),
      values: options as BenchmarkAgentOptions['values'],
    };
  } catch {
    throw createUiError("web.errors.workbenchRunOptions.workbenchRuntimeOptions", "WEB_WORKBENCH_RUNTIME_OPTIONS");
  }
}
