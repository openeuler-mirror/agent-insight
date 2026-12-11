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

export interface EvaluatorInput {
  readonly caseId: string;
  readonly taskInput?: string;
  readonly datasetInput?: string;
  readonly output?: EvaluationValue;
  readonly reference?: EvaluationValue;
  readonly trajectory?: EvaluationEvidence;
  readonly config?: EvaluationAsset;
  readonly matching?: EvaluatorRunSettings['matching'];
  readonly caseContext?: EvaluationCaseContext;
  readonly conversation?: EvaluationValue;
  readonly skillTrigger?: { readonly expected: boolean; readonly skillName: string };
  readonly faultInjectionType?: string;
}

interface ResultFields {
  readonly caseId: string;
  readonly evaluator: EvaluatorRef;
  readonly evidence?: Readonly<Record<string, unknown>>;
}

export type EvaluatorResult = ResultFields & (
  | { readonly status: 'scored'; readonly score: number; readonly minimum: number; readonly maximum: number }
  | { readonly status: 'unscored'; readonly score?: never; readonly reason: string }
);

export interface Evaluator extends EvaluatorDescriptor {
  evaluate(context: CallContext, input: EvaluatorInput, reader: EvaluationEvidenceReader): Promise<EvaluatorResult>;
}

export interface EvaluatorRegistry {
  list(): readonly EvaluatorDescriptor[];
  get(ref: EvaluatorRef): Evaluator | undefined;
}
