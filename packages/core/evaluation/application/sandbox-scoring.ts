import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { EvaluationEvidenceReader, Evaluator, EvaluatorRegistry, EvaluatorResult } from '../interfaces/evaluation-service';
import type { PinnedTrajectoryEvaluator } from '../interfaces/experiment-service';
import type { GradingItem, GradingSandbox } from '../interfaces/internal/grading-sandbox';
import { evaluateWithSettings } from './evaluator-attempts';

type Binding = Pick<GradingItem, 'custom' | 'requiresTrace'> & { sandbox: GradingSandbox };
type BoundEvaluator = Evaluator & { grading?: Binding };
type BoundRegistry = EvaluatorRegistry & { sandbox?: GradingSandbox };
export type CaseItem = Omit<GradingItem, 'ref'> & { evaluator: BoundEvaluator };

export async function prepareGrading(registry: BoundRegistry) {
  await registry.sandbox?.prepare?.();
}

function bind(evaluator: Evaluator, grading: Binding): BoundEvaluator {
  const { key, version } = evaluator;
  return { ...evaluator, grading, async evaluate(context, input, reader) {
    const { sandbox, ...selection } = grading;
    const [result] = await sandbox.grade(context, [{ ref: { key, version }, input, ...selection }], reader);
    return result;
  } };
}

export function sandboxRegistry(registry: EvaluatorRegistry, sandbox: GradingSandbox): BoundRegistry {
  return { sandbox, list: () => registry.list(), get(ref) {
    const evaluator = registry.get(ref);
    return evaluator && bind(evaluator, { sandbox });
  } };
}

export function bindCustomGrader(registry: BoundRegistry, evaluator: Evaluator, custom: PinnedTrajectoryEvaluator, requiresTrace = false) {
  return registry.sandbox ? bind(evaluator, { sandbox: registry.sandbox, custom, requiresTrace }) : evaluator;
}

// A bound evaluator already has per-item error handling inside the verifier.
export function isolateDirectFailure(evaluator: BoundEvaluator, failed: (error: unknown) => EvaluatorResult): Evaluator {
  if (evaluator.grading) return evaluator;
  return { ...evaluator, async evaluate(context, input, reader) {
    try { return await evaluator.evaluate(context, input, reader); }
    catch (error) {
      context.signal?.throwIfAborted();
      return failed(error);
    }
  } };
}

export async function scoreCaseItems(context: WorkspaceContext, entries: CaseItem[], reader: EvaluationEvidenceReader, source?: ArtifactRef,
  completed?: (result: EvaluatorResult, index: number) => Promise<void>) {
  const sandbox = entries[0]?.evaluator.grading?.sandbox;
  if (entries.some(entry => entry.evaluator.grading?.sandbox !== sandbox)) throw new Error('Mixed grading environments');
  if (sandbox) {
    const results = await sandbox.grade(context, entries.map(({ evaluator, ...job }) => ({
      ...job, ref: { key: evaluator.key, version: evaluator.version },
      custom: evaluator.grading?.custom, requiresTrace: evaluator.grading?.requiresTrace,
    })), reader, source);
    for (const [i, result] of results.entries()) await completed?.(result, i);
    return results;
  }
  const ordinaryReader = reader.readTeam ? { read: reader.read.bind(reader) } : reader;
  const results: EvaluatorResult[] = [];
  for (const { evaluator, input, settings, defaults } of entries) {
    const result = await evaluateWithSettings(context, evaluator, input,
      evaluator.key === 'preset-team-checks' ? reader : ordinaryReader, settings, defaults);
    await completed?.(result, results.length);
    results.push(result);
  }
  return results;
}
