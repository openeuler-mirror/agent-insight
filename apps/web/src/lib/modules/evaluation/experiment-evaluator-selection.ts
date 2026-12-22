import type { DatasetVersion, EvaluatorDescriptor, EvaluatorRef, ExperimentEvidence } from '../../api/modules/evaluation/evaluation';
import { hasEvaluationCatalog } from './experiment-reference-import';

export type ExperimentEvaluatorMode = 'score_only' | 'execute_then_score' | 'watch' | 'comparison';
const completion = 'preset-agent-task-completion';
const completionNoReference = 'preset-task-completion-no-ref';
const watchEvaluators = new Set([completion, 'preset-agent-trace-quality']);
const catalogEvaluators = new Set(['preset-agent-tool-selection', 'preset-agent-tool-utilization']);

interface CaseForEvaluatorSelection {
  readonly id: string;
  readonly expectedOutput: string;
  readonly values?: Record<string, unknown>;
}

export interface ExperimentEvaluatorContext {
  readonly mode: ExperimentEvaluatorMode;
  readonly allowTrajectory: boolean;
  readonly hasDataset: boolean;
  readonly reliabilityDataset: boolean;
  readonly caseCount: number;
  readonly referenceCount: number;
  readonly catalogCount: number;
}

export interface ExperimentEvaluatorIssue {
  readonly code: 'watchUnsupported' | 'comparisonTrajectory' | 'comparisonReference' | 'trajectoryUnsupported' |
    'reliabilityDataset' | 'caseRequired' | 'referencesMissing' | 'catalogsMissing' | 'versionUnavailable' |
    'conflictingCompletion' | 'selectionLimit';
  readonly missing?: number;
  readonly total?: number;
}

export function evaluatorSelectionContext({ mode, allowTrajectory, datasetKind, cases, mappings }: {
  mode: ExperimentEvaluatorMode;
  allowTrajectory: boolean;
  datasetKind?: DatasetVersion['datasetKind'];
  cases: readonly CaseForEvaluatorSelection[];
  mappings: ReadonlyMap<string, ExperimentEvidence>;
}): ExperimentEvaluatorContext {
  const selected = mode === 'score_only' || mode === 'watch' ? cases.filter(item => mappings.has(item.id)) : cases;
  const hasReference = ({ id, expectedOutput }: CaseForEvaluatorSelection) =>
    Boolean((mappings.get(id)?.referenceOutput ?? expectedOutput).trim());
  const hasCatalog = ({ id, values }: CaseForEvaluatorSelection) =>
    Boolean(mappings.get(id)?.contextSource || (values && hasEvaluationCatalog(values)));
  return {
    mode, allowTrajectory, hasDataset: datasetKind !== undefined, reliabilityDataset: datasetKind === 'reliability',
    caseCount: selected.length,
    referenceCount: mode === 'watch' ? 0 : selected.filter(hasReference).length,
    catalogCount: mode === 'watch' ? 0 : selected.filter(hasCatalog).length,
  };
}

export function sameEvaluator(left: EvaluatorRef, right: EvaluatorRef) {
  return left.key === right.key && left.version === right.version;
}

export function refreshExperimentEvaluators(
  previous: readonly EvaluatorDescriptor[], current: readonly EvaluatorDescriptor[], selected: readonly EvaluatorRef[],
): EvaluatorDescriptor[] {
  const available = new Set(current.map(item => item.key));
  const selectedVersions = previous.filter(item => available.has(item.key) &&
    selected.some(ref => sameEvaluator(item, ref)) && !current.some(ref => sameEvaluator(item, ref)));
  return [...current, ...selectedVersions];
}

export function requiresExperimentToolCatalog(key: string) {
  return catalogEvaluators.has(key);
}

export function conflictsWithSelectedCompletion(key: string, selected: readonly EvaluatorRef[]) {
  const other = key === completion ? completionNoReference : key === completionNoReference ? completion : undefined;
  return other !== undefined && selected.some(item => item.key === other);
}

export function evaluatorSelectionIssue(evaluator: EvaluatorDescriptor, context: ExperimentEvaluatorContext): ExperimentEvaluatorIssue | undefined {
  const { key, version, required } = evaluator;
  const needsTrajectory = required.includes('trajectory');
  const needsReference = required.includes('reference');
  const needsCatalog = requiresExperimentToolCatalog(key);

  if (context.mode === 'watch') {
    return version === '1.0.0' && watchEvaluators.has(key) ? undefined : { code: 'watchUnsupported' };
  }
  if (context.mode === 'comparison') {
    if (key === completion && version === '1.0.0') return undefined;
    if (needsTrajectory) return { code: 'comparisonTrajectory' };
    if (needsReference && !context.hasDataset) return { code: 'comparisonReference' };
    return undefined;
  }
  if (needsTrajectory && !context.allowTrajectory) return { code: 'trajectoryUnsupported' };
  if (key === 'preset-ras-reliability-detection-recovery' && !context.reliabilityDataset) return { code: 'reliabilityDataset' };
  if ((needsReference || needsCatalog) && !context.caseCount) return { code: 'caseRequired' };
  if (needsReference && context.referenceCount < context.caseCount) {
    return { code: 'referencesMissing', missing: context.caseCount - context.referenceCount, total: context.caseCount };
  }
  if (needsCatalog && context.catalogCount < context.caseCount) {
    return { code: 'catalogsMissing', missing: context.caseCount - context.catalogCount, total: context.caseCount };
  }
}

export function selectedEvaluatorIssue(catalog: readonly EvaluatorDescriptor[], selected: readonly EvaluatorRef[],
  context: ExperimentEvaluatorContext): ExperimentEvaluatorIssue | undefined {
  for (const reference of selected) {
    const evaluator = catalog.find(item => sameEvaluator(item, reference));
    if (!evaluator) return { code: 'versionUnavailable' };
    const issue = evaluatorSelectionIssue(evaluator, context);
    if (issue) return issue;
    if (conflictsWithSelectedCompletion(reference.key, selected)) return { code: 'conflictingCompletion' };
  }
}
