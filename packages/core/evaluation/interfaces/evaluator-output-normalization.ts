import type { EvaluatorOutput } from './evaluator-output';

/** Normalizes advisory model output into the public evaluator result contract. */
export type NormalizeEvaluatorOutput = (raw: unknown) => EvaluatorOutput;

export { normalizeEvaluatorOutput } from '../application/evaluator-output-normalization';
