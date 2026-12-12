import type { Evaluator, EvaluatorDescriptor, EvaluatorRef, EvaluatorRegistry } from '../../../packages/core/evaluation/interfaces/evaluation-service';

function keyOf({ key, version }: EvaluatorRef): string {
  return JSON.stringify([key, version]);
}

export function createEvaluatorRegistry(evaluators: readonly Evaluator[], aliases: Readonly<Record<string, string>> = {}): EvaluatorRegistry {
  const entries = new Map<string, Evaluator>();
  const descriptors: EvaluatorDescriptor[] = [];
  for (const evaluator of evaluators) {
    const { key, version, required } = evaluator;
    const identity = keyOf(evaluator);
    if (!key || !version || entries.has(identity)) throw new Error('Invalid or duplicate evaluator identity');
    const descriptor = Object.freeze({ key, version, required: Object.freeze([...required]) });
    descriptors.push(descriptor);
    entries.set(identity, Object.freeze({ ...descriptor, usesModel: evaluator.usesModel, readsOptionalTrajectory: evaluator.readsOptionalTrajectory, evaluate: evaluator.evaluate.bind(evaluator) }));
  }
  for (const [alias, canonical] of Object.entries(aliases)) {
    for (const target of evaluators.filter(item => item.key === canonical)) {
      const ref = { key: alias, version: target.version };
      entries.set(keyOf(ref), { ...target, ...ref, async evaluate(context, input, reader) {
        const result = await target.evaluate(context, input, reader);
        return { ...result, evaluator: ref };
      } });
    }
  }
  const catalog = Object.freeze(descriptors);
  return {
    list: () => catalog,
    get: ref => entries.get(keyOf(ref)),
  };
}
