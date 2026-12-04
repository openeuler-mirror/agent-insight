import { randomUUID } from 'node:crypto';
import type { CallContext } from '../../foundation/common/context/call-context';
import { experimentCommentBody, feedbackError, parseHumanScoreChange } from '../validation/experiment-feedback-input';
import type {
  ExperimentComment, ExperimentCommentScope, ExperimentFeedbackService, ExperimentFeedbackTarget, ExperimentScoreAdjustment,
} from '../interfaces/experiment-feedback-service';

interface StoredComment extends Omit<ExperimentComment, 'canDelete'> {
  readonly scope: ExperimentCommentScope;
}

interface ExperimentFeedbackState {
  readonly scores: Map<string, ExperimentScoreAdjustment>;
  readonly comments: Map<string, StoredComment>;
}

const cleared = { humanScore: null, humanReason: null, humanBy: null, humanAt: null } as const;
const notFound = () => feedbackError('EXPERIMENT_FEEDBACK_TARGET_NOT_FOUND', 'not-found', '未找到该实验的反馈目标。');

function visibleComment(context: CallContext, { id, body, author, createdAt }: StoredComment): ExperimentComment {
  return { id, body, author, createdAt, canDelete: context.principalId === author };
}

function isSameScope(left: ExperimentCommentScope, right: ExperimentCommentScope) {
  return left.kind === 'experiment' ? right.kind === 'experiment' : right.kind === left.kind && left.id === right.id;
}

function requireScope(target: ExperimentFeedbackTarget, scope: ExperimentCommentScope) {
  if (scope.kind === 'experiment') return;
  const rows = scope.kind === 'case' ? target.cases : target.results;
  if (!rows.some(row => row.id === scope.id)) throw notFound();
}

export function createExperimentFeedbackMock(
  readManagedCases: (context: CallContext, experimentId: string, caseId?: string) => Promise<ExperimentFeedbackTarget>,
): ExperimentFeedbackService {
  const states = new Map<string, ExperimentFeedbackState>();

  function stateKey(context: CallContext, experimentId: string) {
    return JSON.stringify([context.projectId, context.principalId, experimentId]);
  }

  function forWrite(context: CallContext, experimentId: string) {
    const key = stateKey(context, experimentId);
    let existing = states.get(key);
    if (!existing) {
      existing = { scores: new Map(), comments: new Map() };
      states.set(key, existing);
    }
    return existing;
  }

  return {
    async updateHumanScore(context, experimentId, resultId, change) {
      const parsed = parseHumanScoreChange(change);
      const target = await readManagedCases(context, experimentId);
      const result = target.results.find(item => item.id === resultId);
      if (!result) throw notFound();
      if (result.status !== 'scored') {
        throw feedbackError('EXPERIMENT_FEEDBACK_NOT_SCORED', 'conflict', '只能调整已评分的结果。');
      }
      const key = stateKey(context, experimentId);
      if (parsed.humanScore === null) {
        states.get(key)?.scores.delete(resultId);
        return { ...result, ...cleared };
      }
      const adjustment = { ...parsed, humanBy: context.principalId, humanAt: new Date().toISOString() };
      forWrite(context, experimentId).scores.set(resultId, adjustment);
      return { ...result, ...adjustment };
    },
    async listComments(context, experimentId, scope) {
      requireScope(await readManagedCases(context, experimentId, scope.kind === 'case' ? scope.id : undefined), scope);
      const comments = states.get(stateKey(context, experimentId))?.comments;
      const items = [...(comments?.values() ?? [])].filter(comment => isSameScope(comment.scope, scope))
        .map(comment => visibleComment(context, comment));
      return { items };
    },
    async createComment(context, experimentId, scope, body) {
      requireScope(await readManagedCases(context, experimentId, scope.kind === 'case' ? scope.id : undefined), scope);
      const comment = { id: randomUUID(), body: experimentCommentBody(body), scope, author: context.principalId, createdAt: new Date().toISOString() };
      forWrite(context, experimentId).comments.set(comment.id, comment);
      return visibleComment(context, comment);
    },
    async deleteComment(context, experimentId, commentId) {
      await readManagedCases(context, experimentId);
      const comments = states.get(stateKey(context, experimentId))?.comments;
      const comment = comments?.get(commentId);
      if (!comments || !comment || comment.author !== context.principalId) throw notFound();
      comments.delete(commentId);
    },
    async withScoreAdjustments(context, experimentId, results) {
      const scores = states.get(stateKey(context, experimentId))?.scores;
      return results.map(result => ({ ...result, ...(result.status === 'scored' ? scores?.get(result.id) ?? cleared : cleared) }));
    },
  };
}
