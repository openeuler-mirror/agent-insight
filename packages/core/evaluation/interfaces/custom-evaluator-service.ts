import type { CallContext } from '../../foundation/common/context/call-context';

export const evaluatorSkillPackageLimit = 10 * 1024 ** 2;

export type EvaluationSkillReference =
  | { readonly kind: 'library'; readonly name: string; readonly version: number; readonly sourceOwner?: string | null }
  | { readonly kind: 'local'; readonly name: string; readonly importToken: string }
  | { readonly kind: 'snapshot'; readonly name: string; readonly snapshotHash: string; readonly source?: EvaluatorSkillSource };

export type EvaluatorSkillSource =
  | { readonly kind: 'library'; readonly version: number; readonly sourceOwner?: string | null }
  | { readonly kind: 'local'; readonly folder?: string };

interface Definition {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly category: 'res' | 'traj';
  readonly status: 'draft' | 'ready';
  readonly pointsDef?: readonly { readonly label: string; readonly note?: string }[];
}

export type CustomEvaluator = Definition & (
  | { readonly evaluatorType: 'LLM'; readonly llmConfig: {
    readonly systemPrompt: string; readonly userPrompt?: string; readonly model?: string; readonly skills?: readonly EvaluationSkillReference[];
  } }
  | { readonly evaluatorType: 'Code'; readonly codeConfig: {
    readonly language: 'python' | 'javascript'; readonly scoreMode: '0-100' | '0-1' | 'pass-fail'; readonly sourceCode: string;
  } }
);

export interface CustomEvaluatorCollection {
  readonly revision: string;
  readonly evaluators: readonly CustomEvaluator[];
}

export interface CustomEvaluatorVersion {
  readonly id: string;
  readonly version: number;
  readonly evaluator: CustomEvaluator;
  readonly note?: string;
}

export interface CustomEvaluatorVersionView {
  readonly revision: string;
  readonly readOnly: boolean;
  readonly versions: readonly Omit<CustomEvaluatorVersion, 'evaluator'>[];
  readonly selected: CustomEvaluatorVersion;
  readonly publishedVersion?: number;
}

export interface PublishCustomEvaluator {
  readonly evaluator: CustomEvaluator;
  readonly baseVersion: number;
  readonly note?: string;
}

export interface EvaluatorSkillUpload {
  readonly path: string;
  readonly bytes: Uint8Array;
}

export interface EvaluatorSkillFile {
  readonly path: string;
  readonly size: number;
  readonly text: boolean;
}

export interface EvaluatorSkillFiles {
  readonly files: readonly EvaluatorSkillFile[];
  readonly file?: {
    readonly path: string;
    readonly isText: boolean;
    readonly size: number;
    readonly content?: string;
    readonly truncated?: boolean;
  };
}

export interface CustomEvaluatorService {
  stageSkill(context: CallContext, files: readonly EvaluatorSkillUpload[]): Promise<{
    readonly name: string; readonly importToken: string; readonly files: readonly EvaluatorSkillFile[];
  }>;
  readStagedSkill(context: CallContext, token: string, path?: string): Promise<EvaluatorSkillFiles>;
  readSavedSkill(context: CallContext, evaluatorId: string, name: string, version?: string, path?: string): Promise<EvaluatorSkillFiles>;
  readExecutionSkill?(context: CallContext, evaluatorId: string, name: string, version: string): Promise<readonly EvaluatorSkillUpload[]>;
  list(context: CallContext): Promise<CustomEvaluatorCollection>;
  replace(context: CallContext, evaluators: readonly CustomEvaluator[], expectedRevision: string): Promise<CustomEvaluatorCollection>;
  versions(context: CallContext, id: string, version?: string): Promise<CustomEvaluatorVersionView>;
  publish(context: CallContext, id: string, input: PublishCustomEvaluator, expectedRevision: string): Promise<CustomEvaluatorVersionView>;
}
