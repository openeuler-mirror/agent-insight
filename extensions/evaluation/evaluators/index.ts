import { createEvaluatorRegistry } from '../../../packages/core/evaluation/application/evaluator-registry';
import type { Evaluator } from '../../../packages/core/evaluation/evaluation-service';
import { rouge } from './rouge';
import { exactMatch } from './exact-match';
import { entityF1 } from './entity-f1';
import manifest from './registry.json';

const entries = new Map<string, Evaluator>([
  ['rouge', rouge], ['exact-match', exactMatch], ['entity-f1', entityF1],
]);

export function createBuiltinEvaluatorRegistry() {
  return createEvaluatorRegistry(manifest.map(({ entry, key, version, required }) => {
    const evaluator = entries.get(entry);
    if (!evaluator || evaluator.key !== key || evaluator.version !== version ||
       evaluator.required.length !== required.length || !evaluator.required.every((kind, index) => kind === required[index])) {
      throw new Error(`Invalid builtin evaluator registration: ${entry}`);
    }
    return evaluator;
  }));
}
