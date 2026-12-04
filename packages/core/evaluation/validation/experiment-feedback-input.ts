import type { ErrorCategory } from '../../foundation/common/errors/error-code';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { ExperimentCommentScope, HumanScoreChange } from '../interfaces/experiment-feedback-service';

export function feedbackError(code: string, category: ErrorCategory, safeMessage: string) {
  return new ApplicationError({ code, category, safeMessage, retryable: false });
}

function invalid(message: string) {
  return feedbackError('EXPERIMENT_FEEDBACK_INVALID', 'invalid-input', message);
}

function exactObject(value: unknown, allowed: readonly string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) {
    throw invalid('反馈请求字段有误。');
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, maxLength: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
    throw invalid('请输入有效的评论正文或评分理由。');
  }
  return value.trim();
}

export function feedbackId(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.trim() !== value || /[\u0000-\u001f\u007f/]/u.test(value)) {
    throw invalid('反馈目标编号无效。');
  }
  return value;
}

export function parseHumanScoreChange(value: unknown): HumanScoreChange {
  const input = exactObject(value, ['humanScore', 'humanReason']);
  if (input.humanScore === null && !Object.hasOwn(input, 'humanReason')) return { humanScore: null };
  const score = input.humanScore;
  if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 100) {
    throw invalid('人工分必须是 0 到 100 之间的数字，或传 null 撤销。');
  }
  return { humanScore: Math.round(score * 10) / 10, humanReason: text(input.humanReason, 1000) };
}

export function parseExperimentCommentScope(caseId: unknown, resultId: unknown): ExperimentCommentScope {
  if (caseId !== undefined && resultId !== undefined) throw invalid('请选择一个评论范围。');
  if (caseId !== undefined) return { kind: 'case', id: feedbackId(caseId) };
  if (resultId !== undefined) return { kind: 'result', id: feedbackId(resultId) };
  return { kind: 'experiment' };
}

export function experimentCommentBody(value: unknown) {
  return text(value, 2000);
}

export function parseExperimentComment(value: unknown) {
  const input = exactObject(value, ['body', 'caseId', 'resultId']);
  return {
    scope: parseExperimentCommentScope(input.caseId, input.resultId),
    body: experimentCommentBody(input.body),
  };
}
