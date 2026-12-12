import { createHash } from 'node:crypto';
import type { CallContext, WorkspaceContext } from '../../foundation/common/context/call-context';
import type { EvaluatorRef } from '../interfaces/evaluation-service';
import type { ExperimentFeedbackTarget } from '../interfaces/experiment-feedback-service';
import { feedbackError } from '../validation/experiment-feedback-input';
import { createExperimentFeedback } from './experiment-feedback';
import type { NativeBenchmarkExperiment, NativeBenchmarkRecords } from '../interfaces/internal/benchmark-native-records';

export function harborAdditionalResultId(runId: string, ref: EvaluatorRef) {
  const hash = createHash('sha256').update(JSON.stringify([runId, ref.key, ref.version])).digest('hex');
  return 'harbor-result-' + hash;
}

export function createHarborFeedback(records: NativeBenchmarkRecords, target: (
  context: WorkspaceContext, id: string,
) => Promise<ExperimentFeedbackTarget>) {
  function workspace(context: CallContext): WorkspaceContext {
    if (!('workspaceId' in context) || typeof context.workspaceId !== 'string') {
      throw feedbackError('PROJECT_FORBIDDEN', 'forbidden', '没有该项目的访问权限。');
    }
    return { ...context, workspaceId: context.workspaceId };
  }
  function requireExperiment(record: NativeBenchmarkExperiment) {
    if (record.deletedAt || record.experiment.plan.adapterKey !== 'harbor') {
      throw feedbackError('EXPERIMENT_FEEDBACK_TARGET_NOT_FOUND', 'not-found', '未找到该实验的反馈目标。');
    }
  }
  function storage(record: NativeBenchmarkExperiment) {
    return record.feedback ??= { comments: [], scores: {} };
  }
  return createExperimentFeedback((context, id) => target(workspace(context), id), {
    async listComments(context, id, scope) {
      const record = await records.getExperiment(workspace(context), id);
      requireExperiment(record);
      return (record.feedback?.comments ?? []).filter(comment => comment.scope.kind === scope.kind &&
        (scope.kind === 'experiment' || 'id' in comment.scope && comment.scope.id === scope.id)).slice(0, 500);
    },
    async addComment(context, id, comment) {
      await records.changeExperiment(workspace(context), id, (record, rows) => {
        requireExperiment(record);
        const scope = comment.scope;
        if (scope.kind === 'case' && !(record.experiment.plan.reliability
          ? rows.some(row => !row.superseded && row.result.caseId === scope.id)
          : record.experiment.plan.caseIds.includes(scope.id)) ||
            scope.kind === 'result' && !rows.some(row => !row.superseded && (
              row.result.execution.submissionSource === 'legacy' && row.result.evaluation?.evaluationId === scope.id ||
              row.additionalEvaluation?.results.some(result => harborAdditionalResultId(row.result.execution.runId, result.evaluator) === scope.id)))) {
          throw feedbackError('EXPERIMENT_FEEDBACK_TARGET_NOT_FOUND', 'not-found', '未找到该实验的反馈目标。');
        }
        storage(record).comments.push(comment);
        return { value: undefined };
      });
    },
    async deleteComment(context, id, commentId) {
      return records.changeExperiment(workspace(context), id, record => {
        requireExperiment(record);
        const comments = record.feedback?.comments;
        const index = comments?.findIndex(comment => comment.id === commentId && comment.author === context.principalId) ?? -1;
        if (index < 0) return { value: false };
        comments!.splice(index, 1);
        return { value: true };
      });
    },
    async setScore(context, id, resultId, score) {
      await records.changeExperiment(workspace(context), id, (record, rows) => {
        requireExperiment(record);
        if (!rows.some(row => !row.superseded && row.additionalEvaluation?.results.some(result =>
          result.status === 'scored' && harborAdditionalResultId(row.result.execution.runId, result.evaluator) === resultId))) {
          throw feedbackError('EXPERIMENT_FEEDBACK_TARGET_NOT_FOUND', 'not-found', '未找到该实验的反馈目标。');
        }
        if (score) storage(record).scores[resultId] = score;
        else if (record.feedback) delete record.feedback.scores[resultId];
        return { value: undefined };
      });
    },
    async scores(context, id, resultIds) {
      const record = await records.getExperiment(workspace(context), id);
      requireExperiment(record);
      return new Map(Object.entries(record.feedback?.scores ?? {}).filter(([resultId]) => resultIds.includes(resultId)));
    },
  });
}
