import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import type { CallContext, WorkspaceContext } from '../../foundation/common/context/call-context';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import { feedbackError } from '../validation/experiment-feedback-input';
import type { ExperimentFeedbackRepository, SavedScore, StoredComment } from '../interfaces/internal/experiment-feedback';
import type { ExperimentCommentScope } from '../interfaces/experiment-feedback-service';

type Scope = { projectId: string; workspaceId: string; ownerId: string; experimentId: string };
type ScopedTarget = Scope & { kind: ExperimentCommentScope['kind']; targetId: string };
type Result = Scope & { resultId: string };
interface CommentRow {
  comment_id: string;
  body: string;
  author_id: string;
  created_at: string;
}
interface ScoreRow {
  result_id: string;
  score: string;
  reason: string;
  reviewer_id: string;
  reviewed_at: string;
}

const ownership = 'project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND experiment_id=$4';
const values = (a: Scope) => [a.projectId, a.workspaceId, a.ownerId, a.experimentId];
const resultValues = (a: Result) => [...values(a), a.resultId];
const targetValues = (a: ScopedTarget) => [...values(a), a.kind, a.targetId];
const deleteValues = (a: Scope & { commentId: string }) => [...values(a), a.commentId];

// A changed score invalidates the saved diagnosis for all target Skills on that experiment.
export const invalidateTraceReviews = statement<'write', Scope, never>('write', 'evaluation.invalidate-trace-reviews',
  `UPDATE evaluation_trace_skill_reviews SET stale=1 WHERE ${ownership} AND stale=0`, values);

const selectComments = statement<'read', ScopedTarget, CommentRow>('read', 'evaluation.list-experiment-comments',
  'SELECT comment_id, body, author_id, created_at FROM evaluation_experiment_comments WHERE ' + ownership +
    ' AND target_kind=$5 AND target_id=$6 ORDER BY created_at, comment_id LIMIT 500', targetValues);
const insertComment = statement<'write', ScopedTarget & { comment: StoredComment }, never>('write', 'evaluation.add-experiment-comment',
  'INSERT INTO evaluation_experiment_comments (project_id, workspace_id, owner_id, experiment_id, target_kind, target_id, comment_id, body, author_id, created_at) ' +
    'VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
  a => [...targetValues(a), a.comment.id, a.comment.body, a.comment.author, a.comment.createdAt], { utcParams: [10] });
const removeComment = statement<'write', Scope & { commentId: string }, never>('write', 'evaluation.delete-experiment-comment',
  'DELETE FROM evaluation_experiment_comments WHERE ' + ownership + ' AND comment_id=$5 AND author_id=$3', deleteValues);
const selectScores = statement<'read', Scope & { resultIds: readonly string[] }, ScoreRow>('read', 'evaluation.read-experiment-adjustments',
  'SELECT result_id, score, reason, reviewer_id, reviewed_at FROM evaluation_experiment_score_adjustments WHERE ' + ownership +
    ' AND result_id=ANY($5::text[])', a => [...values(a), a.resultIds]);
const lockExperiment = statement<'lock', Scope, { experiment_id: string }>('lock', 'evaluation.lock-feedback-experiment',
  'SELECT experiment_id FROM evaluation_experiments WHERE ' + ownership + ' AND deleted_at IS NULL', values);
const scoreValues = (a: Result & { score: SavedScore }) =>
  [...resultValues(a), a.score.humanScore, a.score.humanReason, a.score.humanBy, a.score.humanAt];
const insertScore = statement<'write', Result & { score: SavedScore }, never>('write', 'evaluation.insert-experiment-adjustment',
  'INSERT INTO evaluation_experiment_score_adjustments (project_id, workspace_id, owner_id, experiment_id, result_id, score, reason, reviewer_id, reviewed_at) ' +
    'VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', scoreValues, { utcParams: [9] });
const updateScore = statement<'write', Result & { score: SavedScore }, never>('write', 'evaluation.update-experiment-adjustment',
  'UPDATE evaluation_experiment_score_adjustments SET score=$6, reason=$7, reviewer_id=$8, reviewed_at=$9 WHERE '
    + ownership + ' AND result_id=$5', scoreValues, { utcParams: [9] });
const removeScore = statement<'write', Result, never>('write', 'evaluation.clear-experiment-adjustment',
  'DELETE FROM evaluation_experiment_score_adjustments WHERE ' + ownership + ' AND result_id=$5', resultValues);

export function createExperimentFeedbackPostgresql(runner: TransactionRunner<WorkspaceContext>): ExperimentFeedbackRepository {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.experiment-feedback');
  const listCommentsOperation = storage.snapshot('list-comments',
    async (session, ctx, experimentId: string, scope: ExperimentCommentScope) =>
      (await session.query(selectComments, targetKey(ctx, experimentId, scope)))
      .map(row => ({ id: row.comment_id, body: row.body, author: row.author_id,
        createdAt: new Date(row.created_at).toISOString(), scope })));
  const addCommentOperation = storage.transaction('add-comment',
    async (session, ctx, experimentId: string, comment: StoredComment) => {
      await session.execute(insertComment, { ...targetKey(ctx, experimentId, comment.scope), comment });
    });
  const deleteCommentOperation = storage.transaction('delete-comment',
    async (session, ctx, experimentId: string, commentId: string) =>
      (await session.execute(removeComment, { ...key(ctx, experimentId), commentId })).affectedRows > 0);
  const setScoreOperation = storage.transaction('set-score',
    async (
      session, _context,
      result: { resultId: string; projectId: string; workspaceId: string; ownerId: string; experimentId: string; },
      score: { readonly humanScore: number; readonly humanReason: string; readonly humanBy: string; readonly humanAt: string; } | null,
    ) => {
      if (!(await session.lockRows(lockExperiment, result, 'exclusive')).length) {
        throw feedbackError('EXPERIMENT_FEEDBACK_TARGET_NOT_FOUND', 'not-found', '未找到该实验的反馈目标。');
      }
      if (score) {
        const statementInput = { ...result, score };
        if (!(await session.execute(updateScore, statementInput)).affectedRows) await session.execute(insertScore, statementInput);
      } else await session.execute(removeScore, result);
      await session.execute(invalidateTraceReviews, result);
    });
  const scoresOperation = storage.snapshot('scores',
    async (session, ctx, experimentId: string, resultIds: readonly string[]) =>
      new Map((await session.query(selectScores, { ...key(ctx, experimentId), resultIds }))
      .map(row => [row.result_id, { humanScore: Number(row.score), humanReason: row.reason,
        humanBy: row.reviewer_id, humanAt: new Date(row.reviewed_at).toISOString() }])));

  function workspace(context: CallContext): WorkspaceContext {
    const workspaceId = 'workspaceId' in context && context.workspaceId;
    if (typeof workspaceId !== 'string' || !workspaceId) {
      throw feedbackError('PROJECT_FORBIDDEN', 'forbidden', '没有该项目的访问权限。');
    }
    return { ...context, workspaceId };
  }

  function key(context: WorkspaceContext, experimentId: string): Scope {
    return { projectId: context.projectId, workspaceId: context.workspaceId, ownerId: context.principalId, experimentId };
  }

  function targetKey(context: WorkspaceContext, experimentId: string, scope: ExperimentCommentScope): ScopedTarget {
    return { ...key(context, experimentId), kind: scope.kind, targetId: scope.kind === 'experiment' ? '' : scope.id };
  }

  return {
    async listComments(context, experimentId, scope) {
      const ctx = workspace(context);
      return listCommentsOperation(ctx, experimentId, scope);
    },
    async addComment(context, experimentId, comment) {
      const ctx = workspace(context);
      await addCommentOperation(ctx, experimentId, comment);
    },
    async deleteComment(context, experimentId, commentId) {
      const ctx = workspace(context);
      return deleteCommentOperation(ctx, experimentId, commentId);
    },
    async setScore(context, experimentId, resultId, score) {
      const ctx = workspace(context);
      const result = { ...key(ctx, experimentId), resultId };
      await setScoreOperation(ctx, result, score);
    },
    async scores(context, experimentId, resultIds) {
      if (!resultIds.length) return new Map();
      const ctx = workspace(context);
      return scoresOperation(ctx, experimentId, resultIds);
    },
  };
}
