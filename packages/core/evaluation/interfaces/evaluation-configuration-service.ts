import type { CallContext } from '../../foundation/common/context/call-context';
import type { ApiError } from '../../foundation/common/errors/safe-error';

export interface WeightedEvaluationPoint {
  readonly content: string;
  readonly weight: number;
}

export interface EvaluationConfigurationDraft {
  readonly datasetType: 'routing' | 'outcome' | 'combined';
  readonly query?: string | null;
  readonly skill?: string;
  readonly skillVersion?: number | null;
  readonly expectedSkills?: readonly { readonly skill: string; readonly version: number | null }[];
  readonly standardAnswer?: string;
  readonly documentContent?: string;
  readonly routingIntent?: string | null;
  readonly routingAnchors?: readonly string[];
  readonly rootCauses?: readonly WeightedEvaluationPoint[];
  readonly keyActions?: readonly WeightedEvaluationPoint[];
}

export interface EvaluationConfiguration extends Omit<EvaluationConfigurationDraft, 'documentContent'> {
  readonly id: string;
  readonly standardAnswer: string;
  readonly parseStatus: 'parsing' | 'completed' | 'failed';
  readonly editable: boolean;
  readonly extractedKeyActions?: readonly (WeightedEvaluationPoint & { readonly id: string; readonly controlFlowType: 'linear' })[];
  readonly error?: ApiError;
}

export interface BackfillRoutingRequest {
  readonly limit: number;
  readonly concurrency: number;
  readonly includeCompleted: boolean;
  readonly allUsers: boolean;
}

export interface RoutingBackfill {
  readonly processed: number;
  readonly updated: number;
  readonly failed: number;
  readonly remainingEstimate: number;
  readonly results: readonly ({ readonly id: string; readonly query: string } & (
    { readonly status: 'updated'; readonly intent: string; readonly anchors: readonly string[] } |
    { readonly status: 'failed'; readonly error: ApiError }
  ))[];
}

export interface EvaluationConfigurationService {
  list(context: CallContext): Promise<{ readonly items: readonly EvaluationConfiguration[]; readonly canBackfillAll: boolean }>;
  replace(context: CallContext, configs: readonly EvaluationConfigurationDraft[], key: string): Promise<void>;
  create(context: CallContext, draft: EvaluationConfigurationDraft, key: string): Promise<EvaluationConfiguration>;
  read(context: CallContext, id: string): Promise<EvaluationConfiguration>;
  reparse(context: CallContext, id: string, key: string): Promise<void>;
  backfill(context: CallContext, options: BackfillRoutingRequest, key: string): Promise<RoutingBackfill>;
}
