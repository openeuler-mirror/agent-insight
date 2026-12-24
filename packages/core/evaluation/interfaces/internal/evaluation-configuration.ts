import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ApiError } from '../../../foundation/common/errors/safe-error';

export interface WeightedEvaluationPoint {
  readonly content: string;
  readonly weight: number;
}

export interface EvaluationConfiguration {
  readonly datasetType: 'routing' | 'outcome' | 'combined';
  readonly query?: string | null;
  readonly skill?: string;
  readonly skillVersion?: number | null;
  readonly expectedSkills?: readonly { readonly skill: string; readonly version: number | null }[];
  readonly routingIntent?: string | null;
  readonly routingAnchors?: readonly string[];
  readonly rootCauses?: readonly WeightedEvaluationPoint[];
  readonly keyActions?: readonly WeightedEvaluationPoint[];
  readonly id: string;
  readonly standardAnswer: string;
  readonly parseStatus: 'parsing' | 'completed' | 'failed';
  readonly editable: boolean;
  readonly extractedKeyActions?: readonly (WeightedEvaluationPoint & { readonly id: string; readonly controlFlowType: 'linear' })[];
  readonly error?: ApiError;
}

export interface EvaluationConfigurationRepository {
  list(context: WorkspaceContext): Promise<readonly EvaluationConfiguration[]>;
}
