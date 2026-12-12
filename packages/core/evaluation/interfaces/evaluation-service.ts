import type { CallContext } from '../../foundation/common/context/call-context';

export type EvaluationValue =
  null | boolean | number | string | readonly EvaluationValue[] | { readonly [key: string]: EvaluationValue };
export type EvaluationEvidenceKind = 'output' | 'reference' | 'trajectory';

export interface EvaluationAsset {
  readonly id: string;
  readonly revision: string;
  readonly digest: string;
}

export interface EvaluationEvidence {
  readonly artifact: EvaluationAsset;
  readonly traceId?: string;
}

export interface EvaluationEvidenceReader {
  read(context: CallContext, evidence: EvaluationEvidence, cursor?: string): Promise<{
    readonly items: readonly EvaluationValue[];
    readonly nextCursor?: string;
  }>;
}

export interface EvaluatorRef {
  readonly key: string;
  readonly version: string;
}

export interface EvaluatorDescriptor extends EvaluatorRef {
  readonly required: readonly EvaluationEvidenceKind[];
  readonly name?: string;
  readonly description?: string;
  readonly source?: 'custom';
}

export interface EvaluatorRunSettings extends EvaluatorRef {
  readonly timeoutSeconds?: number;
  readonly maxRetries?: number;
  readonly matching?: Readonly<Record<string, boolean | number | string>>;
}

export interface EvaluationCapability {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: EvaluationValue;
}

export interface EvaluationCaseContext {
  readonly availableTools: readonly EvaluationCapability[];
  readonly availableSkills?: readonly EvaluationCapability[];
}

export interface DatasetReferencePointCache {
  read(context: CallContext, datasetId: string, caseId: string, answer: string): Promise<readonly string[] | undefined>;
  record(context: CallContext, datasetId: string, caseId: string, answer: string, points: readonly string[]): Promise<readonly string[]>;
}

/** Skill evidence captured with a trajectory job, including the rubric used by that run. */
export interface EvaluatedSkill {
  name: string;
  version: number;
  content: string;
  actions: { id: string; content: string; weight: number; controlFlowType: string; groupId?: string;
    condition?: string; branchLabel?: string; loopCondition?: string; expectedMinCount?: number; expectedMaxCount?: number }[];
}

export interface EvaluatorInput {
  readonly source?: 'ordinary_experiment';
  readonly frozenSkills?: readonly EvaluatedSkill[];
  /** Stops the per-score deadline before optional Skill diagnostics. Cancellation still applies. */
  readonly scoringComplete?: () => void;
  readonly referenceDatasetId?: string;
  readonly caseId: string;
  /** Present when the experiment owns the retry budget. Feedback is scoped to this evaluator attempt. */
  readonly retry?: { readonly repairPrompt?: string };
  readonly taskInput?: string;
  readonly allowMissingReference?: boolean;
  readonly referencePoints?: readonly string[];
  readonly referenceTrajectory?: string;
  readonly evaluationFocus?: string;
  readonly datasetInput?: string;
  readonly output?: EvaluationValue;
  readonly reference?: EvaluationValue;
  readonly trajectory?: EvaluationEvidence;
  readonly config?: EvaluationAsset;
  readonly matching?: EvaluatorRunSettings['matching'];
  readonly caseContext?: EvaluationCaseContext;
  readonly conversation?: EvaluationValue;
  readonly skillTrigger?: { readonly expected: boolean; readonly skillName: string; readonly reason?: string;
    readonly frozenDecision?: EvaluationValue;
    readonly decision?: { readonly triggered: boolean; readonly competingSkill?: string } };
  readonly faultInjectionType?: string;
}

interface ResultFields {
  readonly caseId: string;
  readonly evaluator: EvaluatorRef;
  readonly evaluationTraceId?: string;
  readonly rawAnalysis?: Readonly<Record<string, unknown>>;
  readonly evidence?: Readonly<Record<string, unknown>>;
}

export type EvaluatorResult = ResultFields & (
  | { readonly status: 'scored'; readonly score: number; readonly minimum: number; readonly maximum: number }
  | { readonly status: 'unscored'; readonly score?: never; readonly reason: string; readonly failureCode?: string }
);

export interface Evaluator extends EvaluatorDescriptor {
  readonly usesModel?: boolean;
  readonly readsOptionalTrajectory?: boolean;
  evaluate(context: CallContext, input: EvaluatorInput, reader: EvaluationEvidenceReader): Promise<EvaluatorResult>;
}

export interface EvaluatorRegistry {
  list(): readonly EvaluatorDescriptor[];
  get(ref: EvaluatorRef): Evaluator | undefined;
}
