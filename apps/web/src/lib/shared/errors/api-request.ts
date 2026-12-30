import { clientMessage, createUiError, getUiErrorMessage } from '../../../i18n/client-message';
import { evaluationPublicText } from '../evaluation-public-text';
export interface ApiError {
  code: string;
  error_id: string;
  request_id: string;
  message: string;
  retryable: boolean;
}

export const sessionExpiredEvent = 'platform-session-expired';

export class ApiRequestError extends Error {
  static fromResponse(status: number, details: ApiError, signal?: AbortSignal | null) {
    if (status === 401 && details.code === 'AUTH_REQUIRED' && !signal?.aborted && typeof window !== 'undefined') {
      window.dispatchEvent(new Event(sessionExpiredEvent));
    }
    return new ApiRequestError(status, details);
  }

  constructor(readonly status: number, readonly details: ApiError) {
    super(details.message);
    this.name = 'ApiRequestError';
  }
}

const serviceErrorLabels: Record<string, string> = {
  SKILL_TRACE_SOURCE_UNAVAILABLE: 'optimization.experiments.traceInvalid',
  SKILL_TRACE_REPLAY_UNAVAILABLE: 'optimization.experiments.traceReplayUnavailable',
  VERIFIER_IMAGE_INVALID: 'evaluation.verifier.VERIFIER_IMAGE_INVALID',
  VERIFIER_DOCKER_UNAVAILABLE: 'evaluation.verifier.VERIFIER_DOCKER_UNAVAILABLE',
  VERIFIER_PULL_FAILED: 'evaluation.verifier.VERIFIER_PULL_FAILED',
  VERIFIER_IMAGE_MISSING: 'evaluation.verifier.VERIFIER_IMAGE_MISSING',
  VERIFIER_CHECK_FAILED: 'evaluation.verifier.VERIFIER_CHECK_FAILED',
  DIAGNOSIS_ARTIFACTS_UNREADABLE: 'diagnosis.artifacts.errors.DIAGNOSIS_ARTIFACTS_UNREADABLE',
  CASE_DIAGNOSIS_ARTIFACT_CHANGED: 'diagnosis.artifacts.errors.CASE_DIAGNOSIS_ARTIFACT_CHANGED',
  DIAGNOSIS_ARTIFACT_REPORT_INVALID: 'diagnosis.artifacts.errors.DIAGNOSIS_ARTIFACT_REPORT_INVALID',
  DIAGNOSIS_ANALYZER_AMBIGUOUS: 'diagnosis.artifacts.errors.DIAGNOSIS_ANALYZER_AMBIGUOUS',
  DIAGNOSIS_EVIDENCE_FORBIDDEN: 'diagnosis.artifacts.errors.DIAGNOSIS_EVIDENCE_FORBIDDEN',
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
  BENCHMARK_AGENT_SKILL_INVALID: 'evaluation.benchmarkSkill.invalid',
  BENCHMARK_ADDITIONAL_EVALUATOR_INVALID: 'evaluation.benchmarkExperimentForm.additionalEvaluatorInvalid',
  HARBOR_LEGACY_EVALUATOR_SNAPSHOT_MISSING: 'evaluation.harborReport.legacyEvaluatorSnapshotMissing',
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
  DIAGNOSIS_ANALYZER_UNAVAILABLE: 'diagnosis.protocol.errors.analyzerUnavailable',
  DIAGNOSIS_ANALYZER_CHANGED: 'diagnosis.protocol.errors.analyzerChanged',
  DIAGNOSIS_OPTIONS_INVALID: 'diagnosis.protocol.errors.optionsInvalid',
  DIAGNOSIS_PROTOCOL_INVALID: 'diagnosis.protocol.errors.protocolInvalid',
  DIAGNOSIS_RESULT_INVALID: 'diagnosis.protocol.errors.resultInvalid',
  MODEL_CONFIGURATION_CHANGED: 'diagnosis.protocol.errors.modelChanged',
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
  WORKBENCH_STATIC_MODEL_INCOMPLETE: 'evaluation.skillStatic.modelIncomplete',
  WORKBENCH_STATIC_MODEL_TIMEOUT: 'evaluation.skillStatic.modelTimeout',
  WORKBENCH_STATIC_MODEL_FAILED: 'evaluation.skillStatic.modelFailed',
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
  WORKBENCH_COMPARE_VERSIONS_INVALID: 'evaluation.skillExperiments.atLeastOneGroupMustUseASkill',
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
  TRACE_DIAGNOSIS_ALIGNMENT_RESULT_INVALID: 'web.errors.analysisMatch.invalidAlignmentResult',
  TRACE_DIAGNOSIS_ALIGNMENT_SKILL_CHANGED: 'web.errors.analysisMatch.skillSnapshotChanged',
  TRACE_DIAGNOSIS_SKILL_CONTENT_MISMATCH: 'web.errors.analysisMatch.skillSnapshotChanged',
  OPTIMIZATION_FLOW_MODEL_RESULT_INVALID: 'web.errors.skillLibrary.invalidWorkflow',
  OPTIMIZATION_FLOW_INPUT_TOO_LARGE: 'web.errors.skillLibrary.workflowInputTooLarge',
  OPTIMIZATION_FLOW_STEPS_NOT_FOUND: 'web.errors.skillLibrary.workflowStepsNotFound',
  MODEL_COMPLETION_TIMEOUT: 'web.errors.platform.MODEL_COMPLETION_TIMEOUT',
  MODEL_COMPLETION_TRUNCATED: 'web.errors.platform.MODEL_COMPLETION_TRUNCATED',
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
  DEVICE_HARBOR_BOOTSTRAP_UNAVAILABLE: 'evaluation.ordinaryCaseProgress.failure.harborBootstrap',
  DEVICE_HARBOR_INSTALL_FAILED: 'evaluation.ordinaryCaseProgress.failure.harborInstall',
  DEVICE_HARBOR_PREPARATION_UNAVAILABLE: 'evaluation.ordinaryCaseProgress.failure.harborAssets',
  DEVICE_MODEL_TLS_FAILED: 'evaluation.ordinaryCaseProgress.failure.modelTls',
  DEVICE_MODEL_CONNECTION_FAILED: 'evaluation.ordinaryCaseProgress.failure.modelConnection',
  OPTIMIZATION_TEAM_RETEST_REQUIRED: 'team.installFirst',
  DEVICE_JIUWEN_TEAM_LIMIT: 'team.quota',
  DEVICE_SKILL_NOT_VERIFIED: 'evaluation.ordinaryCaseProgress.failure.skillNotVerified',
  EXPERIMENT_TEAM_CHECKS_INVALID: 'team.missingChecks',
  DEVICE_JIUWEN_OUTPUT_TOO_LARGE: 'evaluation.ordinaryCaseProgress.failure.jiuwenOutputTooLarge',
  DEVICE_JIUWEN_FAILED: 'evaluation.ordinaryCaseProgress.failure.jiuwenFailed',
  DEVICE_OPENCODE_AGENT_UNAVAILABLE: 'evaluation.ordinaryCaseProgress.failure.opencodeAgent',
  DEVICE_OPENCODE_FAILED: 'evaluation.ordinaryCaseProgress.failure.opencodeFailed',
  DEVICE_OPENCODE_TRACE_UNAVAILABLE: 'evaluation.ordinaryCaseProgress.failure.opencodeTrace',
  DEVICE_OPENCODE_TRACE_TOO_LARGE: 'evaluation.ordinaryCaseProgress.failure.opencodeSize',
  DEVICE_OPENCODE_TIMEOUT: 'evaluation.ordinaryCaseProgress.failure.opencodeTimeout',
  DEVICE_JIUWEN_TIMEOUT: 'evaluation.ordinaryCaseProgress.failure.jiuwenTimeout',
  EXPERIMENT_TEAM_CATALOG_PENDING: 'team.syncPending',
  EXPERIMENT_TEAM_CAPACITY: 'team.capacityShort',
  DEVICE_JIUWEN_NO_NODE: 'evaluation.ordinaryCaseProgress.failure.jiuwenNoNode',
};

const harborBundleLimitLabels: Record<string, string> = {
  HARBOR_TASK_BUNDLE_TOO_LARGE: 'web.errors.harbor.taskTooLarge',
  HARBOR_TASK_BUNDLE_TOO_MANY_ENTRIES: 'web.errors.harbor.tooManyTaskEntries',
  HARBOR_JOB_EXTRACTED_TOO_LARGE: 'web.errors.harbor.jobExtractedTooLarge',
  HARBOR_JOB_BUNDLE_TOO_LARGE: 'web.errors.harbor.jobBundleTooLarge',
};

export function localizedServiceError(code: string, fallback: string): string {
  if (Object.hasOwn(harborBundleLimitLabels, code)) {
    return clientMessage(harborBundleLimitLabels[code], { detail: fallback });
  }
  return Object.hasOwn(serviceErrorLabels, code) ? clientMessage(serviceErrorLabels[code]) : fallback;
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiRequestError) {
    const { code, error_id, request_id } = error.details;
    return clientMessage('web.errors.request.details', {
      message: evaluationPublicText(localizedServiceError(code, error.message)), code: evaluationPublicText(code), errorId: error_id, requestId: request_id,
    });
  }
  return getUiErrorMessage(error) ?? createUiError('web.errors.request.failed', 'WEB_REQUEST_FAILED').message;
}
