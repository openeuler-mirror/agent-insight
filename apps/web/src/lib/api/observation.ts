import { clientMessage, createUiError, getUiErrorMessage } from '../../i18n/client-message';
export interface ApiError {
  code: string;
  error_id: string;
  request_id: string;
  message: string;
  retryable: boolean;
}

export class ApiRequestError extends Error {
  constructor(readonly status: number, readonly details: ApiError) {
    super(details.message);
    this.name = 'ApiRequestError';
  }
}

export interface TraceSummary {
  traceId: string;
  revision: string;
  startedAt: string;
  spanCount: number;
  name: string;
}

export interface ObservationSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  startTimeUnixNano: string;
  endTimeUnixNano?: string;
  attributes: Readonly<Record<string, unknown>>;
}

export interface TraceDetail {
  traceId: string;
  rootSpanId?: string;
  revision: string;
  status: 'running' | 'success' | 'failed' | 'interrupted' | 'timed_out';
  indexing?: boolean;
  spans: ObservationSpan[];
  spanCount?: number;
  nextSpanCursor?: string;
  summaryTokens?: number;
}

export type TraceImportResult =
  | { rootExecutionId: string; executionCount: number; subagentCount: number; spanCount?: never }
  | { rootExecutionId: string; spanCount: number; executionCount?: never; subagentCount?: never };

export function createObservationClient(transport: typeof fetch = fetch) {
  async function responseFor(path: string, init: RequestInit): Promise<Response> {
    let response: Response;
    try {
      response = await transport(path, { ...init, credentials: 'same-origin', cache: 'no-store' });
    } catch (error) {
      if (init.signal?.aborted) throw error;
      throw createUiError("web.errors.observation.networkUnavailable", "WEB_NETWORK_UNAVAILABLE");
    }
    if (!response.ok) {
      const body = await response.json().catch(() => undefined);
      if (body && typeof body.code === 'string' && typeof body.error_id === 'string' && typeof body.request_id === 'string' && typeof body.message === 'string') {
        throw new ApiRequestError(response.status, body as ApiError);
      }
      throw createUiError("web.errors.observation.apiResponseError", "WEB_API_RESPONSE_ERROR", { status: response.status });
    }
    return response;
  }

  async function request<T>(path: string, init: RequestInit): Promise<T> {
    const response = await responseFor(path, init);
    return response.json().catch(() => {
      throw createUiError("web.errors.observation.apiResponseError.3", "WEB_API_RESPONSE_ERROR");
    }) as Promise<T>;
  }
  const base = (projectId: string) => `/v1/projects/${encodeURIComponent(projectId)}/observation/traces`;
  return {
    list(projectId: string, signal?: AbortSignal, cursor?: string) {
      return request<{ items: TraceSummary[]; nextCursor?: string }>(base(projectId) + (cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''), { signal });
    },
    detail(projectId: string, traceId: string, signal?: AbortSignal) {
      return request<TraceDetail>(`${base(projectId)}/${encodeURIComponent(traceId)}`, { signal });
    },
    spanPage(projectId: string, traceId: string, page: { cursor?: string; focus?: string }, signal?: AbortSignal) {
      const params = new URLSearchParams({ spanLimit: '100' });
      if (page.cursor) params.set('spanCursor', page.cursor);
      if (page.focus) params.set('spanId', page.focus);
      return request<TraceDetail>(`${base(projectId)}/${encodeURIComponent(traceId)}?${params}`, { signal });
    },
    importTrace(projectId: string, content: string | ArrayBuffer, signal?: AbortSignal) {
      return request<TraceImportResult>(`${base(projectId)}/imports`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: content, signal });
    },
    async exportTrace(projectId: string, traceId: string, signal?: AbortSignal) {
      const response = await responseFor(`${base(projectId)}/${encodeURIComponent(traceId)}/export`, { signal });
      if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
        throw createUiError("web.errors.observation.apiResponseError.4", "WEB_API_RESPONSE_ERROR");
      }
      try {
        return await response.blob();
      } catch (error) {
        if (signal?.aborted) throw error;
        throw createUiError("web.errors.observation.apiResponseError.5", "WEB_API_RESPONSE_ERROR");
      }
    },
  };
}

const serviceErrorLabels: Record<string, string> = {
  DATASET_GENERATION_NOT_FOUND: 'web.errors.datasetGeneration.taskNotFound',
  DATASET_GENERATION_CONFLICT: 'web.errors.datasetGeneration.taskConflict',
  DATASET_GENERATION_READ_ONLY: 'web.errors.datasetGeneration.readOnly',
  DATASET_GENERATION_TRACE_LIMIT: 'web.errors.datasetGeneration.traceScanLimit',
  DATASET_GENERATION_SOURCE_LIMIT: 'web.errors.datasetGeneration.sourceLimit',
  DATASET_GENERATION_WINDOW_INVALID: 'web.errors.datasetGeneration.invalidWindow',
  DATA_GENERATION_NO_CASES: 'web.errors.datasetGeneration.noCases',
  DATASET_PAYLOAD_TOO_LARGE: 'web.errors.datasetGeneration.datasetSizeLimit',
  EXPERIMENT_RETRY_TARGET_INVALID: 'web.errors.experimentManagement.retryTargetInvalid',
  EXPERIMENT_PAGE_INVALID: 'web.errors.experimentManagement.pageInvalid',
  EXPERIMENT_REPORT_QUERY_INVALID: 'web.errors.experimentManagement.reportQueryInvalid',
  CASE_DIAGNOSIS_INVALID: 'web.errors.experimentManagement.caseDiagnosisInvalid',
  EXPERIMENT_RETRY_CANCELLED_UNSUPPORTED: 'web.errors.experimentManagement.retryCancelled',
  EXPERIMENT_RETRY_STATE_CONFLICT: 'web.errors.experimentManagement.retryStateConflict',
  EXPERIMENT_RETRY_IN_PROGRESS: 'web.errors.experimentManagement.retryInProgress',
  EXPERIMENT_RETRY_EVIDENCE_REQUIRED: 'web.errors.experimentManagement.retryEvidenceRequired',
  EXPERIMENT_RETRY_NO_FAILED_RESULTS: 'web.errors.experimentManagement.retryNoFailedResults',
  EXPERIMENT_RESULT_NOT_FOUND: 'web.errors.experimentManagement.resultNotFound',
  EXPERIMENT_DEVICE_TARGET_UNAVAILABLE: 'web.errors.experimentManagement.deviceUnavailable',
  EXPERIMENT_TARGET_VIEW_INVALID: 'web.errors.experimentManagement.targetViewInvalid',
  EXPERIMENT_RUNTIME_UNAVAILABLE: 'web.errors.experimentManagement.runtimeUnavailable',
  RUNTIME_INTERACTION_UNAVAILABLE: 'web.errors.agent-runtime.interactionUnavailable',
  RUNTIME_INTERACTION_NOT_FOUND: 'web.errors.agent-runtime.interactionNotFound',
  RUNTIME_INTERACTION_REPLY_CONFLICT: 'web.errors.agent-runtime.replyConflict',
  RUNTIME_INTERACTION_REPLY_UNCONFIRMED: 'web.errors.agent-runtime.replyUnconfirmed',
  RUNTIME_INTERACTION_TIMEOUT: 'web.errors.agent-runtime.interactionTimeout',
  RUNTIME_INTERACTIVE_PROVIDER_FAILED: 'web.errors.agent-runtime.providerFailed',
  EVALUATION_REQUEST_CONFLICT: 'web.errors.evaluationRequests.idempotencyConflict',
  EVALUATION_RECORD_NOT_FOUND: 'web.errors.evaluationDetails.recordNotFound',
  QUALITY_TRACE_LIMIT: 'web.errors.quality.traceScanLimit',
  DIAGNOSIS_EXECUTION_NOT_FOUND: 'web.errors.diagnosisConversation.executionNotFound',
  TRACE_NOT_FOUND: 'web.errors.observation.traceNotFound',
  DIAGNOSIS_SESSION_NOT_FOUND: 'web.errors.diagnosisConversation.sessionNotFound',
  DIAGNOSIS_SPAN_NOT_FOUND: 'web.errors.diagnosisConversation.spanNotFound',
  DIAGNOSIS_MODEL_REQUIRED: 'web.errors.diagnosisConversation.modelRequired',
  DIAGNOSIS_MODEL_OUTPUT_INVALID: 'web.errors.diagnosisConversation.modelOutputInvalid',
  DIAGNOSIS_IDEMPOTENCY_CONFLICT: 'web.errors.diagnosisConversation.requestConflict',
  DIAGNOSIS_TURN_RUNNING: 'web.errors.diagnosisConversation.turnRunning',
  DIAGNOSIS_SESSION_LIMIT: 'web.errors.diagnosisConversation.sessionLimit',
  OPTIMIZATION_MODEL_REQUIRED: 'web.errors.optimizationSession.modelRequired',
  OPTIMIZATION_MODEL_OUTPUT_INVALID: 'web.errors.optimizationSession.modelOutputInvalid',
  OPTIMIZATION_DRAFT_CHECK_FAILED: 'web.errors.optimizationSession.draftCheckFailed',
  OPTIMIZATION_PROMPT_SIZE_LIMIT: 'web.errors.optimizationSession.promptTooLarge',
  OPTIMIZATION_SESSION_SIZE_LIMIT: 'web.errors.optimizationSession.sessionTooLarge',
  OPTIMIZATION_RESOURCE_NOT_FOUND: 'web.errors.optimizationSession.resourceNotFound',
  ACCOUNT_ALREADY_EXISTS: 'web.errors.platform.accountAlreadyExists',
  ACCOUNT_NOT_FOUND: 'web.errors.platform.accountNotFound',
  ACCOUNT_USERNAME_INVALID: 'web.errors.platform.accountUsernameInvalid',
  ACCOUNT_ADMIN_REQUIRED: 'web.errors.platform.accountAdminRequired',
  ACCOUNT_SELF_DISABLE: 'web.errors.platform.accountSelfDisable',
  AUTH_RATE_LIMITED: 'web.errors.platform.accountLoginRateLimited',
  INVALID_PASSWORD: 'web.errors.platform.accountPasswordInvalid',
  CURRENT_PASSWORD_INVALID: 'web.errors.platform.accountCurrentPasswordInvalid',
  EVALUATION_CONFIG_ROUTING_MODEL_INVALID: 'web.errors.evaluationConfiguration.routingModelInvalid',
  EVALUATION_CONFIG_MODEL_REQUIRED: 'web.errors.evaluationConfiguration.modelRequired',
  EVALUATION_CONFIG_OUTCOME_MODEL_INVALID: 'web.errors.evaluationConfiguration.outcomeModelInvalid',
  GOAL_PLUS_TRACE_LOOKUP_LIMIT: 'web.errors.goalPlus.traceLookupLimit',
  OPTIMIZATION_CANDIDATE_STATE_CONFLICT: 'web.errors.migration.OPTIMIZATION_CANDIDATE_STATE_CONFLICT',
  OPTIMIZATION_CANDIDATE_EVIDENCE_REQUIRED: 'web.errors.migration.OPTIMIZATION_CANDIDATE_EVIDENCE_REQUIRED',
  OPTIMIZATION_CANDIDATE_RUNTIME_REQUIRED: 'web.errors.migration.OPTIMIZATION_CANDIDATE_RUNTIME_REQUIRED',
  OPTIMIZATION_CANDIDATE_SOURCE_INVALID: 'web.errors.migration.OPTIMIZATION_CANDIDATE_SOURCE_INVALID',
  OPTIMIZATION_CANDIDATE_OUTPUT_INVALID: 'web.errors.migration.OPTIMIZATION_CANDIDATE_OUTPUT_INVALID',
  OPTIMIZATION_CANDIDATE_CONTAINS_CREDENTIALS: 'web.errors.migration.OPTIMIZATION_CANDIDATE_CONTAINS_CREDENTIALS',
  OPTIMIZATION_ENTERPRISE_PROVIDER_FAILED: 'web.errors.migration.OPTIMIZATION_ENTERPRISE_PROVIDER_FAILED',
  OPTIMIZATION_ENTERPRISE_SYNC_IN_PROGRESS: 'web.errors.migration.OPTIMIZATION_ENTERPRISE_SYNC_IN_PROGRESS',
  FAULT_WORKER_NOT_READY: 'web.errors.migration.FAULT_WORKER_NOT_READY',
  FAULT_LEASE_INVALID: 'web.errors.migration.FAULT_LEASE_INVALID',
  FAULT_DISTRIBUTION_UNAVAILABLE: 'web.errors.migration.FAULT_DISTRIBUTION_UNAVAILABLE',
  FAULT_SCENARIO_INVALID: 'web.errors.migration.FAULT_SCENARIO_INVALID',
  FAULT_STATE_CONFLICT: 'web.errors.migration.FAULT_STATE_CONFLICT',
  FAULT_WORKER_RUN_FAILED: 'web.errors.migration.FAULT_WORKER_RUN_FAILED',
  SKILL_EVALUATION_MODEL_REQUIRED: 'web.errors.migration.SKILL_EVALUATION_MODEL_REQUIRED',
  SKILL_EVALUATION_MODEL_OUTPUT_INVALID: 'web.errors.migration.SKILL_EVALUATION_MODEL_OUTPUT_INVALID',
  SKILL_EVALUATION_INPUT_TOO_LARGE: 'web.errors.migration.SKILL_EVALUATION_INPUT_TOO_LARGE',
  SKILL_EVALUATION_NOT_FOUND: 'web.errors.migration.SKILL_EVALUATION_NOT_FOUND',
  SKILL_EVALUATION_CONFLICT: 'web.errors.migration.SKILL_EVALUATION_CONFLICT',
  EVALUATION_JOB_ACTIVE: 'web.errors.migration.EVALUATION_JOB_ACTIVE',
  EVALUATION_JOB_CHANGED: 'web.errors.migration.EVALUATION_JOB_CHANGED',
  EVALUATION_JOB_NOT_FOUND: 'web.errors.migration.EVALUATION_JOB_NOT_FOUND',
  EVALUATION_JOB_CONFIG_UNSUPPORTED: 'web.errors.migration.EVALUATION_JOB_CONFIG_UNSUPPORTED',
  EVALUATION_JOB_TOO_LARGE: 'web.errors.migration.EVALUATION_JOB_TOO_LARGE',
  EVALUATION_OUTCOME_CONFIG_REQUIRED: 'web.errors.migration.EVALUATION_OUTCOME_CONFIG_REQUIRED',
  EVALUATION_EVIDENCE_REQUIRED: 'web.errors.migration.EVALUATION_EVIDENCE_REQUIRED',
  EVALUATION_RESULT_UNSCORED: 'web.errors.migration.EVALUATION_RESULT_UNSCORED',
  EVALUATION_BATCH_RUNTIME_UNAVAILABLE: 'web.errors.evaluationBatches.runtimeUnavailable',
  EVALUATION_BATCH_OUTPUT_REQUIRED: 'web.errors.evaluationBatches.outputRequired',
  WORKBENCH_COMPARE_VERSIONS_INVALID: 'skillWorkbench.workbenchExperiments.atLeastOneGroupMustUseASkill',
  GRAYSCALE_TASK_INVALID: 'web.errors.migration.GRAYSCALE_TASK_INVALID',
  GRAYSCALE_TASK_NOT_FOUND: 'web.errors.migration.GRAYSCALE_TASK_NOT_FOUND',
  GRAYSCALE_TASK_CONFLICT: 'web.errors.migration.GRAYSCALE_TASK_CONFLICT',
  GRAYSCALE_TRACE_VERSION_REQUIRED: 'web.errors.migration.GRAYSCALE_TRACE_VERSION_REQUIRED',
  GRAYSCALE_OUTPUT_INVALID: 'web.errors.migration.GRAYSCALE_OUTPUT_INVALID',
  GRAYSCALE_OUTPUT_UNSCORED: 'web.errors.migration.GRAYSCALE_OUTPUT_UNSCORED',
  EXPERIMENT_COMPARISON_GROUP_EMPTY: 'web.errors.migration.EXPERIMENT_COMPARISON_GROUP_EMPTY',
  EXPERIMENT_COMPARISON_SCAN_LIMIT: 'web.errors.migration.EXPERIMENT_COMPARISON_SCAN_LIMIT',
  EXPERIMENT_COMPARISON_UNAVAILABLE: 'web.errors.migration.EXPERIMENT_COMPARISON_UNAVAILABLE',
  EXPERIMENT_JUDGE_MODEL_UNAVAILABLE: 'web.errors.migration.EXPERIMENT_JUDGE_MODEL_UNAVAILABLE',
  EXPERIMENT_DATASET_REQUIRED_FOR_RESCAN: 'web.errors.migration.EXPERIMENT_DATASET_REQUIRED_FOR_RESCAN',
  EXPERIMENT_TRACE_MODE_REQUIRED: 'web.errors.migration.EXPERIMENT_TRACE_MODE_REQUIRED',
  EXPERIMENT_RESCAN_LIMIT: 'web.errors.migration.EXPERIMENT_RESCAN_LIMIT',
  EXPERIMENT_CASE_DUPLICATE: 'web.errors.migration.EXPERIMENT_CASE_DUPLICATE',
  EXPERIMENT_CASE_ALREADY_SELECTED: 'web.errors.migration.EXPERIMENT_CASE_ALREADY_SELECTED',
  EXPERIMENT_CASE_TRACE_MISMATCH: 'web.errors.migration.EXPERIMENT_CASE_TRACE_MISMATCH',
  CASE_DIAGNOSIS_INPUT_CHANGED: 'web.errors.caseDiagnosis.inputChanged',
  CASE_DIAGNOSIS_TRACE_REQUIRED: 'web.errors.caseDiagnosis.traceRequired',
  MODEL_CONNECTION_ORIGIN_DENIED: 'web.errors.platform.modelServiceNotConfigured',
  MODEL_CONNECTION_FAILED: 'web.errors.platform.modelServiceReplyInvalid',
  MODEL_CREDENTIAL_STORAGE_UNAVAILABLE: 'web.errors.platform.modelCredentialStorageUnavailable',
  INSTALL_ARTIFACT_NOT_AVAILABLE: 'web.errors.platform.installArtifactUnavailable',
  INSTALL_DISTRIBUTION_UNAVAILABLE: 'web.errors.platform.installDistributionUnavailable',
  DOCUMENT_PDF_INVALID: 'web.errors.platform.pdfTextInvalid',
  DOCUMENT_PDF_PARSER_UNAVAILABLE: 'web.errors.platform.pdfParserUnavailable',
  FAULT_MODE_FILTER_INVALID: 'web.errors.platform.faultModeFilterInvalid',
  AGENT_EVALUATION_VERSION_INVALID: 'evaluation.agentVersions.invalid',
  AGENT_EVALUATION_VERSION_KEY_CONFLICT: 'evaluation.agentVersions.operationConflict',
  EXPERIMENT_AGENT_VERSION_UNAVAILABLE: 'evaluation.agentVersions.unavailable',
};

export function localizedServiceError(code: string, fallback: string): string {
  return Object.hasOwn(serviceErrorLabels, code) ? clientMessage(serviceErrorLabels[code]) : fallback;
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiRequestError) {
    const { code, error_id, request_id } = error.details;
    return clientMessage('web.errors.request.details', {
      message: localizedServiceError(code, error.message), code, errorId: error_id, requestId: request_id,
    });
  }
  return getUiErrorMessage(error) ?? createUiError('web.errors.request.failed', 'WEB_REQUEST_FAILED').message;
}
