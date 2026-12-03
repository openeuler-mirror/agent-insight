import { createRequire } from 'node:module';
import { createEvaluatorRegistry } from '../../../packages/core/evaluation/application/evaluator-registry';
import type { Evaluator } from '../../../packages/core/evaluation/evaluation-service';
import type { BuiltinEvaluatorJudge, BuiltinEvaluatorSearch } from './judge';
import manifest from './registry.json';
import type { ReadEvaluatorFaultEvents } from './trajectory-judges';
import { configuredTaskCompletionJudge, type TaskCompletionJudge } from './task-completion';

interface BuiltinEvaluatorDependencies {
  readonly judge?: BuiltinEvaluatorJudge;
  readonly taskCompletionJudge?: TaskCompletionJudge;
  readonly search?: BuiltinEvaluatorSearch;
  readonly readFaultEvents?: ReadEvaluatorFaultEvents;
}

interface EvaluatorModule {
  default?: Evaluator;
  createEvaluators?: (judge: BuiltinEvaluatorJudge, readFaultEvents?: ReadEvaluatorFaultEvents) => readonly Evaluator[];
  createResultJudgeEvaluators?: typeof import('./result-judges').createResultJudgeEvaluators;
  createTaskCompletionEvaluator?: (judge: TaskCompletionJudge) => Evaluator;
}

const load = createRequire(import.meta.url);

export function createBuiltinEvaluatorRegistry(dependencies: BuiltinEvaluatorDependencies | TaskCompletionJudge = {}) {
  const options = typeof dependencies === 'function' ? { taskCompletionJudge: dependencies } : dependencies;
  const { judge } = options;
  const taskCompletion = options.taskCompletionJudge ?? (judge && configuredTaskCompletionJudge(judge));
  const groups = new Map<string, readonly Evaluator[]>();
  return createEvaluatorRegistry(manifest.flatMap(({ entry, key, version, required, requiresJudge }) => {
    if (requiresJudge && !(entry === 'task-completion' ? taskCompletion : judge)) return [];
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry)) throw new Error('Invalid evaluator directory in registry');
    let evaluators = groups.get(entry);
    if (!evaluators) {
      const extension = load('./' + entry + '/index') as EvaluatorModule;
      const individual = entry === 'task-completion' && taskCompletion
        ? extension.createTaskCompletionEvaluator?.(taskCompletion) : extension.default;
      evaluators = individual ? [individual] : [];
      if (judge && extension.createEvaluators) evaluators = extension.createEvaluators(judge, options.readFaultEvents);
      if (judge && extension.createResultJudgeEvaluators) evaluators = extension.createResultJudgeEvaluators(judge, options.search);
      groups.set(entry, evaluators);
    }
    const evaluator = evaluators.find(item => item.key === key && item.version === version);
    if (!evaluator || typeof evaluator.evaluate !== 'function' || !Array.isArray(evaluator.required) ||
        evaluator.required.length !== required.length || !evaluator.required.every((kind, index) => kind === required[index])) {
      throw new Error(`Invalid builtin evaluator registration: ${entry}/${key}`);
    }
    return evaluator;
  }));
}
