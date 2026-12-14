import type { CallContext } from '../../foundation/common/context/call-context';
import type { EvaluatorResult } from './evaluation-service';

export type ExperimentFeedbackResult = EvaluatorResult & {
  readonly id: string;
  readonly traceId?: string;
};

export type ExperimentScoreAdjustment =
  | { readonly humanScore: number; readonly humanReason: string; readonly humanBy: string; readonly humanAt: string }
  | { readonly humanScore: null; readonly humanReason: null; readonly humanBy: null; readonly humanAt: null };

export type ExperimentManagedResult = ExperimentFeedbackResult & ExperimentScoreAdjustment;

export type HumanScoreChange =
  | { readonly humanScore: number; readonly humanReason: string }
  | { readonly humanScore: null };

export type ExperimentCommentScope =
  | { readonly kind: 'experiment' }
  | { readonly kind: 'case' | 'result'; readonly id: string };

export interface ExperimentComment {
  readonly id: string;
  readonly body: string;
  readonly author: string;
  readonly createdAt: string;
  readonly canDelete: boolean;
}

export interface ExperimentFeedbackTarget {
  readonly cases: readonly { readonly id: string }[];
  readonly results: readonly ExperimentFeedbackResult[];
}

export interface ExperimentFeedbackService {
  updateHumanScore(context: CallContext, experimentId: string, resultId: string, change: HumanScoreChange): Promise<ExperimentManagedResult>;
  listComments(context: CallContext, experimentId: string, scope: ExperimentCommentScope): Promise<{ readonly items: readonly ExperimentComment[] }>;
  createComment(context: CallContext, experimentId: string, scope: ExperimentCommentScope, body: string): Promise<ExperimentComment>;
  deleteComment(context: CallContext, experimentId: string, commentId: string): Promise<void>;
  withScoreAdjustments(context: CallContext, experimentId: string, results: readonly ExperimentFeedbackResult[]): Promise<readonly ExperimentManagedResult[]>;
}
