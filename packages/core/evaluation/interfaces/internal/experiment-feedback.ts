import type { CallContext } from '../../../foundation/common/context/call-context';
import type { ExperimentComment, ExperimentCommentScope, ExperimentScoreAdjustment } from '../experiment-feedback-service';

export interface StoredComment extends Omit<ExperimentComment, 'canDelete'> {
  readonly scope: ExperimentCommentScope;
}

export type SavedScore = Extract<ExperimentScoreAdjustment, { humanScore: number }>;

export interface ExperimentFeedbackRepository {
  listComments(context: CallContext, experimentId: string, scope: ExperimentCommentScope): Promise<readonly StoredComment[]>;
  addComment(context: CallContext, experimentId: string, comment: StoredComment): Promise<void>;
  deleteComment(context: CallContext, experimentId: string, commentId: string): Promise<boolean>;
  setScore(context: CallContext, experimentId: string, resultId: string, score: SavedScore | null): Promise<void>;
  scores(context: CallContext, experimentId: string, resultIds: readonly string[]): Promise<ReadonlyMap<string, SavedScore>>;
}
