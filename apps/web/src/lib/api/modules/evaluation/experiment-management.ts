import { createUiError } from '../../../../i18n/client-message';
import type { EvaluatorRef, ExperimentEvidence, ExperimentResult } from './evaluation';
import type { PreparationReference } from './benchmark';
import type { ApiError } from '../../../shared/errors/api-request';
import { requestResponse } from '../../shared/json-request';

export interface ExperimentCaseFailure {
  code: string;
  message?: string;
  errorId?: string;
}

export type { OrdinaryCaseExecution } from '../../../../../../../packages/core/evaluation/interfaces/experiment-service';
import type { OrdinaryCaseExecution } from '../../../../../../../packages/core/evaluation/interfaces/experiment-service';

export interface ExperimentCaseRow {
  id: string;
  input: string;
  expectedOutput?: string;
  actualOutput?: string;
  traceId?: string;
  executionSpanId?: string;
  comparisonSide?: 'a' | 'b';
  comparisonVersion?: number;
  comparisonCaseId?: string;
  datasetCaseId?: string;
  state: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  progress?: OrdinaryCaseExecution;
  notStarted?: boolean;
  failure?: ExperimentCaseFailure;
  retry?: { id: string; state: 'queued' | 'running' | 'completed' | 'failed'; evaluators?: readonly EvaluatorRef[]; error?: ApiError };
}

export type ExperimentManagedResult = ExperimentResult & {
  id: string;
  evaluator: EvaluatorRef;
  provisional?: true;
  humanScore: number | null;
  humanReason: string | null;
  humanBy: string | null;
  humanAt: string | null;
};

export interface ExperimentManagement {
  id: string;
  name: string;
  watchMode: boolean;
  cases: ExperimentCaseRow[];
  results: ExperimentManagedResult[];
  nextCursor?: string;
  casePage?: number;
  caseTotal?: number;
}

export interface ExperimentComment {
  id: string;
  body: string;
  author: string;
  createdAt: string;
  canDelete: boolean;
}

export type CommentScope =
  | { caseId?: never; resultId?: never }
  | { caseId: string; resultId?: never }
  | { caseId?: never; resultId: string };

export interface ExperimentAppendCase extends ExperimentEvidence {
  referenceOutput?: string;
}

export interface ExperimentRunAcceptance {
  id: string;
  state: 'queued' | 'running';
}

function makePath(projectId: string, experimentId: string): string {
  return `/v1/projects/${encodeURIComponent(projectId)}/evaluation/experiments/${encodeURIComponent(experimentId)}`;
}

export function createExperimentManagementApi(transport: typeof fetch = fetch) {
  async function send(
    path: string, method: 'GET' | 'POST' | 'DELETE' | 'PATCH', signal?: AbortSignal, body?: unknown, key?: string,
  ) {
    return requestResponse(transport, path, signal, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(key ? { 'Idempotency-Key': key } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function read<T>(...args: Parameters<typeof send>): Promise<T> {
    const response = await send(...args);
    const body: unknown = await response.json().catch(() => undefined);
    if (!body || typeof body !== 'object') {
      throw createUiError("web.errors.experimentManagement.apiResponseError", "WEB_API_RESPONSE_ERROR");
    }
    return body as T;
  }

  function casePath(projectId: string, id: string, caseId: string) {
    return makePath(projectId, id) + '/cases/' + encodeURIComponent(caseId);
  }

  function resultPath(projectId: string, id: string, resultId: string) {
    return makePath(projectId, id) + '/results/' + encodeURIComponent(resultId);
  }

  return {
    listCases(projectId: string, id: string, query: { caseId?: string; cursor?: string; limit?: number; page?: number; focusCaseId?: string } = {}, signal?: AbortSignal) {
      const params = new URLSearchParams();
      if (query.caseId) params.set('caseId', query.caseId);
      if (query.cursor) params.set('cursor', query.cursor);
      if (query.limit !== undefined) params.set('limit', String(query.limit));
      if (query.page !== undefined) params.set('page', String(query.page));
      if (query.focusCaseId) params.set('focusCaseId', query.focusCaseId);
      return read<ExperimentManagement>(
        makePath(projectId, id) + (params.size ? '?' + params : ''), 'GET', signal,
      );
    },
    copyExperiment(projectId: string, id: string, key: string, signal?: AbortSignal, preparation?: PreparationReference) {
      return read<{ id: string; runId: string }>(makePath(projectId, id) + '/copies', 'POST', signal,
        preparation ? { environment: { taskId: preparation.taskId, contextDigest: preparation.contextDigest } } : undefined, key);
    },
    renameExperiment(projectId: string, id: string, name: string, signal?: AbortSignal) {
      return read<{ name: string }>(makePath(projectId, id), 'PATCH', signal, { name });
    },
    stopWatch(projectId: string, id: string, signal?: AbortSignal) {
      return read<{ watchMode: false }>(makePath(projectId, id), 'PATCH', signal, { watchMode: false });
    },
    deleteExperiment(projectId: string, id: string, signal?: AbortSignal) {
      return read<{ deleted: true; cancellationPending: boolean }>(makePath(projectId, id), 'DELETE', signal);
    },
    rescanExperiment(projectId: string, id: string, key: string, signal?: AbortSignal) {
      return read<{ added: number; reused: number }>(
        makePath(projectId, id) + '/rescan', 'POST', signal, undefined, key,
      );
    },
    appendCases(projectId: string, id: string, cases: ExperimentAppendCase[], key: string, signal?: AbortSignal) {
      return read<{ added: number; reused: number; evaluating: boolean }>(
        makePath(projectId, id) + '/cases', 'POST', signal, { cases }, key,
      );
    },
    deleteCase(projectId: string, id: string, caseId: string, signal?: AbortSignal) {
      return read<{ deleted: true; experimentDeleted: boolean }>(casePath(projectId, id, caseId), 'DELETE', signal);
    },
    retryCase(projectId: string, id: string, caseId: string, key: string, signal?: AbortSignal) {
      return read<ExperimentRunAcceptance>(casePath(projectId, id, caseId) + '/retry', 'POST', signal, undefined, key);
    },
    retryResult(projectId: string, id: string, resultId: string, key: string, signal?: AbortSignal) {
      return read<ExperimentRunAcceptance>(resultPath(projectId, id, resultId) + '/retry', 'POST', signal, undefined, key);
    },
    updateScore(
      projectId: string, id: string, resultId: string, score: { humanScore: number; humanReason: string } | { humanScore: null },
      signal?: AbortSignal,
    ) {
      return read<ExperimentManagedResult>(resultPath(projectId, id, resultId), 'PATCH', signal, score);
    },
    listComments(projectId: string, id: string, scope: CommentScope, signal?: AbortSignal) {
      const params = new URLSearchParams();
      if (scope.caseId) params.set('caseId', scope.caseId);
      if (scope.resultId) params.set('resultId', scope.resultId);
      return read<{ items: ExperimentComment[] }>(
        makePath(projectId, id) + '/comments' + (params.size ? '?' + params : ''), 'GET', signal,
      );
    },
    addComment(projectId: string, id: string, scope: CommentScope, body: string, signal?: AbortSignal) {
      return read<ExperimentComment>(makePath(projectId, id) + '/comments', 'POST', signal, { ...scope, body });
    },
    async deleteComment(projectId: string, id: string, commentId: string, signal?: AbortSignal) {
      await send(makePath(projectId, id) + '/comments/' + encodeURIComponent(commentId), 'DELETE', signal);
    },
  };
}
