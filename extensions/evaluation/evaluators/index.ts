import { createRequire } from 'node:module';
import { createEvaluatorRegistry } from './registry';
import type { DatasetReferencePointCache, Evaluator } from '../../../packages/core/evaluation/interfaces/evaluation-service';
import type { BuiltinEvaluatorJudge, BuiltinEvaluatorSearch } from './judge';
import { CONTENT_PRESET_ALIASES } from './result-judges/content-preset-evaluators';
import manifest from './registry.json';
import type { ReadEvaluatorFaultEvents } from './trajectory-judges';
import type { ReadEvaluatedSkill } from './skill-evidence';

export interface BuiltinEvaluatorDependencies {
  readonly judge?: BuiltinEvaluatorJudge;
  readonly taskCompletionFallback?: BuiltinEvaluatorJudge;
  readonly readSkill?: ReadEvaluatedSkill;
  readonly referencePointCache?: DatasetReferencePointCache;
  readonly search?: BuiltinEvaluatorSearch;
  readonly readFaultEvents?: ReadEvaluatorFaultEvents;
}

interface EvaluatorModule {
  default?: Evaluator;
  teamChecks?: Evaluator;
  validIdF1?: Evaluator;
  createEvaluators?: (judge: BuiltinEvaluatorJudge, readFaultEvents?: ReadEvaluatorFaultEvents, readSkill?: ReadEvaluatedSkill) => readonly Evaluator[];
  createResultJudgeEvaluators?: typeof import('./result-judges').createResultJudgeEvaluators;
  createTaskCompletionEvaluator?: typeof import('./task-completion').createTaskCompletionEvaluator;
}

const load = createRequire(import.meta.url);

export function createBuiltinEvaluatorRegistry(options: BuiltinEvaluatorDependencies = {},
  resolve: (entry: string) => EvaluatorModule = entry => load('./' + entry + '/index')) {
  const { judge } = options;
  const groups = new Map<string, readonly Evaluator[]>();
  return createEvaluatorRegistry(manifest.flatMap(({ entry, key, version, required, requiresJudge }) => {
    if (requiresJudge && !judge) return [];
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry)) throw new Error('Invalid evaluator directory in registry');
    let evaluators = groups.get(entry);
    if (!evaluators) {
      const extension = resolve(entry);
      const individual = entry === 'task-completion' && judge
        ? extension.createTaskCompletionEvaluator?.(judge, options.readSkill, options.referencePointCache, options.taskCompletionFallback) : extension.default;
      evaluators = individual ? [individual] : [];
      if (judge && extension.createEvaluators) evaluators = extension.createEvaluators(judge, options.readFaultEvents, options.readSkill);
      if (judge && extension.createResultJudgeEvaluators) evaluators = extension.createResultJudgeEvaluators(judge, options.search);
      const additional = [extension.teamChecks, extension.validIdF1].filter((item): item is Evaluator => !!item);
      if (additional.length) evaluators = [...evaluators, ...additional];
      groups.set(entry, evaluators);
    }
    const evaluator = evaluators.find(item => item.key === key && item.version === version);
    if (!evaluator || typeof evaluator.evaluate !== 'function' || !Array.isArray(evaluator.required) ||
        evaluator.required.length !== required.length || !evaluator.required.every((kind, index) => kind === required[index])) {
      throw new Error(`Invalid builtin evaluator registration: ${entry}/${key}`);
    }
    return { ...evaluator, usesModel: Boolean(requiresJudge) };
  }), CONTENT_PRESET_ALIASES);
}
