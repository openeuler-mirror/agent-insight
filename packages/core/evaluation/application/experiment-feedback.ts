import { randomUUID } from 'node:crypto';
import type { CallContext } from '../../foundation/common/context/call-context';
import type {
  ExperimentComment, ExperimentCommentScope, ExperimentFeedbackService, ExperimentFeedbackTarget, ExperimentScoreAdjustment,
} from '../interfaces/experiment-feedback-service';
import { experimentCommentBody, feedbackError, parseHumanScoreChange } from '../validation/experiment-feedback-input';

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

const cleared = { humanScore: null, humanReason: null, humanBy: null, humanAt: null } as const;
const notFound = () => feedbackError('EXPERIMENT_FEEDBACK_TARGET_NOT_FOUND', 'not-found', '未找到该实验的反馈目标。');

function visibleComment(context: CallContext, { id, body, author, createdAt }: StoredComment): ExperimentComment {
  return { id, body, author, createdAt, canDelete: context.principalId === author };
}

function requireScope(target: ExperimentFeedbackTarget, scope: ExperimentCommentScope) {
  if (scope.kind === 'experiment') return;
  const rows = scope.kind === 'case' ? target.cases : target.results;
  if (!rows.some(row => row.id === scope.id)) throw notFound();
}

export function createExperimentFeedback(
  readManagedCases: (context: CallContext, experimentId: string, caseId?: string) => Promise<ExperimentFeedbackTarget>,
  repository: ExperimentFeedbackRepository,
): ExperimentFeedbackService {
  return {
    async updateHumanScore(context, experimentId, resultId, change) {
      const parsed = parseHumanScoreChange(change);
      const target = await readManagedCases(context, experimentId);
      const result = target.results.find(item => item.id === resultId);
      if (!result) throw notFound();
      if (result.status !== 'scored') throw feedbackError('EXPERIMENT_FEEDBACK_NOT_SCORED', 'conflict', '只能调整已评分的结果。');
      const adjustment = parsed.humanScore === null ? null : { ...parsed, humanBy: context.principalId, humanAt: new Date().toISOString() };
      await repository.setScore(context, experimentId, resultId, adjustment);
      return { ...result, ...(adjustment ?? cleared) };
    },
    async listComments(context, experimentId, scope) {
      requireScope(await readManagedCases(context, experimentId, scope.kind === 'case' ? scope.id : undefined), scope);
      const comments = await repository.listComments(context, experimentId, scope);
      return { items: comments.map(comment => visibleComment(context, comment)) };
    },
    async createComment(context, experimentId, scope, body) {
      requireScope(await readManagedCases(context, experimentId, scope.kind === 'case' ? scope.id : undefined), scope);
      const comment = { id: randomUUID(), body: experimentCommentBody(body), scope, author: context.principalId, createdAt: new Date().toISOString() };
      await repository.addComment(context, experimentId, comment);
      return visibleComment(context, comment);
    },
    async deleteComment(context, experimentId, commentId) {
      await readManagedCases(context, experimentId);
      if (!await repository.deleteComment(context, experimentId, commentId)) throw notFound();
    },
    async withScoreAdjustments(context, experimentId, results) {
      const scores = await repository.scores(context, experimentId, results.filter(result => result.status === 'scored').map(result => result.id));
      return results.map(result => ({ ...result, ...(result.status === 'scored' ? scores.get(result.id) ?? cleared : cleared) }));
    },
  };
}
