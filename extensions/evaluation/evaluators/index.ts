import { createRequire } from 'node:module';
import { createEvaluatorRegistry } from '../../../packages/core/evaluation/application/evaluator-registry';
import type { Evaluator } from '../../../packages/core/evaluation/evaluation-service';
import manifest from './registry.json';

const load = createRequire(import.meta.url);

export function createBuiltinEvaluatorRegistry() {
  return createEvaluatorRegistry(manifest.map(({ entry, key, version, required }) => {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry)) throw new Error('Invalid evaluator directory in registry');
    const evaluator = (load('./' + entry + '/index') as { default?: Evaluator }).default;
    if (!evaluator || typeof evaluator.evaluate !== 'function' || !Array.isArray(evaluator.required) || evaluator.key !== key || evaluator.version !== version ||
       evaluator.required.length !== required.length || !evaluator.required.every((kind, index) => kind === required[index])) {
      throw new Error(`Invalid builtin evaluator registration: ${entry}`);
    }
    return evaluator;
  }));
}
