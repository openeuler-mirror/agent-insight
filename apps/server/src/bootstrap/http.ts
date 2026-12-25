import { readObservedSkills, skillKeyActions, type ReadEvaluatedSkill } from '../../../../extensions/evaluation/evaluators/skill-evidence';
import { createCodingDemoService } from '../../../../packages/core/coding-demo/application/coding-demo';
import { createCodingDemoDeviceRuns } from '../../../../packages/core/coding-demo/application/device-runs';
import { createCodingDemoRecords } from '../../../../packages/core/coding-demo/adapters/session-records';
import { codingDemoCapability } from '../../../../packages/core/foundation/device-protocol/coding-demo';
import { createCodingDemoController } from '../controllers/coding-demo';
import { readCodingDemoAssets } from './coding-demo';
import { createDiagnosisExecutionController } from '../controllers/diagnosis/diagnosis-executions';
import { composeDiagnosis } from './diagnosis';
import { createDiagnosisRunController } from '../controllers/diagnosis/diagnosis-runs';
import { createExternalLoginFixture } from '../../../../packages/core/project-auth/adapters/credentials/external-login-mock';
import { createDocumentParsingController } from '../controllers/foundation/common/document-parsing';
import { composeDiagnosisCopilot } from './diagnosis-copilot';
import { loadPlatformSkills } from './builtin-skills';
import { diagnosisOptimizationKind } from '../../../../packages/core/optimization/application/diagnosis-copilot';
import { composeOptimizationCandidates } from './optimization-candidates';
import { createCandidateRecords } from '../../../../packages/core/optimization/adapters/candidate-records';
import { createCandidateComparison } from '../../../../packages/core/evaluation/application/candidate-comparison';
import { createClientInstallDownloadController } from '../controllers/foundation/device-management/client-install-download';
import { createClientInstallDownloadMock } from '../../../../packages/core/foundation/device-management/adapters/client-install-download-mock';
import { createDocumentParser } from '../../../../packages/core/foundation/common/document-parser';
import { createFilesystemInstallDownloads } from '../../../../packages/core/foundation/device-management/adapters/install-artifacts';
import { createPersonalInstallers } from '../../../../packages/core/foundation/device-management/adapters/personal-installers';
import { createCollectorIntegrationController } from '../controllers/observation/collector-integration';
import { createOpenCodeSkillSync } from '../../../../packages/core/observation/adapters/collector-integration-mock';
import { createSkillSyncManifest } from '../../../../packages/core/observation/application/skill-sync-manifest';
import { createManagedOpenCodeSkillSync } from '../../../../packages/core/observation/adapters/managed-opencode-skill-sync';
import { createLangfuseTraceIntake } from '../../../../packages/core/observation/adapters/langfuse-trace-intake';
import { createObservationFrameworkMock } from '../../../../packages/core/observation/adapters/observation-framework-mock';
import { createFrameworkIntakeRecords } from '../../../../packages/core/observation/adapters/framework-intake-records';
import { createStoredObservationFramework } from '../../../../packages/core/observation/application/stored-framework-intake';
import { createFaultInjectionController, parseFaultDeviceResult, parseFaultInventory } from '../controllers/foundation/fault-injection/fault-injection';
import { createFaultInjectionMock } from '../../../../packages/core/foundation/fault-injection/adapters/lifecycle-mock';
import { createFaultLifecycle } from '../../../../packages/core/foundation/fault-injection/application/fault-lifecycle';
import { createFaultLifecycleRecords } from '../../../../packages/core/foundation/fault-injection/adapters/lifecycle-postgresql';
import { createFaultWorkerDistribution } from '../../../../packages/core/foundation/fault-injection/adapters/worker-distribution';
import { readFaultObservedEvidence } from '../../../../packages/core/observation/application/fault-observed-evidence';
import { createRasCapabilityController } from '../controllers/foundation/device-management/ras-capabilities';
import { createRasCapabilityMock } from '../../../../packages/core/foundation/device-management/adapters/ras-capability-mock';
import { createStoredRasCapabilities } from '../../../../packages/core/foundation/device-management/adapters/ras/ras-configuration';
import { createStoredDeviceConfiguration } from '../../../../packages/core/foundation/device-management/adapters/ras/device-configuration-storage';
import { createEvaluationBatchController } from '../controllers/evaluation/evaluation-batch';
import { createEvaluationBatchMock } from '../../../../packages/core/evaluation/adapters/evaluation-batch-mock';
import { createRecordedBatch } from '../../../../packages/core/evaluation/application/recorded-batch';
import { createRecordedBatchPostgresql } from '../../../../packages/core/evaluation/adapters/recorded-batch-postgresql';
import { createDeviceCommandController } from '../controllers/foundation/device-commands/device-commands';
import { createObservationTelemetryMock } from '../../../../packages/core/observation/adapters/observation-telemetry-mock';
import { createPlatformOperationsController } from '../controllers/foundation/agent-runtime/platform-operations';
import { createAgentBackgroundTaskReader, emptyAgentTaskJournal } from '../../../../packages/core/foundation/agent-runtime/adapters/background-tasks';
import { createSettingDocument } from '../../../../packages/core/foundation/settings/adapters/setting-transactions';
import { createUsageController } from '../controllers/foundation/usage/usage';
import { createUsageMock } from '../../../../packages/core/foundation/usage/adapters/usage-mock';
import { createStoredUsage } from '../../../../packages/core/foundation/usage/adapters/usage-records';
import { createObservationIngestController } from '../controllers/observation/observation-ingest';
import { createObservationOtlpController } from '../controllers/observation/observation-otlp';
import { createObservationRasMock } from '../../../../packages/core/observation/adapters/observation-ras-mock';
import { createQualityInsightController } from '../controllers/evaluation/quality-insight';
import { createQualityInsightMock } from '../../../../packages/core/evaluation/adapters/quality-insight-mock';
import { createQualityTrajectoryReader } from '../../../../packages/core/evaluation/adapters/quality-trajectory-postgresql';
import { createNativeQualityInsights } from '../../../../packages/core/evaluation/application/quality-insights';
import { indexedExecutions, indexedExecutionTrace, splitIndexedExecution, executionProjection } from '../../../../packages/core/observation/application/indexed-observation';
import { createDeviceLifecycleController } from '../controllers/foundation/device-management/device-lifecycle';
import { createDeviceLifecycleMock } from '../../../../packages/core/foundation/device-management/adapters/device-lifecycle-mock';
import { createStoredDeviceLifecycle } from '../../../../packages/core/foundation/device-management/adapters/device-lifecycle-storage';
import { createDebugWorkbenchController } from '../controllers/diagnosis/debug-workbench';
import { createDebugWorkbenchMock } from '../../../../packages/core/diagnosis/adapters/debug-workbench-mock';
import { createEvaluationConfigurationController } from '../controllers/evaluation/evaluation-configuration';
import { createEvaluationConfigurationMock } from '../../../../packages/core/evaluation/adapters/evaluation-configuration-mock';
import { createEvaluationConfiguration } from '../../../../packages/core/evaluation/application/evaluation-configuration';
import { createEvaluationConfigurationPostgresql } from '../../../../packages/core/evaluation/adapters/evaluation-configuration-postgresql';
import { createSpecializedEvaluationController } from '../controllers/evaluation/specialized-evaluation';
import { createSpecializedEvaluationMock } from '../../../../packages/core/evaluation/adapters/specialized-evaluation-mock';
import { createEvaluationTaskRecords } from '../../../../packages/core/evaluation/adapters/evaluation-task-postgresql';
import { createTriggerSetRecords } from '../../../../packages/core/evaluation/adapters/trigger-set-postgresql';
import { createEvaluationTaskWorker } from '../../../../packages/core/evaluation/application/evaluation-task-worker';
import { createSpecializedEvaluation } from '../../../../packages/core/evaluation/application/specialized-evaluation';
import { createSkillTriggerModel } from '../../../../packages/core/evaluation/application/skill-evaluation-model';
import { createWorkbenchWorkspace } from '../../../../packages/core/optimization/application/workbench-workspace';
import { scanWorkbenchStatic } from '../../../../packages/core/evaluation/application/workbench-static-check';
import { createSkillOptimizationSessions } from '../../../../packages/core/optimization/application/skill-optimization-sessions';
import { createSkillOptimizationSessionRecords } from '../../../../packages/core/optimization/adapters/skill-optimization-session-records';
import {
  createEnterpriseSkillSync, requireEnterpriseSyncLease,
} from '../../../../packages/core/optimization/application/enterprise-skill-sync';
import type { EnterpriseSyncJournal } from '../../../../packages/core/optimization/interfaces/internal/enterprise-skill-source';
import { createEnterpriseSkillHttp } from '../../../../packages/core/optimization/adapters/enterprise-skill-http';
import { createGrayscaleTasks } from '../../../../packages/core/evaluation/application/grayscale-tasks';
import { createGrayscaleTaskRecords } from '../../../../packages/core/evaluation/adapters/grayscale-tasks-postgresql';
import { createTraceDeletion } from '../../../../packages/core/observation/application/deletion';
import { createObservationDeletionRecords } from '../../../../packages/core/observation/adapters/trace-deletion-records';
import { createManagedExperimentMutations } from '../../../../packages/core/evaluation/application/managed-experiment-mutations';
import { createManagedExperimentRecords } from '../../../../packages/core/evaluation/adapters/managed-experiment-postgresql';
import { createManagedExperimentMutationController } from '../controllers/evaluation/managed-experiment-mutations';
import { createOpenCodeInteractiveProvider } from '../../../../packages/core/foundation/agent-runtime/adapters/opencode/interactive';
import { createPostgresDialogRecords } from '../../../../packages/core/foundation/agent-runtime/adapters/dialog-records';
import { createInteractiveAgent } from '../../../../packages/core/foundation/agent-runtime/application/interactive-agent';
import { createCaseDiagnosisController } from '../controllers/diagnosis/diagnosis-case';
import { createCaseDiagnosisMock, caseDiagnosisError } from '../../../../packages/core/diagnosis/adapters/case-diagnosis-mock';
import { createExperimentCaseDiagnosis } from '../../../../packages/core/diagnosis/application/experiment-case-diagnosis';
import { createArtifactDiagnosisEvidence } from '../../../../packages/core/diagnosis/adapters/artifact-diagnosis-evidence';
import { createBenchmarkArtifactEvidence, createBenchmarkCaseDiagnosisReader } from '../../../../packages/core/diagnosis/adapters/benchmark-case-diagnosis';
import { createDatasetGenerationController } from '../controllers/evaluation/dataset-generation';
import { createDatasetGenerationMock } from '../../../../packages/core/evaluation/adapters/dataset-generation-mock';
import { createNativeDatasetGeneration } from '../../../../packages/core/evaluation/application/dataset-generation';
import { createDatasetGenerationRecords } from '../../../../packages/core/evaluation/adapters/dataset-generation-postgresql';
import { createProjectMembershipMock } from '../../../../packages/core/project-auth/adapters/credentials/project-membership-mock';
import { createSkillGeneratorMock } from '../../../../packages/core/optimization/adapters/skill-generator-mock';
import { createSkillGeneratorRecords } from '../../../../packages/core/optimization/adapters/skill-generator-records';
import { createSkillGenerator } from '../../../../packages/core/optimization/application/skill-generator';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import { createObservationRelationshipsController } from '../controllers/observation/observation-relationships';
import { createObservationRelationshipsMock } from '../../../../packages/core/observation/adapters/observation-relationships-mock';
import { createReportedCollaborationRecords } from '../../../../packages/core/observation/adapters/reported-collaboration-records';
import { createGoalPlusCollaborationProjection } from '../../../../packages/core/observation/adapters/goal-plus-records';
import { createAccountsController } from '../controllers/project-auth/accounts';
import { defaultAccountSessionPolicy } from '../../../../packages/core/project-auth/interfaces/account-session-service';
import { createAccessService } from '../../../../packages/core/project-auth/application/project-access';
import { createInstallationAccountService } from '../../../../packages/core/project-auth/application/installation-account';
import { accountMockSessionPrefix, createAccountSessionMock } from '../../../../packages/core/project-auth/adapters/credentials/account-session-mock';
import { accountLocalSessionPrefix, createPostgresAccountSessions } from '../../../../packages/core/project-auth/adapters/credentials/postgres-account-sessions';
import { createAccountCaptureKeys, createAccountDeviceInstallKeys } from '../../../../packages/core/project-auth/adapters/credentials/account-capture-keys';
import { createOrganizationIdentity, createOidcIdentity } from '../../../../packages/core/project-auth/adapters/credentials/external-identity-providers';
import { createPostgresExternalIdentity, externalAccountSessionPrefix } from '../../../../packages/core/project-auth/adapters/credentials/postgres-external-identity';
import { createExperimentManagementController } from '../controllers/evaluation/experiment-management';
import { createSkillOptimizationController } from '../controllers/optimization/skill-optimization';
import { createSkillOptimizationMock } from '../../../../packages/core/optimization/adapters/skill-optimization-mock';
import { createSkillCatalogRecords } from '../../../../packages/core/optimization/adapters/skill-catalog-records';
import { createSkillUsage } from '../../../../packages/core/optimization/application/skill-usage';
import { createExperimentManagementReader } from '../../../../packages/core/evaluation/application/experiment-management';
import { createExperimentWatch, outputSpan } from '../../../../packages/core/evaluation/application/experiment-watch';
import { createExperimentWatchRecords } from '../../../../packages/core/evaluation/adapters/experiment-watch-postgresql';
import { isOrdinaryExperimentId } from '../../../../packages/core/evaluation/validation/experiment-input';
import { createObservationBrowserController } from '../controllers/observation/observation-browser';
import { createEvaluationRecordController, createEvaluationRequestsController, createExternalScoreImportsController, createTraceBackflowController } from '../controllers/evaluation/evaluation-requests';
import { createExternalScoreImports } from '../../../../packages/core/evaluation/adapters/external-score-postgresql';
import { createEvaluationRecordReader } from '../../../../packages/core/evaluation/application/evaluation-records';
import { createTraceBackflow } from '../../../../packages/core/evaluation/application/trace-backflow';
import { createTraceBackflowPostgresql } from '../../../../packages/core/evaluation/adapters/trace-backflow-postgresql';
import { createDeviceManagementController } from '../controllers/foundation/device-management/device-management';
import { createObservationBrowserMock } from '../../../../packages/core/observation/adapters/observation-browser-mock';
import { createEvaluationRequestMock } from '../../../../packages/core/evaluation/adapters/evaluation-requests-mock';
import { createDeviceManagementMock } from '../../../../packages/core/foundation/device-management/adapters/device-management-mock';
import { createCustomEvaluatorMock } from '../../../../packages/core/evaluation/adapters/custom-evaluator-mock';
import { createCustomEvaluatorCatalogue } from '../../../../packages/core/evaluation/application/custom-evaluator-catalogue';
import { createCustomEvaluatorPostgresql } from '../../../../packages/core/evaluation/adapters/custom-evaluator-postgresql';
import { createCustomEvaluatorController } from '../controllers/evaluation/custom-evaluators';
import { createAgentEvaluationVersionStorage } from '../../../../packages/core/evaluation/adapters/agent-evaluation-version-storage';
import { createAgentEvaluationVersionsController } from '../controllers/evaluation/agent-evaluation-versions';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { CallContext, WorkspaceContext } from '../../../../packages/core/foundation/common/context/call-context';
import { createModelConfigurationMock } from '../../../../packages/core/foundation/model-config/adapters/model-configuration-mock';
import { createStoredModelConfiguration } from '../../../../packages/core/foundation/model-config/adapters/model-configuration-storage';
import { bindModelTextForwarder } from '../../../../packages/core/foundation/model-config/adapters/model-text-forward';
import type { ModelCompletionOptions } from '../../../../packages/core/foundation/model-config/model-configuration-service';
import { createQuickstartGuideMock } from '../../../../packages/core/foundation/quickstart/adapters/quickstart-guide-mock';
import { createStoredQuickstartGuide } from '../../../../packages/core/foundation/quickstart/adapters/quickstart-guide-storage';
import { createAgentRuntime } from '../../../../packages/core/foundation/agent-runtime/application/agent-runtime';
import { createRuntimeCapacity, defaultRuntimeConcurrency } from '../../../../packages/core/foundation/agent-runtime/application/concurrency-control';
import { createRegisteredDiagnosisRuntime } from './registered-diagnosis-opencode';
import { bundledOpenCodeBinary, createOpenCodeProvider } from '../../../../packages/core/foundation/agent-runtime/adapters/opencode';
import { createDeviceCommandRecords } from '../../../../packages/core/foundation/device-commands/adapters/command-records';
import { createDeviceCommands } from '../../../../packages/core/foundation/device-commands/application/commands';
import { commandError } from '../../../../packages/core/foundation/device-commands/device-command-errors';
import { createErrorReporter, httpStatusForError } from '../../../../packages/core/foundation/common/errors/runtime';
import { createLogger } from '../../../../packages/core/foundation/common/logging/runtime';
import { createReadinessController } from '../controllers/foundation/storage/readiness';
import { createDatasetTransactions } from '../../../../packages/core/evaluation/adapters/dataset-transactions';
import { defaultMaxDatasetBytes } from '../../../../packages/core/evaluation/validation/dataset-input';
import { createBenchmarkMock } from '../../../../packages/core/evaluation/adapters/benchmark-mock';
import { createBenchmarkEvaluatorDispatch } from '../../../../packages/core/evaluation/adapters/benchmark-evaluator-http';
import { createTrajectoryRecords } from '../../../../packages/core/evaluation/adapters/trajectory-postgresql';
import { createNativeTrajectory, isNativeTrajectoryExperimentId } from '../../../../packages/core/evaluation/application/trajectory-native';
import { createTrajectoryCustomEvaluatorResolver, unavailableTrajectoryEvaluator } from '../../../../packages/core/evaluation/application/trajectory-custom-evaluators';
import { createBenchmarkRecords } from '../../../../packages/core/evaluation/adapters/benchmark-native-postgresql';
import { createHarborImportRecords } from '../../../../packages/core/evaluation/adapters/harbor-import-postgresql';
import { createHarborImportCatalog } from '../../../../packages/core/evaluation/application/harbor-import-catalog';
import { createNativeBenchmark, parseBenchmarkManifest } from '../../../../packages/core/evaluation/application/benchmark-native';
import { createBuiltinFaultModes } from '../../../../packages/core/evaluation/adapters/fault-modes/builtin-catalog';
import { createTrajectoryExperimentMock, isTrajectoryExperimentMockId } from '../../../../packages/core/evaluation/adapters/trajectory-experiment-mock';
import { createWorkbenchEvaluationMock, workbenchMockIds, workbenchMockSkillName, workbenchMockSkillVersions } from '../../../../packages/core/evaluation/adapters/workbench-evaluation-mock';
import { createWorkbenchRecords } from '../../../../packages/core/evaluation/adapters/workbench-native-postgresql';
import { createWorkbenchQualityRecords } from '../../../../packages/core/evaluation/adapters/workbench-quality-postgresql';
import { createNativeWorkbench, workbenchNativeIds } from '../../../../packages/core/evaluation/application/workbench-native';
import { skillEdits } from '../../../../packages/core/optimization/application/skill-edits';
import { createNativeWorkbenchQuality } from '../../../../packages/core/evaluation/application/workbench-quality-native';
import { createTraceDiagnosisRecords } from '../../../../packages/core/diagnosis/adapters/trace-diagnosis-run-records';
import { createNativeTraceDiagnosis } from '../../../../packages/core/diagnosis/application/native-execution-diagnosis';
import { analyzeModelSkillFlow } from '../../../../packages/core/optimization/application/skill-model-flow';
import { createNativeDebugWorkbench } from '../../../../packages/core/diagnosis/application/native-debug-workbench';
import { createDiagnosisMock } from '../../../../packages/core/diagnosis/adapters/diagnosis-mock';
import { matchesRecordedSkillContent } from '../../../../packages/core/diagnosis/application/analyze-trace';
import { createTraceConversation, emptyTraceConversation } from '../../../../packages/core/diagnosis/application/trace-conversation';
import { createTraceDiagnosisMock, mockTraceDiagnosisRoutes } from '../../../../packages/core/diagnosis/adapters/trace-diagnosis-mock';
import { createTrajectoryEvaluationMock } from '../../../../packages/core/evaluation/adapters/trajectory-evaluation-mock';
import { createDeviceEvaluation, matchesJiuwenExecution } from '../../../../packages/core/evaluation/adapters/device-execution';
import { createDeviceRunCancellationLookup, createDeviceTraceOwnerLookup } from '../../../../packages/core/evaluation/adapters/device-trace-owner';
import { createExperimentDeviceTargets } from '../../../../packages/core/evaluation/application/experiment-device-targets';
import { createExperimentFeedbackMock } from '../../../../packages/core/evaluation/adapters/experiment-feedback-mock';
import { createExperimentFeedback } from '../../../../packages/core/evaluation/application/experiment-feedback';
import { createExperimentFeedbackPostgresql } from '../../../../packages/core/evaluation/adapters/experiment-feedback-postgresql';
import { createExperimentListIndex } from '../../../../packages/core/evaluation/adapters/experiment-list-postgresql';
import { createExperimentRecords, createOrdinaryExperimentTraceSourceReader } from '../../../../packages/core/evaluation/adapters/experiment-records';
import { createExperimentEvidence, readTraceSnapshot, readTraceSnapshotSpans } from '../../../../packages/core/evaluation/adapters/trace-outputs';
import { createEvaluatorTraceRecorder } from '../../../../packages/core/evaluation/adapters/evaluator-trace';
import { createEvaluationJobs, nativeEvaluationJobPrefix } from '../../../../packages/core/evaluation/application/evaluation-jobs';
import { createDatasetService } from '../../../../packages/core/evaluation/application/datasets';
import { createExperimentService } from '../../../../packages/core/evaluation/application/experiments';
import { listPublishedExperimentEvaluators } from '../../../../packages/core/evaluation/application/experiment-custom-evaluators';
import { createExperimentTraceLinkRecords } from '../../../../packages/core/evaluation/adapters/experiment-trace-links';
import { createExperimentTraceLinkWorker } from '../../../../packages/core/evaluation/application/experiment-trace-links';
import { createExperimentRetries } from '../../../../packages/core/evaluation/application/experiment-retries';
import { createExperimentRetryRecords } from '../../../../packages/core/evaluation/adapters/experiment-retry-postgresql';
import { createExperimentRetryController } from '../controllers/evaluation/experiment-retries';
import { ordinaryExecutionLimits, type ExperimentExecutor } from '../../../../packages/core/evaluation/interfaces/experiment-service';
import { createDatasetReferencePointCache } from '../../../../packages/core/evaluation/adapters/dataset-reference-points';
import { sandboxRegistry } from '../../../../packages/core/evaluation/application/sandbox-scoring';
import { selectJudgeModel } from '../../../../extensions/evaluation/benchmarks/harbor/grading-model';
import { resolveVerifierImage } from '../../../../extensions/evaluation/benchmarks/harbor/verifier-runtime';
import { createHarborGradingSandbox } from '../../../../extensions/evaluation/benchmarks/harbor/grading';
import { createBuiltinEvaluatorRegistry, type BuiltinEvaluatorDependencies } from '../../../../extensions/evaluation/evaluators';
import { createTraceTagMock } from '../../../../packages/core/observation/adapters/trace-tags-mock';
import { createTraceTagRecords } from '../../../../packages/core/observation/adapters/trace-tag-records';
import { createExecutionResultUpdater } from '../../../../packages/core/observation/application/execution-annotations';
import { createExecutionAnnotationRecords } from '../../../../packages/core/observation/adapters/execution-annotation-records';
import { appendRasEvents, createRasEventRecords } from '../../../../packages/core/observation/adapters/ras-event-records';
import { traceInteractionCount, type ObservationValue } from '../../../../packages/core/observation/interfaces/trace-service';
import { createObservationTelemetryArchive } from '../../../../packages/core/observation/adapters/telemetry-archive';
import { createTelemetryIngestion } from '../../../../packages/core/observation/application/telemetry-ingestion';
import { createClickHouseTraceBrowserIndex } from '../../../../packages/core/observation/adapters/clickhouse-browser-index';
import { createTraceVisibilityProjection } from '../../../../packages/core/observation/adapters/trace-visibility-projection';
import { createTraceSummaryProjection } from '../../../../packages/core/observation/adapters/clickhouse-trace-summaries';
import { createIndexedObservationBrowser } from '../../../../packages/core/observation/application/indexed-browser';
import { createIndexedExecutionArchive } from '../../../../packages/core/observation/application/indexed-execution-archive';
import { traceTagExecutionLookup } from '../../../../packages/core/observation/application/trace-tags';
import { createExecutionArchiveMock } from '../../../../packages/core/observation/adapters/execution-archive-mock';
import { createObservationProjection } from '../../../../packages/core/observation/adapters/clickhouse-projection';
import { createObservationTransactions } from '../../../../packages/core/observation/adapters/transactions';
import { createObservation } from '../../../../packages/core/observation/application/observation';
import { createBootstrapAccess } from '../../../../packages/core/project-auth/adapters/credentials/bootstrap-token';
import { createTraceTagController } from '../controllers/observation/trace-tags';
import { createModelConfigurationController } from '../controllers/foundation/model-config/model-configuration';
import { createQuickstartGuideController } from '../controllers/foundation/quickstart/quickstart-guide';
import { createExecutionArchiveController } from '../controllers/observation/execution-archive';
import { createObservationController } from '../controllers/observation/observation';
import { createAccessController } from '../controllers/project-auth/access';
import { benchmarkArtifactAdmissions, createBenchmarkController, createSkillBenchmarkGenerationController } from '../controllers/evaluation/benchmark';
import { createBenchmarkDeviceHandler } from '../controllers/evaluation/benchmark-device';
import { createArtifactUploadController } from '../controllers/foundation/storage/artifact-upload';
import { createSkillBenchmarkGenerator } from '../../../../packages/core/evaluation/application/skill-benchmark-generation';
import { createFaultModeController } from '../controllers/evaluation/fault-modes';
import { createWorkbenchEvaluationController } from '../controllers/evaluation/workbench-evaluation';
import { createDiagnosisController } from '../controllers/diagnosis/diagnosis';
import { createTraceDiagnosisController } from '../controllers/diagnosis/trace-diagnosis';
import { createEvaluationStopController, createTrajectoryEvaluationController, createTrajectoryExperimentController } from '../controllers/evaluation/trajectory-evaluation';
import { createEvaluationController } from '../controllers/evaluation/evaluation';
import { createExperimentFeedbackController } from '../controllers/evaluation/experiment-feedback';
import { createExperimentController } from '../controllers/evaluation/experiments';
import { createExperimentCatalog } from '../../../../packages/core/evaluation/application/experiment-catalog';
import { createDeviceExecutionAuthorizer, parseDeviceEvaluationResult } from '../controllers/foundation/device-protocol/device-execution';
import { createDeviceExecutionSocket, type DeviceSocketHandler } from '../controllers/foundation/device-protocol/device-execution-socket';
import { createDeviceControl } from '../controllers/foundation/device-management/device-control';
import { createHarborBenchmark } from '../../../../extensions/evaluation/benchmarks/harbor';
import { createHarborImports } from '../../../../extensions/evaluation/benchmarks/harbor/import-catalog';
import { createConcurrentWorkTrigger, createWorkTrigger } from '../runtime/work-trigger';
import { deviceBenchmarkKind } from '../../../../packages/core/foundation/device-protocol/benchmark-execution';
import { teamDeviceEvaluationVersion, matchesTeamAsset, harborDeviceEvaluationVersion, deviceEvaluationKind, evaluationCapabilities } from '../../../../packages/core/foundation/device-protocol/evaluation-execution';
import { bearerOf, createProjectAccess, json } from '../http/shared/project-request';
import { createObservedIpResolver } from '../http/modules/observation/observation-observed-ip';
import { databaseConfig, loggingConfig, positiveInt, required, storageAdapters } from './config';
import { createEvaluatorJudge } from '../../../../packages/core/evaluation/application/evaluator-judge';
import { createPlatformStorage } from '../../../../packages/core/foundation/storage/runtime/platform-runtime';
import { registerTransactions } from '../../../../packages/core/foundation/storage/runtime/operation-host';
import type { WorkQueue } from '../../../../packages/core/foundation/storage/runtime/work-notifications';
import { DEFAULT_PROJECT_ID } from '../../../../packages/core/foundation/common/context/deployment-project';
import type { EvaluationTaskAdmission } from '../../../../packages/core/evaluation/interfaces/internal/evaluation-task-records';

const config = databaseConfig();
const projectId = DEFAULT_PROJECT_ID;
const builtinSkills = loadPlatformSkills();
const optimizationInstructions = builtinSkills.optimization['skill-optimizer'].instructions;
if (process.env.PROJECT_ID && process.env.PROJECT_ID !== projectId) {
  throw new Error('Migrate the existing deployment data to the default project before starting this version.');
}
const token = required('PLATFORM_BOOTSTRAP_TOKEN');
if (!/^[a-zA-Z0-9_-]{1,128}$/.test(projectId) || !/^[!-~]{24,512}$/.test(token)) {
  throw new Error('Invalid observation project or credentials');
}
const instanceId = process.env.API_INSTANCE_ID ?? randomUUID();
const leaseMs = positiveInt('WORKER_LEASE_MS', 20_000, 1_000, 300_000);
const logger = createLogger(loggingConfig());
const capacity = createRuntimeCapacity(positiveInt('AGENT_RUNTIME_MAX_CONCURRENCY', defaultRuntimeConcurrency));
const runtimeOptions = {
  logger, instanceId,
  maximumTimeoutMs: ordinaryExecutionLimits.maxTimeoutSeconds * 1000,
};
const reporter = createErrorReporter(logger);
const storage = createPlatformStorage({ ...config, artifactDirectory: required('PLATFORM_ARTIFACT_DIRECTORY'), adapters: storageAdapters() });
const { transactional: { runner }, analytical: { client: projector }, artifacts } = storage;
const bootstrapAccess = createBootstrapAccess({ projectId, token, principalId: 'observation-api' });
const accountEnabled = process.env.PLATFORM_ACCOUNT_MOCK === '1';
const localAccountEnabled = process.env.PLATFORM_LOCAL_ACCOUNT === '1';
const externalLoginMode = process.env.PLATFORM_EXTERNAL_LOGIN_MODE;
if (externalLoginMode && externalLoginMode !== 'organization' && externalLoginMode !== 'idaas_oauth') {
  throw new Error('Choose organization or idaas_oauth for the external identity mode.');
}
if ([accountEnabled, localAccountEnabled, Boolean(externalLoginMode)].filter(Boolean).length > 1) {
  throw new Error('Choose one account backend.');
}
const configuredAccountOrigin = accountEnabled ? required('PLATFORM_ACCOUNT_MOCK_ORIGIN')
  : localAccountEnabled ? process.env.PLATFORM_PUBLIC_URL : undefined;
const accountOrigin = configuredAccountOrigin ? new URL(configuredAccountOrigin) : undefined;
if (accountOrigin && ((accountOrigin.protocol !== 'https:' && !(localAccountEnabled && accountOrigin.protocol === 'http:')) ||
    accountOrigin.pathname !== '/' ||
    accountOrigin.username || accountOrigin.password || accountOrigin.search || accountOrigin.hash)) {
  throw new Error('Configure a valid account origin.');
}
const listenHost = process.env.API_HOST ?? '127.0.0.1';
const sessionPolicy = {
  idleSeconds: positiveInt('PLATFORM_SESSION_IDLE_SECONDS', defaultAccountSessionPolicy.idleSeconds, 1, 31_536_000),
  maxSeconds: positiveInt('PLATFORM_SESSION_MAX_SECONDS', defaultAccountSessionPolicy.maxSeconds, 1, 31_536_000),
};
if (sessionPolicy.idleSeconds > sessionPolicy.maxSeconds) {
  throw new Error('PLATFORM_SESSION_IDLE_SECONDS must not exceed PLATFORM_SESSION_MAX_SECONDS.');
}
const accountMock = accountEnabled ? createAccountSessionMock({
  projectId, sessionPolicy, administrator: required('PLATFORM_ACCOUNT_MOCK_ADMIN'), password: required('PLATFORM_ACCOUNT_MOCK_ADMIN_PASSWORD'),
}) : undefined;
const localAccount = localAccountEnabled ? createPostgresAccountSessions(runner, {
  projectId, sessionPolicy, administrator: required('PLATFORM_LOCAL_ACCOUNT_ADMIN'), password: required('PLATFORM_LOCAL_ACCOUNT_PASSWORD'),
}) : undefined;
const externalIdentity = externalLoginMode && createPostgresExternalIdentity(runner, {
  projectId, sessionPolicy, origin: required('PLATFORM_EXTERNAL_LOGIN_ORIGIN'),
  provider: externalLoginMode === 'organization' ? createOrganizationIdentity({
    loginUrl: required('PLATFORM_ORGANIZATION_LOGIN_URL'), userInfoUrl: required('PLATFORM_ORGANIZATION_USERINFO_URL'),
    cookieName: required('PLATFORM_ORGANIZATION_COOKIE'), returnParameter: process.env.PLATFORM_ORGANIZATION_RETURN_PARAMETER,
  }) : createOidcIdentity({
    issuer: required('PLATFORM_OIDC_ISSUER'), authorizeUrl: required('PLATFORM_OIDC_AUTHORIZE_URL'),
    tokenUrl: required('PLATFORM_OIDC_TOKEN_URL'), jwksUrl: required('PLATFORM_OIDC_JWKS_URL'),
    clientId: required('PLATFORM_OIDC_CLIENT_ID'), clientSecret: required('PLATFORM_OIDC_CLIENT_SECRET'),
    scope: process.env.PLATFORM_OIDC_SCOPE, allowedGroups: process.env.PLATFORM_OIDC_ALLOWED_GROUPS?.split(',').map(group => group.trim()).filter(Boolean),
  }),
});
const accountService = localAccount ?? accountMock;
const access = accountService || externalIdentity ? createAccessService({
  async authenticate(credential, targetProject) {
    if (localAccount && credential?.startsWith(accountLocalSessionPrefix)) return localAccount.authenticate(credential, targetProject);
    if (accountMock && credential?.startsWith(accountMockSessionPrefix)) return accountMock.authenticate(credential, targetProject);
    if (externalIdentity && credential?.startsWith(externalAccountSessionPrefix)) return externalIdentity.authenticate(credential, targetProject);
    return bootstrapAccess.authenticate({ credential, projectId: targetProject, requestId: '' });
  },
}) : bootstrapAccess;
const authorize = createProjectAccess(access);
const captureKeys = localAccount && createAccountCaptureKeys(token, projectId, localAccount.captureAccount);
const deviceInstallKeys = localAccount && createAccountDeviceInstallKeys(token, projectId, localAccount.captureAccount);
const authorizeCapture = async (...[req, requestedProject, requestId]: Parameters<typeof authorize>) => {
  const personal = requestedProject === projectId && await captureKeys?.verify(bearerOf(req));
  const context = await (personal ? { ...personal, requestId } : authorize(req, requestedProject, requestId));
  return { ...context, captureUsername: personal ? personal.username : undefined };
};
const projectAdmin = (principalId: string) => principalId === 'observation-api' || !!accountService?.hasAdminRole(principalId);
const traceReadPrincipal = (context: WorkspaceContext) => projectAdmin(context.principalId) ? undefined : context.principalId;
const traceSummaries = createTraceSummaryProjection(runner, projector);
const traceVisibility = createTraceVisibilityProjection(runner, projector);
const service = createObservation(createObservationTransactions(runner, projectId, traceReadPrincipal), createObservationProjection(projector, projectId),
  artifacts, reporter, logger, instanceId, leaseMs, traceSummaries.prepare,
  (context, names, verify) => skillRecords.activeSkillVersions(context, names, verify),
  { listExecutions: (context, query) => indexedBrowser.listExecutions(context, query) });
const membership = localAccount?.membership ?? (process.env.PLATFORM_PROJECT_MEMBERS_MOCK === '1'
  ? createProjectMembershipMock(principal => projectAdmin(principal) ? 'admin' : 'member')
  : undefined);
const accessController = createAccessController(access, authorize, membership);
const builtinFaultModes = createBuiltinFaultModes();
const faultModeController = createFaultModeController(builtinFaultModes, authorize);
const maxDatasetBytes = positiveInt('EVALUATION_MAX_DATASET_BYTES', defaultMaxDatasetBytes, 1024, defaultMaxDatasetBytes);
const baseDatasets = createDatasetService(createDatasetTransactions(runner, projectId), {
  maxDocumentBytes: maxDatasetBytes,
  async listFaultModes(context) {
    return (await (benchmark ? benchmark.faultModes(context) : builtinFaultModes.list(context))).items;
  },
});
const nativeDatasetGeneration = createNativeDatasetGeneration({
  datasets: baseDatasets, listTraceDetails: service.listIndexedTraceDetails, records: createDatasetGenerationRecords(runner), reporter, leaseMs,
  maxDatasetBytes,
});
const datasetGeneration = process.env.EVALUATION_DATASET_GENERATION_MOCK === '1'
  ? createDatasetGenerationMock({ datasets: baseDatasets, listTraces: service.listTraces, readTrace: service.getTraceDetail, reporter })
  : nativeDatasetGeneration;
const datasets = datasetGeneration.datasets;
const storedModelConfiguration = process.env.PLATFORM_MODEL_CONFIG_MOCK !== '1' ? createStoredModelConfiguration(runner, {
  canWritePrices: context => projectAdmin(context.principalId),
  recordUsage(context, usage) {
    logger.log(usage.result === 'completed' ? 'info' : 'warn', 'Model invocation',
      { requestId: context.requestId, module: usage.operation, instanceId, jobId: usage.taskId }, usage);
  },
  encryptionKey: process.env.PLATFORM_SETTINGS_ENCRYPTION_KEY,
}) : undefined;
const runtimeConfigured = ['EVALUATION_OPENCODE_BINARY', 'EVALUATION_OPENCODE_CONFIG', 'EVALUATION_OPENCODE_MODEL']
  .some(name => process.env[name] !== undefined);
const configuredRuntime = runtimeConfigured ? createAgentRuntime(createOpenCodeProvider({
  ...runtimeOptions,
  binary: required('EVALUATION_OPENCODE_BINARY'),
  configPath: required('EVALUATION_OPENCODE_CONFIG'),
  model: required('EVALUATION_OPENCODE_MODEL'),
}), { capacity }) : undefined;
const runtime = configuredRuntime ?? (storedModelConfiguration && createAgentRuntime(createOpenCodeProvider({
  ...runtimeOptions,
  binary: bundledOpenCodeBinary(),
}), { capacity, models: storedModelConfiguration }));

const evaluationCompletionOptions = { retryOnTruncation: true } satisfies ModelCompletionOptions;

const readEvaluatedSkill: ReadEvaluatedSkill = async (context, name, version, withActions) => {
  try {
    const selected = version ?? (await nativeSkillCatalog.getSkill(context, name)).activeVersion;
    const record = await nativeSkillCatalog.getVersion(context, name, selected, false);
    let flow = withActions ? await nativeSkillCatalog.getFlow(context, name, selected) : undefined;
    if (flow && !flow.parsed && record.content.trim()) {
      const scope = workspaceContext(context);
      try {
        const model = await resolveWorkspaceCompletion(scope, undefined, evaluationCompletionOptions);
        if (model) flow = await analyzeModelSkillFlow(scope, record.content, model);
      } catch {
        context.signal?.throwIfAborted();
        // An unavailable Skill flow leaves the trace-only rubric applicable.
      }
    }
    return { name, version: selected, content: record.content, actions: flow?.parsed ? skillKeyActions(flow.flow) : [] };
  } catch (error) {
    if (error instanceof ApplicationError && error.definition.category === 'not-found') return;
    throw error;
  }
};

const judgeEvaluator = createEvaluatorJudge({
  async resolveModel(scope) {
    if (!storedModelConfiguration) return;
    const settings = await storedModelConfiguration.readSettings(scope);
    const config = settings.configs.find(item => item.id === settings.activeConfigId);
    return config && bindModelTextForwarder(storedModelConfiguration, config);
  },
});

const gradingDependencies: BuiltinEvaluatorDependencies = {
  referencePointCache: createDatasetReferencePointCache(runner, workspaceContext),
  judge: (context, request, onCall) => judgeEvaluator(workspaceContext(context), request, onCall),
  async search(requestContext, query) {
    const context = workspaceContext(requestContext);
    const settings = await storedModelConfiguration?.readSettings(context);
    if (settings?.searchProvider === 'tavily' && settings.searchCredentialConfigured) {
      return storedModelConfiguration?.search(context, query);
    }
  },
  async readFaultEvents(requestContext, taskId, traceId) {
    const context = workspaceContext(requestContext);
    const { executionId, events } = await rasRecords.listEvents(context, { taskIds: [taskId], limit: 200 });
    return executionId === traceId ? events : [];
  },
  readSkill: readEvaluatedSkill,
};
const verifierImage = resolveVerifierImage(process.env.EVALUATION_HARBOR_VERIFIER_IMAGE);
const gradingSandbox = createHarborGradingSandbox({
  python: process.env.EVALUATION_HARBOR_PYTHON || 'python3',
  image: verifierImage,
  allowPull: (process.env.EVALUATION_HARBOR_VERIFIER_PULL_POLICY || 'missing') === 'missing' && verifierImage.includes('/'),
  concurrency: Number(process.env.EVALUATION_HARBOR_GRADING_CONCURRENCY ?? 4),
  artifacts, builtin: gradingDependencies,
  custom: {
    models: storedModelConfiguration,
    recordTrace: (context, record) => customExperimentEvaluators.recordTrace(context, record),
  },
});
const evaluators = sandboxRegistry(createBuiltinEvaluatorRegistry(gradingDependencies), gradingSandbox);
const runtimes: ExperimentExecutor[] = [];
if (runtime) {
  runtimes.push({
    key: runtime.key, version: runtime.version, usesOwnerModel: !configuredRuntime,
    executeCase: (context, input) => runtime.run(context, { agentKey: runtime.key, prompt: input.prompt, timeoutMs: input.timeoutMs }),
  });
}
const deviceLifecycleMock = process.env.PLATFORM_DEVICE_LIFECYCLE_MOCK === '1';
const deviceLifecycle = deviceLifecycleMock ? createDeviceLifecycleMock() : createStoredDeviceLifecycle(runner);
const deviceConfigured = ['EVALUATION_DEVICE_ID', 'EVALUATION_DEVICE_TOKEN'].some(name => process.env[name] !== undefined);
const deviceTraceOwner = createDeviceTraceOwnerLookup(runner);
async function experimentTraceUsername(owner: WorkspaceContext) {
  if (owner.projectId !== projectId || !localAccount) return;
  return (await localAccount.captureAccount(owner.principalId))?.username;
}
let deviceCommandController: ReturnType<typeof createDeviceCommandController> | undefined;
let fixedDeviceCredentials: { clientId: string; token: string } | undefined;
if (deviceConfigured) {
  const clientId = required('EVALUATION_DEVICE_ID');
  const deviceToken = required('EVALUATION_DEVICE_TOKEN');
  if (deviceToken === token) throw new Error('Project and device credentials must be distinct');
  const commands = createDeviceCommands(createDeviceCommandRecords(runner), async (context, target, operation) => {
    const isWorker = context.principalId === 'evaluation-worker';
    const isDevice = context.principalId === `device:${clientId}`;
    const isOperator = projectAdmin(context.principalId);
    const allowed = operation === 'deliver' ? isDevice : operation === 'enqueue' ? isWorker || isOperator : isWorker || isDevice || isOperator;
    if (!allowed || context.projectId !== projectId || target !== clientId) {
      throw commandError('DEVICE_COMMAND_FORBIDDEN', 'forbidden', '没有该设备命令的访问权限。');
    }
  }, 30_000);
  deviceCommandController = createDeviceCommandController(commands, authorize, 64 * 1024);
  const device = createDeviceEvaluation({ clientId, artifacts, commands, observation: service, traceOwner: deviceTraceOwner,
    traceUsername: experimentTraceUsername, resumeDispatched: true });
  fixedDeviceCredentials = { clientId, token: deviceToken };
  runtimes.push(device.executor);
}
const registeredCommandRecords = createDeviceCommandRecords(runner);
const registeredCommands = createDeviceCommands(registeredCommandRecords, async (context, target, operation) => {
  const isWorker = context.principalId === 'evaluation-worker';
  const isDevice = context.principalId === `device:${target}`;
  const allowed = operation === 'deliver' ? isDevice : operation === 'enqueue' ? isWorker : isWorker || isDevice;
  if (!allowed || context.projectId !== projectId) {
    throw commandError('DEVICE_COMMAND_FORBIDDEN', 'forbidden', '没有该设备命令的访问权限。');
  }
}, 30_000);
async function resolveJiuwenTrace(context: WorkspaceContext, reference: { sessionId: string; requestId?: string }, enterprise: boolean, team = false) {
  const { sessionId, requestId } = reference;
  if (enterprise && !requestId) return;
  const page = await indexedBrowser.listExecutions(context, { taskId: sessionId, scope: 'main', limit: 20 });
  if (page.nextCursor) return;
  const matches = new Set<string>();
  for (const candidate of page.items) {
    if (!candidate.traceId) continue;
    const { spans } = await service.getTraceDetail(context, candidate.traceId);
    if (spans.some(span => matchesJiuwenExecution(span, reference, enterprise, candidate.framework, team))) matches.add(candidate.traceId);
  }
  if (matches.size === 1) return [...matches][0];
}
const listExperimentTargets = createExperimentDeviceTargets(deviceLifecycle, fixedDeviceCredentials && {
  clientId: fixedDeviceCredentials.clientId, canUse: context => projectAdmin(context.principalId),
});
const registeredDevice = createDeviceEvaluation({
  isRunCancelled: createDeviceRunCancellationLookup(runner),
  resumeDispatched: true,
  traceWaitMs: Number(process.env.EVALUATION_HARBOR_TRACE_WAIT_MS ?? '120000'),
  artifacts, commands: registeredCommands, observation: service,
  traceOwner: deviceTraceOwner,
  traceUsername: experimentTraceUsername,
  async validateTarget(context, runId, selection, requireSkillSnapshot, requireConversation, requireParallelSkill, collaboration) {
    const owner = await deviceTraceOwner(context, runId);
    if (requireSkillSnapshot && !owner) return false;
    const { agents } = await listExperimentTargets({ ...context, principalId: owner ?? context.principalId });
    const selected = agents.flatMap(entry => entry.targets).find(target => target.clientId === selection.clientId &&
      target.platform === selection.platform && target.agent === selection.agent && target.supportsGenericTrace &&
      (!requireSkillSnapshot || target.supportsSkillSnapshot) && (!requireParallelSkill || target.supportsParallelSkillCases) &&
      (!requireConversation || target.supportsMultiTurn) &&
      (!collaboration || matchesTeamAsset(target.teamAssets, collaboration.assetRef)) &&
      (!selection.model || target.models.some(model => model.id === selection.model)));
    return Boolean(selected);
  },
  async resolveNativeTrace(context, reference, enterprise, team) {
    const traceId = await resolveJiuwenTrace(context, reference, enterprise, team);
    if (!traceId) return;
    if (reference.text.trim()) return { traceId, text: reference.text };
    const detail = await service.getTraceDetail(context, traceId);
    const selected = outputSpan(detail);
    if (!selected) return;
    const { outputs } = await experimentEvidence.readOutputs(context, { traceId, revision: detail.revision }, 'device-native:' + traceId);
    const output = outputs.get(selected.id) ?? selected.value;
    return { traceId, text: typeof output === 'string' ? output : JSON.stringify(output) };
  },
});
const authorizeDeviceExecution = createDeviceExecutionAuthorizer({
  projectId, fixed: fixedDeviceCredentials, resolve: deviceLifecycle.resolveDevice,
});
const experimentRuntimes = [...runtimes, registeredDevice.executor];
const agentEvaluationVersions = createAgentEvaluationVersionStorage(runner);
const experimentWatch = createExperimentWatch({
  records: createExperimentWatchRecords(runner), observation: service, projection: executionProjection, reporter, leaseMs,
  readFrozenSpans: (context, artifact, traceId) => readTraceSnapshotSpans(context, artifacts, artifact, traceId),
  evaluators,
});
const experimentEvidence = createExperimentEvidence(service, artifacts);
const readOrdinaryTraceSources = createOrdinaryExperimentTraceSourceReader(runner);
const traceBrowserIndex = createClickHouseTraceBrowserIndex(runner, projector, traceReadPrincipal, traceVisibility,
  async (context, traceIds) => {
    const sources = await readOrdinaryTraceSources(context, traceIds);
    if (sources.every(source => source.agentLabel)) return sources;
    const { agents } = await listExperimentTargets(context);
    const labels = new Map(agents.filter(agent => agent.platform === 'openjiuwen' && agent.label !== agent.name)
      .map(agent => [agent.name, agent.label]));
    return sources.map(source => ({ ...source, agentLabel: source.agentLabel ?? labels.get(source.agentId) }));
  });
const customExperimentEvaluators = {
  resolve: (...args: Parameters<typeof resolveCustomTrajectoryEvaluator>) => resolveCustomTrajectoryEvaluator(...args),
  recordTrace: createEvaluatorTraceRecorder(service, reporter, instanceId, experimentTraceUsername),
};
const readTraceSources = (context: WorkspaceContext, traceIds: readonly string[]) =>
  traceBrowserIndex.find(context, { traceIds, scope: 'main', fields: 'light' });
const experiments = createExperimentService({
  records: createExperimentRecords(runner, projectId), datasets, evaluators,
  customEvaluators: customExperimentEvaluators,
  evidence: experimentEvidence, runtimes: experimentRuntimes, reporter, instanceId, leaseMs,
  readTraceSources,
  agentVersions: agentEvaluationVersions,
  scoreWatchCase: experimentWatch.scoreFrozenCase,
  comparisonTraces: (context, page) => service.listIndexedTraceDetails(context, page),
  listDeviceExecutionTargets: listExperimentTargets,
});
const maxEvaluationBodyBytes = positiveInt('EVALUATION_MAX_BODY_BYTES', 4 * 1024 ** 2, 1024, 64 * 1024 ** 2);
const datasetGenerationController = datasetGeneration
  ? createDatasetGenerationController(datasetGeneration, authorize, maxEvaluationBodyBytes) : undefined;
const externalAccountMode = accountMock ? process.env.PLATFORM_ACCOUNT_MOCK_EXTERNAL_MODE : undefined;
if (externalAccountMode && externalAccountMode !== 'organization' && externalAccountMode !== 'idaas_oauth') {
  throw new Error('Choose organization or idaas_oauth for the account fixture provider.');
}
const accountsController = createAccountsController(accountService, maxEvaluationBodyBytes, accountOrigin?.origin,
  accountMock && (externalAccountMode === 'organization' || externalAccountMode === 'idaas_oauth')
    ? { mode: externalAccountMode, service: createExternalLoginFixture(accountMock, projectId) } : undefined,
  externalIdentity ? { service: externalIdentity, reporter } : undefined);
const installDistribution = process.env.PLATFORM_INSTALL_DOWNLOAD_MOCK === '1' ? createClientInstallDownloadMock()
  : createFilesystemInstallDownloads(process.env.PLATFORM_INSTALL_ARTIFACT_DIRECTORY);
const installDownloadController = createClientInstallDownloadController(
  installDistribution,
  authorize, projectId,
  captureKeys && deviceInstallKeys ? { keys: captureKeys, installKeys: deviceInstallKeys,
    installers: origin => createPersonalInstallers(installDistribution, origin),
    installation: localAccount && process.env.PLATFORM_USERNAME_INSTALL_ENABLED === 'true'
      ? createInstallationAccountService(localAccount.integration, captureKeys) : undefined,
  } : undefined,
  accountOrigin?.origin,
);
const deviceManagement = process.env.PLATFORM_DEVICE_MANAGEMENT_MOCK === '1'
  ? createDeviceManagementMock(Date.now, deviceLifecycle.listRegistered) : createStoredDeviceConfiguration(runner, deviceLifecycle.listRegistered);
const deviceLifecycleController = createDeviceLifecycleController(
  deviceLifecycle, authorize, projectId, maxEvaluationBodyBytes, deviceManagement, captureKeys, deviceInstallKeys,
);
const deviceManagementController = createDeviceManagementController(deviceManagement, authorize, projectId, maxEvaluationBodyBytes);
const qualityInsight = process.env.EVALUATION_QUALITY_INSIGHT_MOCK === '1'
  ? createQualityInsightMock({ listTraces: service.listTraces, readTrace: service.getTraceDetail })
  : createNativeQualityInsights({
    listTraceDetails: service.listIndexedTraceDetails, readTrajectory: createQualityTrajectoryReader(runner),
    projectExecution: trace => indexedExecutions(trace)[0],
  });
const qualityInsightController = createQualityInsightController(qualityInsight, authorize);
const canReadUsage = ({ principalId }: Pick<WorkspaceContext, 'principalId'>) => projectAdmin(principalId);
const usageController = createUsageController(
  process.env.PLATFORM_USAGE_MOCK === '1' ? createUsageMock(canReadUsage)
    : createStoredUsage(runner, canReadUsage, { enabled: process.env.AGENT_INSIGHT_USAGE_ENABLED === '1' }),
  authorize, projectId, maxEvaluationBodyBytes,
);
const rasCapabilityController = createRasCapabilityController(
  process.env.PLATFORM_RAS_CAPABILITY_MOCK === '1' ? createRasCapabilityMock() : createStoredRasCapabilities(runner),
  authorize, projectId, maxEvaluationBodyBytes, projectAdmin,
);
const faultMockEnabled = process.env.PLATFORM_FAULT_INJECTION_MOCK === '1';
const faultLifecycle = faultMockEnabled ? createFaultInjectionMock() : createFaultLifecycle({
  artifacts,
  records: createFaultLifecycleRecords(runner, (session, context, framework, taskId, events) =>
    appendRasEvents(session, workspaceContext(context), events.map(event => ({
      ...event, taskId, framework, payload: event.payload as ObservationValue | undefined,
    })))),
  ...createFaultWorkerDistribution(process.env.PLATFORM_FAULT_DISTRIBUTION_DIRECTORY),
  readObservedEvidence: (context, taskId) => readFaultObservedEvidence(workspaceContext(context), taskId, {
    resolveExecution: async (ctx, id) => (await indexedBrowser.findUniqueByTaskIds(ctx, [id])).get(id) ?? undefined,
    readTrace: service.getTraceDetail, listRasEvents: rasRecords.listEvents,
  }),
  leaseMs: positiveInt('PLATFORM_FAULT_LEASE_MS', 60_000, 1_000, 300_000),
  async catalog(context, platform) {
    const { items } = await builtinFaultModes.list(workspaceContext(context), platform);
    return items.map(item => ({ id: item.id, name: item.id, skillName: item.id, labelZh: item.name,
      labelEn: item.nameEn ?? item.id, description: item.description, platforms: item.supportedPlatforms, submodes: item.submodes.map(value => value.id) }));
  },
});
const faultInjectionController = createFaultInjectionController(faultLifecycle, authorize, maxEvaluationBodyBytes, {
  projectId, managed: !faultMockEnabled,
});
const modelConfiguration = storedModelConfiguration ?? createModelConfigurationMock(context => projectAdmin(context.principalId));
const documentParsingController = createDocumentParsingController({
  documents: createDocumentParser(process.env.PLATFORM_PDFTOTEXT_BINARY),
  authorize, maxBodyBytes: maxEvaluationBodyBytes,
});
const modelConfigurationController = modelConfiguration
  ? createModelConfigurationController(modelConfiguration, authorize, projectId, maxEvaluationBodyBytes) : undefined;
const quickstartGuideController = createQuickstartGuideController(
  process.env.PLATFORM_QUICKSTART_GUIDE_MOCK === '1' ? createQuickstartGuideMock() : createStoredQuickstartGuide(runner),
  authorize, projectId, maxEvaluationBodyBytes,
);
const customEvaluator = process.env.EVALUATION_CUSTOM_EVALUATOR_MOCK === '1'
  ? createCustomEvaluatorMock()
  : createCustomEvaluatorCatalogue(createCustomEvaluatorPostgresql(runner), artifacts, async (context, skill) => {
    if (skill.sourceOwner && skill.sourceOwner !== context.principalId) throw unavailableTrajectoryEvaluator();
    const version = await nativeSkillCatalog.getVersion(context, skill.name, skill.version, true);
    return Object.entries(version.fileContents ?? {}).map(([path, text]) => ({ path: skill.name + '/' + path, bytes: Buffer.from(text) }));
  });
const customEvaluatorController = createCustomEvaluatorController(customEvaluator, authorize, maxEvaluationBodyBytes);
const resolveCustomTrajectoryEvaluator = createTrajectoryCustomEvaluatorResolver(customEvaluator, async (context, reference) => {
  if (reference.sourceOwner && reference.sourceOwner !== context.principalId) throw unavailableTrajectoryEvaluator();
  return (await nativeSkillCatalog.getVersion(context, reference.name, reference.version, false)).content;
}, async (context, id, version, reference) => {
  const files = reference.kind === 'library'
    ? Object.entries((await nativeSkillCatalog.getVersion(context, reference.name, reference.version, true)).fileContents ?? {})
      .map(([path, text]) => ({ path, bytes: Buffer.from(text) }))
    : await customEvaluator.readExecutionSkill?.(context, id, reference.name, version);
  if (!files?.length) return;
  const bundle = Buffer.from(JSON.stringify(files.map(file => ({ path: file.path, bytes: Buffer.from(file.bytes).toString('base64') }))));
  return artifacts.put(context, (async function* () { yield bundle; })());
});
const agentEvaluationVersionsController = createAgentEvaluationVersionsController(agentEvaluationVersions, authorize);
const benchmarkMockEnabled = process.env.EVALUATION_BENCHMARK_MOCK === '1';
const benchmarkCallbacksRequested = benchmarkMockEnabled && [
  'EVALUATION_BENCHMARK_CALLBACK_DEVICE_SECRET', 'EVALUATION_BENCHMARK_CALLBACK_EVALUATION_SECRET',
].some(name => process.env[name] !== undefined);
let benchmarkCallbacks: { projectId: string; deviceSecret: string; evaluationSecret: string } | undefined;
if (benchmarkCallbacksRequested) {
  const deviceSecret = required('EVALUATION_BENCHMARK_CALLBACK_DEVICE_SECRET');
  const evaluationSecret = required('EVALUATION_BENCHMARK_CALLBACK_EVALUATION_SECRET');
  if (new Set([token, deviceSecret, evaluationSecret]).size !== 3) {
    throw new Error('Benchmark Mock callback secrets must be distinct from each other and the project token');
  }
  benchmarkCallbacks = { projectId, deviceSecret, evaluationSecret };
}
const benchmarkManifestPath = process.env.EVALUATION_BENCHMARK_MANIFEST;
const benchmarkManifest = !benchmarkMockEnabled && benchmarkManifestPath
  ? parseBenchmarkManifest(JSON.parse(readFileSync(benchmarkManifestPath, 'utf8'))) : undefined;
const defaultHarborImport = process.env.EVALUATION_HARBOR_STORE && process.env.EVALUATION_BENCHMARK_SIGNING_KEY;
const harborImports = !benchmarkMockEnabled && (process.env.EVALUATION_HARBOR_IMPORTS || defaultHarborImport) ? createHarborImportCatalog(createHarborImportRecords(runner), createHarborImports({
  configPath: process.env.EVALUATION_HARBOR_IMPORTS,
  report: error => reporter.capture(error, { requestId: randomUUID(), module: 'harbor-hub-import', instanceId }),
  store: required('EVALUATION_HARBOR_STORE'),
  harborCli: process.env.EVALUATION_HARBOR_CLI,
  python: process.env.EVALUATION_HARBOR_PYTHON,
  reservedIds: benchmarkManifest ? [benchmarkManifest.id] : undefined,
  parseManifest: parseBenchmarkManifest,
}), error => reporter.capture(error, { requestId: randomUUID(), module: 'harbor-hub-import', instanceId })) : undefined;
const nativeBenchmark = !benchmarkMockEnabled && (benchmarkManifest || harborImports) ? (() => {
  const signingKey = required('EVALUATION_BENCHMARK_SIGNING_KEY');
  const evaluatorUrl = process.env.EVALUATION_BENCHMARK_EVALUATOR_URL;
  const evaluatorToken = evaluatorUrl ? required('BENCHMARK_EVALUATOR_ADMISSION_TOKEN') : undefined;
  if (signingKey === token || evaluatorToken && (evaluatorToken === token || evaluatorToken === signingKey)) {
    throw new Error('Benchmark signing, evaluator admission, and project credentials must be distinct.');
  }
  return createNativeBenchmark({
    readAgentSkill: async (context, name, version) => (await nativeSkillCatalog.getVersion(context, name, version, true)).fileContents,
    records: createBenchmarkRecords(runner), artifacts, devices: deviceLifecycle, signingKey, faultModes: builtinFaultModes.list,
    deviceLeaseMs: positiveInt('EVALUATION_BENCHMARK_DEVICE_LEASE_MS', 30_000, 1000, 120_000),
    manifest: benchmarkManifest,
    harborPreflight: true,
    reliabilityMaxSlots: positiveInt('EVALUATION_RELIABILITY_MAX_SLOTS', 2000, 1, 100_000),
    importedManifests: harborImports?.list,
    importedDatasetDescription: harborImports?.description,
    harbor: process.env.EVALUATION_HARBOR_STORE
      ? createHarborBenchmark(process.env.EVALUATION_HARBOR_STORE, artifacts, process.env.EVALUATION_HARBOR_PYTHON,
        positiveInt('EVALUATION_HARBOR_TASK_MAX_EXTRACTED_MIB', 64, 1, 256) * 1024 ** 2)
      : undefined,
    additionalEvaluation: {
      evaluators, readTrajectory: experimentEvidence.readTrajectory,
      async resolveEnterpriseTrace(context, { sessionId, requestId }) {
        return resolveJiuwenTrace(context, { sessionId, requestId }, true);
      },
      custom: customExperimentEvaluators,
      async freezeTrace(context, traceId, key) {
        try {
          const trace = await service.getTraceDetail(context, traceId);
          if (trace.indexing || !trace.spans.length) return;
          const { artifact, outputs } = await experimentEvidence.readOutputs(context, { traceId, revision: trace.revision }, key);
          const selected = outputSpan(trace);
          const output = selected && outputs.get(selected.id);
          return { artifact, ...(output !== undefined && Buffer.byteLength(JSON.stringify(output)) <= 256 * 1024 && { output }) };
        } catch (error) {
          if (!(error instanceof ApplicationError) || !['not-found', 'conflict'].includes(error.definition.category)) throw error;
        }
      },
    },
    dispatchEvaluation: evaluatorUrl && evaluatorToken ? createBenchmarkEvaluatorDispatch({
      evaluatorUrl, token: evaluatorToken, platformUrl: required('BENCHMARK_PLATFORM_URL'),
    }) : undefined,
    reporter: error => reporter.capture(error, { requestId: randomUUID(), module: 'benchmark', instanceId }),
  });
})() : undefined;
const benchmark = benchmarkMockEnabled ? createBenchmarkMock({ callbacks: benchmarkCallbacks }) : nativeBenchmark;
const benchmarkController = benchmark ? createBenchmarkController(benchmark, authorize, maxEvaluationBodyBytes, nativeBenchmark) : undefined;
const artifactUploadController = createArtifactUploadController(artifacts, benchmarkArtifactAdmissions(nativeBenchmark?.artifactUpload),
  Math.min(maxEvaluationBodyBytes, 16 * 1024 ** 2));
const mockStandaloneTrajectory = process.env.EVALUATION_TRAJECTORY_MOCK === '1';
const mockExperimentTrajectory = process.env.EVALUATION_EXPERIMENT_TRAJECTORY_MOCK === '1';
const nativeTrajectory = createNativeTrajectory({
  freezeSkills: (context, spans, withActions) => readObservedSkills(context, spans, readEvaluatedSkill, withActions),
  evaluators, freeze: (context, traceId, options, key) => service.freeze(context, traceId, options, key),
  readFrozenSpans: (context, artifact, traceId) => readTraceSnapshotSpans(context, artifacts, artifact, traceId),
  executionProjection,
  records: createTrajectoryRecords(runner), observation: service, datasets, reporter, leaseMs,
  resolveTasks: (context, ids) => indexedBrowser.findUniqueByTaskIds(context, ids),
  gradingSandbox, customEvaluator: resolveCustomTrajectoryEvaluator,
  judge: judgeTrajectory,
});
const trajectory = mockStandaloneTrajectory ? createTrajectoryEvaluationMock() : nativeTrajectory.standalone;
const trajectoryController = createTrajectoryEvaluationController(trajectory, authorize, maxEvaluationBodyBytes);
const trajectoryExperiment = mockExperimentTrajectory ? createTrajectoryExperimentMock() : nativeTrajectory.experiments;
const nativeEvaluationConfiguration = createEvaluationConfiguration(createEvaluationConfigurationPostgresql(runner), reporter, {
  canBackfillAll: context => projectAdmin(context.principalId),
  completeText: async (context, prompt) => (await completeWorkspaceText(context, prompt))?.text,
  leaseMs,
  async readSkillActions(context, name, version) {
    const selected = version ?? (await nativeSkillCatalog.getSkill(context, name)).activeVersion;
    const parsed = await nativeSkillCatalog.getFlow(context, name, selected);
    return parsed.parsed ? parsed.flow.steps.map(step => step.description || step.name) : [];
  },
});
const evaluationConfiguration = process.env.EVALUATION_CONFIGURATION_MOCK === '1'
  ? createEvaluationConfigurationMock({ reporter }) : nativeEvaluationConfiguration;
const evaluationConfigurationController = createEvaluationConfigurationController(evaluationConfiguration, authorize, maxEvaluationBodyBytes,
  createDocumentParser(undefined, 512 * 1024));
const externalScores = createExternalScoreImports(runner);
const evaluationTaskRecords = createEvaluationTaskRecords(runner,
  kind => kind === diagnosisOptimizationKind ? 'skill-optimization' : 'evaluation-task');
const evaluationJobs = createEvaluationJobs({
  records: evaluationTaskRecords, datasets, configs: evaluationConfiguration, evaluators, runtimes,
  readTrace: service.getTraceDetail, readTrajectory: experimentEvidence.readTrajectory,
  model: (context, prompt, configId) => completeWorkspaceText(context, prompt, configId, evaluationCompletionOptions), reporter,
  async readEvidence(context, input) {
    const pinned = await service.getFrozenSnapshot(context, input.traceId, input.artifact);
    return { traceId: pinned.traceId, artifact: pinned.artifact, spans: await readTraceSnapshotSpans(context, artifacts, pinned.artifact, pinned.traceId) };
  },
});
const evaluationRequestsMockEnabled = process.env.EVALUATION_REQUESTS_MOCK === '1';
const traceBackflow = createTraceBackflow(service.getTraceDetail, datasets, createTraceBackflowPostgresql(runner), indexedExecutionTrace,
  maxDatasetBytes);
const evaluationRequests = evaluationRequestsMockEnabled
  ? createEvaluationRequestMock({ readTrace: service.getTraceDetail, datasets, selectExecutionTrace: indexedExecutionTrace, maxDatasetBytes }) : evaluationJobs.service;
const evaluationRequestsController = createEvaluationRequestsController(evaluationRequests, authorize, maxEvaluationBodyBytes,
  id => id.startsWith(evaluationRequestsMockEnabled ? 'evaluation-job-mock-' : nativeEvaluationJobPrefix));
const externalScoreImportsController = createExternalScoreImportsController(externalScores, authorize, maxEvaluationBodyBytes);
const evaluationRecordController = createEvaluationRecordController(createEvaluationRecordReader(createWorkbenchQualityRecords(runner)), authorize);
const traceBackflowController = createTraceBackflowController(traceBackflow, authorize, maxEvaluationBodyBytes);
const experimentRetries = createExperimentRetries({
  records: createExperimentRetryRecords(runner), evaluators, runtimes: experimentRuntimes, reporter, instanceId, leaseMs,
  customEvaluators: customExperimentEvaluators,
  resolveSourceTrace: registeredDevice.resolveSourceTrace,
  scoreWatchCase: experimentWatch.scoreFrozenCase, readTrajectory: experimentEvidence.readTrajectory, readTrace: service.getTraceDetail,
});
const experimentRetryController = createExperimentRetryController(experimentRetries, authorize);
const managedExperimentMutations = createManagedExperimentMutations({
  records: createManagedExperimentRecords(runner), datasets, observation: service, readTraceSources,
  evidence: experimentEvidence, evaluators, customEvaluators: customExperimentEvaluators, projection: executionProjection,
});
const ordinaryExperimentManagement = createExperimentManagementReader({
  experiments, datasets, readTrace: service.getTraceDetail, readPlan: managedExperimentMutations.readPlan,
  watch: experimentWatch,
  async readSnapshot(context, source) {
    const saved = await service.getFrozenSnapshot(context, source.traceId, source.artifact);
    const { spans, team } = await readTraceSnapshot(context, artifacts, saved.artifact, saved.traceId);
    // Identical subtrees in different Trace revisions share one content-addressed artifact.
    return { ...source, interactionCount: traceInteractionCount(spans) +
      (team?.members.reduce((sum, member) => sum + traceInteractionCount(member.spans), 0) ?? 0) };
  },
});
const diagnosis = process.env.DIAGNOSIS_WORKSPACE_MOCK === '1'
  ? createDiagnosisMock({ executionId: mockTraceDiagnosisRoutes.demoExecution.executionId }) : undefined;
const workbenchMockEnabled = process.env.EVALUATION_WORKBENCH_MOCK === '1';
const managedExperimentMutationController = createManagedExperimentMutationController(
  managedExperimentMutations, authorize, maxEvaluationBodyBytes, !workbenchMockEnabled,
);
const skillOptimization = process.env.OPTIMIZATION_WORKSPACE_MOCK === '1' ? createSkillOptimizationMock({
  additionalSkills: workbenchMockEnabled ? [workbenchMockSkillVersions] : [],
  readDiagnosis: diagnosis ? (context, id) => diagnosis.getRun({ ...context, workspaceId: context.projectId }, id) : undefined,
}) : undefined;
const skillRecords = createSkillCatalogRecords(runner, projectId, createSkillUsage(service), async (context, content) => {
  const model = await resolveWorkspaceCompletion(context);
  return model && analyzeModelSkillFlow(context, content, model);
});
const enterpriseJournal = createSettingDocument<EnterpriseSyncJournal>(runner, 'enterprise-skill-sync', 'principal', () => ({}));
const enterpriseSync = createEnterpriseSkillSync({
  source: process.env.ORG_SKILL_LIST_URL ? createEnterpriseSkillHttp({
    listUrl: process.env.ORG_SKILL_LIST_URL, downloadUrl: required('ORG_SKILL_DOWNLOAD_URL'), token: process.env.ORG_SKILL_TOKEN,
    archiveOrigins: (process.env.ORG_SKILL_ARCHIVE_ORIGINS ?? '').split(',').map(value => value.trim()).filter(Boolean),
  }) : undefined,
  journal: enterpriseJournal,
  store: (context, name, files, key, lease) => skillRecords.storeEnterpriseSkill(context, name, files, key,
    db => enterpriseJournal.verifyInTransaction(db, context, state => requireEnterpriseSyncLease(state, lease))),
  reportError: (error, context) => reporter.capture(error, { requestId: context.requestId, module: 'optimization', instanceId }).response,
});
const nativeSkillCatalog = { ...skillRecords, ...enterpriseSync };
async function readDiagnosisSkillDigest(context: WorkspaceContext, name: string, version: number, contentSha256?: string) {
  try {
    const recorded = await nativeSkillCatalog.getVersion(context, name, version, false);
    return matchesRecordedSkillContent(recorded.content, contentSha256) ? recorded.skill.digest : undefined;
  } catch (error) {
    if (error instanceof ApplicationError &&
      ['not-found', 'forbidden', 'invalid-input'].includes(error.definition.category)) return undefined;
    throw error;
  }
}
const optimizationSessionRecords = createSkillOptimizationSessionRecords(runner, nativeSkillCatalog.publishOptimizationDraft);
const nativeOptimization = createSkillOptimizationSessions({
  projectId, catalog: nativeSkillCatalog, records: optimizationSessionRecords,
  readDiagnosisRun: (context, id) => diagnosisCopilot.readRun(context, id),
  inspect: scanWorkbenchStatic,
  instructions: optimizationInstructions,
  resolution: (id, version) => createSettingDocument(runner, 'skill-point-resolutions:' + id + ':' + version, 'principal', () => ({})),
  async bindCompletion(context, taskId) {
    const complete = await bindSkillEdits(context);
    return (scope, prompt, attempt) => complete(scope, prompt, { operation: 'skill-optimization', taskId, attempt, json: true });
  },
});
const debugRecords = createTraceDiagnosisRecords(runner);
const diagnosisServices = composeDiagnosis({
  runner, records: debugRecords, projectId, observation: service, projection: executionProjection, artifacts,
  runtime,
  models: storedModelConfiguration,
  registeredRuntime: storedModelConfiguration && createRegisteredDiagnosisRuntime(storedModelConfiguration, logger, instanceId,
    capacity, process.env.EVALUATION_OPENCODE_BINARY),
  registryPath: process.env.DIAGNOSIS_ANALYZER_REGISTRY || undefined,
  defaultAnalyzerKey: process.env.DIAGNOSIS_DEFAULT_ANALYZER_KEY || undefined,
  readSkillDigest: readDiagnosisSkillDigest, logger, instanceId,
  async resolveTeamSkill(context, name, loadedAt, files) {
    // Only a unique, pre-existing revision matching every observed file can be pinned.
    // Active version and semantic front matter are not evidence of the executed revision.
    try {
      const catalog = await nativeSkillCatalog.getSkill(context, name);
      const revisions = catalog.versions.filter(v => Date.parse(v.createdAt) <= loadedAt);
      if (!revisions.length || revisions.length > 32 || !files.has('SKILL.md')) return;
      let match;
      for (const { version } of revisions) {
        const candidate = await nativeSkillCatalog.getVersion(context, name, version, true);
        if (![...files].every(([path, content]) => candidate.fileContents?.[path] === content)) continue;
        if (match) return;
        match = { name, version, digest: candidate.skill.digest };
      }
      return match;
    } catch (error) {
      if (!(error instanceof ApplicationError) || !['not-found', 'forbidden', 'invalid-input'].includes(error.definition.category)) throw error;
    }
  },
  reportError: (error, context, jobId) => reporter.capture(error, { requestId: context.requestId, module: 'diagnosis', instanceId, jobId }).response,
});
const diagnosisRunController = createDiagnosisRunController(diagnosisServices.runs, authorize, maxEvaluationBodyBytes);
const persistedDiagnosisReports = diagnosisServices.runs;
const readDiagnosisOptimizationSource = diagnosisServices.readOptimizationSource;
const nativeWorkbenchRecords = createWorkbenchRecords(runner);
const nativeCandidateRecords = createCandidateRecords(runner, skillRecords.publishOptimizationDraft);
const candidateComposition = composeOptimizationCandidates({
  records: nativeCandidateRecords, tasks: evaluationTaskRecords,
  workbench: nativeWorkbenchRecords, quality: createWorkbenchQualityRecords(runner),
  experiments, readExperimentPlan: managedExperimentMutations.readPlan, readTrace: service.getTraceDetail,
  catalog: nativeSkillCatalog, sessions: nativeOptimization, complete: completeWorkspaceText, runtime,
  instructions: optimizationInstructions,
  diagnose: readDiagnosisOptimizationSource,
  comparison: createCandidateComparison({
    datasets, evaluators, runtime,
    async readEvidence(context, traceId, reference) {
      const snapshot = await service.getFrozenSnapshot(context, traceId, reference);
      return readTraceSnapshotSpans(context, artifacts, snapshot.artifact, snapshot.traceId);
    },
  }),
});
const diagnosisCopilot = composeDiagnosisCopilot({
  projectId, runner, workbench: nativeWorkbenchRecords, sessions: optimizationSessionRecords, candidates: nativeCandidateRecords,
  tasks: evaluationTaskRecords, runtime, diagnose: readDiagnosisOptimizationSource, resolveVersion: nativeSkillCatalog.resolveVersion,
  retest: candidateComposition.retestFromSource,
  instructions: optimizationInstructions,
  reportRetestError: (error, context, jobId) => reporter.capture(error, {
    requestId: context.requestId, module: 'optimization-diagnosis-retest', jobId, instanceId,
  }).response,
});
const nativeOptimizationCatalog = { ...nativeSkillCatalog, ...nativeOptimization, ...candidateComposition.candidates };
const skillCatalog = skillOptimization ?? nativeSkillCatalog;
const interactionFixturesEnabled = process.env.PLATFORM_AGENT_RUNTIME_MOCK === '1';
const reportAgentError = (error: unknown, context: CallContext) =>
  reporter.capture(error, { requestId: context.requestId, module: 'agent-runtime', instanceId }).response;
const interactive = process.env.PLATFORM_INTERACTIVE_OPENCODE_ORIGIN ? createInteractiveAgent({
  provider: createOpenCodeInteractiveProvider({
    origin: required('PLATFORM_INTERACTIVE_OPENCODE_ORIGIN'), password: required('PLATFORM_INTERACTIVE_OPENCODE_PASSWORD'),
    username: process.env.PLATFORM_INTERACTIVE_OPENCODE_USERNAME,
  }),
  records: createPostgresDialogRecords(runner), report: reportAgentError,
}) : undefined;
const skillGenerator = skillOptimization ? createSkillGeneratorMock(skillOptimization, {
  interactionFixtures: interactionFixturesEnabled,
  readSettings: modelConfiguration && (async context => {
    const settings = await modelConfiguration.readSettings(context);
    return { configs: settings.configs, webSearchAvailable: settings.searchProvider === 'tavily' && settings.searchCredentialConfigured };
  }),
}) : createSkillGenerator(createSkillGeneratorRecords(runner, projectId), skillCatalog, artifacts, {
  models: storedModelConfiguration,
  async generate(context, { settings, prompt }) {
    if (!settings.modelConfigId && configuredRuntime) return (await configuredRuntime.run(context, { agentKey: configuredRuntime.key, prompt, timeoutMs: 120_000 })).text;
    throw new ApplicationError({ code: 'OPTIMIZATION_GENERATION_PROVIDER_REQUIRED', category: 'unavailable',
      safeMessage: 'Configure a Skill generation model before submitting a request.', retryable: false });
  },
  search: storedModelConfiguration?.search, interactive,
  instructions: builtinSkills.optimization['skill-generator'].instructions,
});
const agentTaskJournal = interactionFixturesEnabled ? { read: async () => emptyAgentTaskJournal() }
  : createSettingDocument(runner, 'agent-runtime-console', 'principal', emptyAgentTaskJournal);
const platformOperationsController = createPlatformOperationsController({
  background: createAgentBackgroundTaskReader(agentTaskJournal), replyToGenerator: skillGenerator?.reply,
}, authorize, maxEvaluationBodyBytes);
const skillOptimizationController = createSkillOptimizationController(skillOptimization ?? nativeOptimizationCatalog, authorize, maxEvaluationBodyBytes, skillGenerator,
  (error, context) => reporter.capture(error, { requestId: context.requestId, module: 'optimization', instanceId }).response);
function workspaceContext(context: CallContext): WorkspaceContext {
  return { ...context, workspaceId: 'workspaceId' in context && typeof context.workspaceId === 'string' ? context.workspaceId : context.projectId };
}
async function resolveWorkspaceCompletion(context: WorkspaceContext, configId?: string, options?: ModelCompletionOptions) {
  const configuration = storedModelConfiguration;
  if (configuration) {
    const settings = await configuration.readSettings(context);
    const config = settings.configs.find(item => item.id === (configId ?? settings.activeConfigId));
    if (config) {
      const binding = await configuration.bindModel(context, config.id);
      return async (scope: WorkspaceContext, prompt: string) => ({
        text: await configuration.completeBoundText(scope, binding, prompt, { ...options, operation: 'workspace-generation', taskId: scope.requestId }),
        modelLabel: config.model,
      });
    }
  }
  if (configId) throw new ApplicationError({ code: 'MODEL_CONFIGURATION_NOT_FOUND', category: 'not-found',
    safeMessage: 'The selected model configuration was not found.', retryable: false });
}
async function judgeTrajectory(context: WorkspaceContext, prompt: string, model?: string, system?: string) {
  if (storedModelConfiguration) {
    const config = selectJudgeModel(await storedModelConfiguration.readSettings(context), model);
    if (config) {
      return storedModelConfiguration.completeText(context, config.id, prompt, { ...evaluationCompletionOptions, system });
    }
  }
  throw new ApplicationError({ code: 'TRAJECTORY_MODEL_REQUIRED', category: 'unavailable',
    safeMessage: 'Configure a model before running trajectory evaluation.', retryable: false });
}
async function completeWorkspaceText(context: WorkspaceContext, prompt: string, configId?: string, options?: ModelCompletionOptions) {
  const completion = await resolveWorkspaceCompletion(context, configId, options);
  if (completion) return completion(context, prompt);
  if (!configuredRuntime) return undefined;
  const { text } = await configuredRuntime.run(context, { agentKey: configuredRuntime.key, prompt, timeoutMs: 120_000 });
  return { text, modelLabel: process.env.EVALUATION_OPENCODE_MODEL ?? configuredRuntime.key };
}
const nativeWorkbench = workbenchMockEnabled ? undefined : createNativeWorkbench({
  records: nativeWorkbenchRecords, catalog: nativeSkillCatalog, datasets, evaluators, benchmark: nativeBenchmark,
  customEvaluators: { ...customExperimentEvaluators, list: context => listPublishedExperimentEvaluators(context, customEvaluator) },
  observation: service, evidence: createExperimentEvidence(service, artifacts), reporter, runtime,
  device: {
    async targets(context) {
      const { agents } = await listExperimentTargets(context);
      return agents.flatMap(entry => entry.targets.filter(target => target.supportsSkillSnapshot).map(target => ({
        key: target.clientId + ':' + (target.platform === 'opencode' ? '' : target.platform + ':') + target.agent,
        version: harborDeviceEvaluationVersion, platform: target.platform,
        hostname: target.hostname || target.clientId, agent: target.agent, models: target.models.map(model => model.id),
        supportsSkillSnapshot: true, supportsTriggerRouting: false, maxTimeoutSeconds: 300,
        maxConcurrency: target.supportsParallelSkillCases ? ordinaryExecutionLimits.maxConcurrency : 1,
        selection: { clientId: target.clientId, platform: target.platform, agent: target.agent },
      })));
    },
    resolveSourceTrace: registeredDevice.resolveSourceTrace,
    execute: (context, input) => registeredDevice.executor.executeCase({ ...context, principalId: 'evaluation-worker' }, input),
  },
  triggerActivity: createSkillTriggerModel(storedModelConfiguration),
});
async function bindSkillEdits(context: WorkspaceContext, expectedRevision?: string) {
  const configuration = storedModelConfiguration;
  const id = configuration && (await configuration.readSettings(context)).activeConfigId;
  if (configuration && id) {
    const binding = await configuration.bindModel(context, id);
    if (expectedRevision && binding.revision !== expectedRevision) {
      throw new ApplicationError({ code: 'MODEL_CONFIGURATION_CHANGED', category: 'conflict',
        safeMessage: 'Run static evaluation again with the current model configuration.', retryable: false });
    }
    return (scope: WorkspaceContext, prompt: string, options: ModelCompletionOptions) =>
      configuration.completeBoundText(scope, binding, prompt, { ...options, requireActive: true });
  }
  if (configuredRuntime && !expectedRevision) {
    return async (scope: WorkspaceContext, prompt: string) =>
      (await configuredRuntime.run(scope, { agentKey: configuredRuntime.key, prompt, timeoutMs: 120_000 })).text;
  }
  throw new ApplicationError({ code: 'OPTIMIZATION_MODEL_REQUIRED', category: 'unavailable',
    safeMessage: 'Configure a model before starting Skill optimization.', retryable: false });
}
const workbenchQuality = nativeWorkbench && createNativeWorkbenchQuality({
  records: createWorkbenchQualityRecords(runner), leaseMs,
  getSession: nativeWorkbench.service.getSession, getSkillVersion: nativeWorkbench.service.getSkillVersion,
  edits: skillEdits, bindRepair: bindSkillEdits,
  async staticReviewModel(context, operation = 'skill-static') {
    const configuration = storedModelConfiguration;
    if (!configuration) return;
    const { activeConfigId } = await configuration.readSettings(context);
    if (!activeConfigId) return;
    const binding = await configuration.bindModel(context, activeConfigId);
    return {
      revision: binding.revision,
      complete: (scope, prompt, attempt, timeoutMs) => configuration.completeBoundText(scope, binding, prompt,
        { ...evaluationCompletionOptions, json: true, preferDirectResponse: true, requireActive: true,
          timeoutMs, operation, attempt, taskId: context.requestId }),
    };
  },
  publish: nativeSkillCatalog.publishFilesForExternalVerification,
  reportError: (error, context) => reporter.capture(error, { requestId: context.requestId, module: 'workbench-repair', instanceId }).response,
});
const nativeGrayscale = createGrayscaleTasks({
  records: createGrayscaleTaskRecords(runner), tasks: evaluationTaskRecords, datasets, configs: evaluationConfiguration,
  readTrace: service.getTraceDetail, evaluators, runtimes, reporter,
  async readSkillFiles(context, name, version) {
    return (await nativeSkillCatalog.getVersion(context, name, version, true)).fileContents!;
  },
});
const workbenchNativeService = nativeWorkbench && workbenchQuality && {
  ...nativeWorkbench.service, ...workbenchQuality, ...nativeGrayscale.service,
  generateTriggerDataset: (context: CallContext, name: string, modelId: string | undefined, key: string) =>
    nativeSpecialized.generateWorkbenchTriggerDataset(context, name, modelId, key),
  async listRepairCandidates(context: CallContext, input: { name: string; version: number; sessionId?: string }) {
    const { name, version, sessionId } = input;
    if (sessionId?.startsWith('skill-opt-session-')) return nativeOptimizationCatalog.listCandidates(context, name, version, sessionId);
    const repairs = await workbenchQuality.listRepairCandidates(context, input);
    if (sessionId || version < 1) return repairs;
    return [...repairs, ...await nativeOptimizationCatalog.listCandidates(context, name, version)];
  },
  async getSession(context: CallContext, id: string) {
    const session = await nativeWorkbench.service.getSession(context, id);
    const repair = await workbenchQuality.repairStatus(context, id);
    if (!repair || repair.task.skillName !== session.skillName || repair.task.version !== session.workVersion) return session;
    const active = ['queued', 'running'].includes(repair.task.status);
    const tasks = [...session.tasks.filter(task => task.id !== repair.task.id), repair.task]
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    return { ...session, optSessionId: repair.repairSessionId, stage: active ? 'busy' as const : session.stage, tasks };
  },
  async cancelWorkspaceOptimization(context: CallContext, sessionId: string, taskId: string) {
    const result = await workbenchQuality.cancelRepair(context, sessionId, taskId);
    if (result) return result;
    throw new ApplicationError({ code: 'WORKBENCH_REPAIR_NOT_FOUND', category: 'not-found',
      safeMessage: 'The workbench repair operation was not found.', retryable: false });
  },
};
const workbench = workbenchMockEnabled ? createWorkbenchEvaluationMock({
  readCatalogVersion: skillOptimization?.getVersion,
  publishRepairVersion: skillOptimization?.publishFilesForExternalVerification,
  readTrace: (context, id) => service.getTraceDetail(workspaceContext(context), id),
  readDataset: (context, id, revision) => datasets.get(workspaceContext(context), id, revision),
  readSkillVersion: (context, name, version) => readSkillForWorkflow(context, name, version),
  listTraces: async context => (await service.listTraces(workspaceContext(context), { cursor: '', limit: 100 })).items,
}) : workbenchNativeService;
async function readSkillForWorkflow(context: CallContext, name: string, version?: number): Promise<{ content: string; skill: { digest: string } }> {
  if (workbenchMockEnabled && workbench && name === workbenchMockSkillName) return workbench.getSkillVersion(context, name, version ?? 1, false);
  const selected = version ?? (await skillCatalog.getSkill(context, name)).activeVersion;
  return skillCatalog.getVersion(context, name, selected, false);
}
const nativeSpecialized = createSpecializedEvaluation({
  async readSkill(context, name, version) {
    return nativeSkillCatalog.getVersion(context, name, version ?? (await nativeSkillCatalog.getSkill(context, name)).activeVersion, false);
  },
  qualityRecords: createWorkbenchQualityRecords(runner),
  runStatic: (...args) => {
    if (workbenchQuality) return workbenchQuality.runStaticEvaluation(...args);
    throw new ApplicationError({ code: 'EVALUATION_STATIC_UNAVAILABLE', category: 'unavailable',
      safeMessage: 'The native static evaluator is unavailable.', retryable: false });
  },
  triggerSets: createTriggerSetRecords(runner), taskRecords: evaluationTaskRecords,
  model: completeWorkspaceText, triggerActivity: createSkillTriggerModel(storedModelConfiguration), datasets,
});
const specialized = process.env.EVALUATION_SPECIALIZED_MOCK === '1'
  ? createSpecializedEvaluationMock({ readSkill: readSkillForWorkflow }) : nativeSpecialized.service;
const specializedController = specialized ? createSpecializedEvaluationController(specialized, authorize, maxEvaluationBodyBytes) : undefined;
const modelBenchmarkGenerationController = !benchmarkMockEnabled ? createSkillBenchmarkGenerationController(
  createSkillBenchmarkGenerator(async (context, name, version) => nativeSkillCatalog.getVersion(context, name,
    version ?? (await nativeSkillCatalog.getSkill(context, name)).activeVersion, false), completeWorkspaceText,
  createEvaluationConfigurationPostgresql(runner), builtinSkills.evaluation), authorize, maxEvaluationBodyBytes,
) : undefined;
const recordedBatch = createRecordedBatch({ records: createRecordedBatchPostgresql(runner), readTrace: service.getTraceDetail,
  datasets, runtimes, artifacts, registry: evaluators, reporter, leaseMs, freezeTrace: service.freeze,
  readFrozenSpans: (context, artifact, traceId) => readTraceSnapshotSpans(context, artifacts, artifact, traceId) });
const evaluationBatch = process.env.EVALUATION_BATCH_MOCK === '1'
  ? createEvaluationBatchMock({ datasets, readTrace: service.getTraceDetail, reporter }) : recordedBatch;
const evaluationBatchController = createEvaluationBatchController(evaluationBatch, authorize, maxEvaluationBodyBytes);
const evaluationStopController = createEvaluationStopController(
  [trajectory, trajectoryExperiment, evaluationRequests, specialized, evaluationBatch].filter(item => item !== undefined), authorize,
);
const isWorkbenchExperiment = (id: string) => id.startsWith(workbenchMockEnabled ? workbenchMockIds.experiment : workbenchNativeIds.experiment);
const experimentFeedback = createExperimentFeedback(async (context, id, caseId) => {
  if (!('workspaceId' in context) || typeof context.workspaceId !== 'string') {
    throw new Error('Experiment feedback requires workspace authorization');
  }
  return ordinaryExperimentManagement.readCases({ ...context, workspaceId: context.workspaceId }, id, caseId);
}, createExperimentFeedbackPostgresql(runner));
const fixtureFeedback = process.env.EVALUATION_EXPERIMENT_FEEDBACK_MOCK === '1'
  ? createExperimentFeedbackMock(async (context, id, caseId) => {
      if (workbench && isWorkbenchExperiment(id)) return workbench.experimentCases(context, id, caseId);
      if (trajectoryExperiment && isTrajectoryExperimentMockId(id)) return trajectoryExperiment.readCases(context, id, caseId);
      throw new Error('Invalid experiment feedback service composition');
    }) : undefined;
const experimentFeedbackController = createExperimentFeedbackController(experimentFeedback, authorize, maxEvaluationBodyBytes, isOrdinaryExperimentId);
const harborFeedbackController = nativeBenchmark && createExperimentFeedbackController(nativeBenchmark.feedback, authorize,
  maxEvaluationBodyBytes, id => nativeBenchmark.recognizesExperiment(id));
const fixtureFeedbackController = fixtureFeedback
  ? createExperimentFeedbackController(fixtureFeedback, authorize, maxEvaluationBodyBytes,
      id => (workbench !== undefined && isWorkbenchExperiment(id)) ||
        (trajectoryExperiment !== undefined && isTrajectoryExperimentMockId(id))) : undefined;
const trajectoryExperimentController = createTrajectoryExperimentController(
  trajectoryExperiment, authorize, maxEvaluationBodyBytes, {
    matchesId: mockExperimentTrajectory ? isTrajectoryExperimentMockId : isNativeTrajectoryExperimentId,
    readDataset: trajectoryExperiment.readDataset,
  }, mockExperimentTrajectory ? fixtureFeedback : undefined,
);
const workbenchController = workbench
  ? createWorkbenchEvaluationController(workbench, authorize, maxEvaluationBodyBytes, workbenchMockEnabled ? {
    ids: workbenchMockIds, skillName: workbenchMockSkillName,
    workspace: skillOptimization && skillGenerator ? createWorkbenchWorkspace(workbench, skillOptimization, skillGenerator) : undefined,
  } : {
    ids: workbenchNativeIds, native: true, diagnosisCopilot,
    workspace: skillGenerator ? createWorkbenchWorkspace(workbench, skillOptimization ?? nativeOptimizationCatalog, skillGenerator) : undefined,
    optimization: skillOptimization ?? nativeOptimization,
  }, workbenchMockEnabled ? fixtureFeedback : undefined) : undefined;
const traceDiagnosis = diagnosis ?? {
  ...persistedDiagnosisReports,
  ...createTraceConversation({
    matchesExecutionId: id => Boolean(splitIndexedExecution(id)),
    async readExecution(context, id) {
      const identity = splitIndexedExecution(id);
      if (!identity) return undefined;
      const trace = await service.getTraceDetail(context, identity.traceId);
      return identity.spanId ? indexedExecutionTrace(trace, identity.spanId) : trace;
    },
    journal: (id, sessionId) => createSettingDocument(runner,
      sessionId ? `trace-convo:${createHash('sha256').update(JSON.stringify([id, sessionId])).digest('hex')}` : `trace-conversation:${id}`, 'principal', emptyTraceConversation),
    complete: completeWorkspaceText,
  }),
};
const diagnosisController = createDiagnosisController(traceDiagnosis, authorize, maxEvaluationBodyBytes);
const readBenchmarkDiagnosisCase = benchmark && createBenchmarkCaseDiagnosisReader(benchmark);
const caseDiagnosisController = diagnosis ? createCaseDiagnosisController(createCaseDiagnosisMock({
  diagnosis,
  async readCase(context, id, caseId) {
    if (benchmark?.recognizesExperiment(id) && readBenchmarkDiagnosisCase) return readBenchmarkDiagnosisCase(context, id, caseId);
    const managed = workbench && isWorkbenchExperiment(id) ? await workbench.experimentCases(context, id, caseId) :
      trajectoryExperiment && isTrajectoryExperimentMockId(id) ? await trajectoryExperiment.readCases(context, id, caseId) :
        await ordinaryExperimentManagement.readCases(context, id, caseId);
    const selected = managed.cases.find(item => item.id === caseId);
    if (!selected) throw caseDiagnosisError('CASE_DIAGNOSIS_CASE_NOT_FOUND', 'not-found', 'Experiment case not found.');
    return { input: selected.input, actualOutput: selected.actualOutput ?? '', referenceOutput: 'expectedOutput' in selected && typeof selected.expectedOutput === 'string' ? selected.expectedOutput : null,
      traceId: selected.traceId, interactionCount: 0, results: managed.results
        .filter(item => item.caseId === caseId).map(item => ({
          id: item.id, evaluator: item.evaluator.key, version: item.evaluator.version, score: item.score ?? null,
        })) };
  },
}), authorize, maxEvaluationBodyBytes) : createCaseDiagnosisController(
  createExperimentCaseDiagnosis(ordinaryExperimentManagement, service, diagnosisServices.caseRecords, benchmark && readBenchmarkDiagnosisCase ? {
    matches: id => benchmark.recognizesExperiment(id), read: readBenchmarkDiagnosisCase,
    evidence: createBenchmarkArtifactEvidence(benchmark, createArtifactDiagnosisEvidence(artifacts)),
  } : undefined), authorize, maxEvaluationBodyBytes, id => isOrdinaryExperimentId(id) || !!benchmark?.recognizesExperiment(id),
);
const experimentManagementController = createExperimentManagementController(ordinaryExperimentManagement, authorize, experimentFeedback,
  { rename: experiments.rename, stopWatch: experimentWatch.stop, maxBytes: maxEvaluationBodyBytes });
const experimentCatalog = createExperimentCatalog(experiments, benchmark,
  benchmarkMockEnabled ? undefined : createExperimentListIndex(runner, Boolean(nativeBenchmark)));
const experimentController = createExperimentController(experiments, authorize, experimentCatalog, benchmark);
const evaluationController = createEvaluationController(datasets, {
  drafts: baseDatasets,
  authorize,
  evaluators,
  listCustomEvaluators: context => listPublishedExperimentEvaluators(context, customEvaluator),
  maxDatasetBytes,
  benchmark,
  harborCatalog: harborImports,
});
const findIndexedTrace = traceTagExecutionLookup(service);
const executionAnnotations = createExecutionAnnotationRecords(runner);
const traceTagRecords = createTraceTagRecords(runner, findIndexedTrace, executionAnnotations);
const traceTags = process.env.OBSERVATION_TRACE_TAG_MOCK === '1'
  ? createTraceTagMock({ findExecution: findIndexedTrace }) : traceTagRecords;
const traceTagController = createTraceTagController(traceTags, authorize, maxEvaluationBodyBytes);
const observationRelationshipsMock = process.env.OBSERVATION_RELATIONSHIPS_MOCK === '1'
  ? createObservationRelationshipsMock({ observation: service }) : undefined;
const rasRecords = createRasEventRecords(runner, (context, ids) => indexedBrowser.findByTaskIds(context, ids), traceReadPrincipal);
const traceDeletion = createObservationDeletionRecords(runner, projector, traceSummaries);
const corrections = registerTransactions(runner, 'workspace', 'observation.corrections');
const persistFinalResult = corrections.transaction('save-final-result', async (db, context, executionId: string, output: string,
  admission: EvaluationTaskAdmission) => {
  const job = await evaluationTaskRecords.enqueueIn(db, context, admission);
  return executionAnnotations.patchIn(db, context, executionId, { finalResult: output, rejudgeJobId: job.id });
});
const indexedBrowser = createIndexedObservationBrowser({
  browserIndex: traceBrowserIndex,
  observation: service, traceTags: traceTagRecords, readBindings: traceTagRecords.listIndexedBindings, ras: rasRecords,
  annotations: executionAnnotations,
  readCorrections: evaluationJobs.readCorrectionOutcomes,
  saveFinalResult: createExecutionResultUpdater(evaluationJobs.prepareEditedOutput, persistFinalResult),
  removeExecutions: createTraceDeletion(service, traceDeletion.remove),
});
const goalPlusCollaborations = createGoalPlusCollaborationProjection(runner, service);
const reportedCollaborations = observationRelationshipsMock ??
  createReportedCollaborationRecords(runner, service, indexedBrowser.findUniqueByTaskIds, Date.now, goalPlusCollaborations);
const observationRelationshipsController = createObservationRelationshipsController(
  reportedCollaborations, authorize, maxEvaluationBodyBytes, authorizeCapture,
);
const observationBrowser = process.env.OBSERVATION_BROWSER_MOCK === '1'
  ? createObservationBrowserMock({ observation: service, traceTags }) : indexedBrowser;
const observationBrowserController = createObservationBrowserController(observationBrowser, authorize, maxEvaluationBodyBytes, projectAdmin);
const diagnosisExecutionController = createDiagnosisExecutionController(diagnosisServices.executionQueries(observationBrowser), authorize);
const indexedArchive = createIndexedExecutionArchive(service, indexedBrowser, rasRecords);
const executionArchiveController = process.env.OBSERVATION_EXECUTION_ARCHIVE_MOCK === '1'
  ? createExecutionArchiveController(createExecutionArchiveMock(mockTraceDiagnosisRoutes.demoExecution), authorize,
      mockTraceDiagnosisRoutes.demoExecution) : createExecutionArchiveController(indexedArchive, authorize);
const debugReportError = (error: unknown, context: WorkspaceContext) =>
  reporter.capture(error, { requestId: context.requestId, module: 'trace-diagnosis', instanceId }).response;
const nativeTraceDiagnosis = process.env.DIAGNOSIS_MOCK === '1' ? undefined : createNativeTraceDiagnosis({
  executionProjection,
  records: debugRecords, observation: service, archive: indexedArchive, artifacts, readSkill: readSkillForWorkflow,
  readSkillDigest: readDiagnosisSkillDigest, complete: completeWorkspaceText,
  instructions: builtinSkills.diagnosis.diagnosis.instructions,
  alignmentModel: resolveWorkspaceCompletion, extractWorkflow: analyzeModelSkillFlow, reportError: debugReportError,
});
const demoCommands = createDeviceCommands(registeredCommandRecords, async (context, target, operation) => {
  const forbidden = (): never => {
    throw commandError('DEVICE_COMMAND_FORBIDDEN', 'forbidden', 'Coding Demo command access denied.');
  };
  if (context.projectId !== projectId) forbidden();
  const device = context.principalId === 'device:' + target;
  if (operation === 'deliver') {
    if (!device) forbidden();
    return;
  }
  if (device) return;
  // Workspace callers may enqueue/read only for devices registered to their own owner.
  if (!(await deviceLifecycle.listRegistered(context)).some(client => client.id === target)) forbidden();
}, 30_000);
const codingDemoDevice = createCodingDemoDeviceRuns(demoCommands, artifacts, service);
const codingDemoAssets = readCodingDemoAssets('example/coding-demo');
const codingDemo = createCodingDemoController(createCodingDemoService({
  ...codingDemoAssets,
  records: createCodingDemoRecords(runner), devices: deviceLifecycle, runs: codingDemoDevice,
  browser: indexedBrowser, tags: traceTags, diagnosis: nativeTraceDiagnosis ?? createTraceDiagnosisMock(),
  skills: skillCatalog, modelReady: async context => Boolean((await modelConfiguration.readSettings(context)).activeConfigId),
}), authorize, projectId, codingDemoAssets.downloads);
const traceDiagnosisController = nativeTraceDiagnosis
  ? createTraceDiagnosisController(nativeTraceDiagnosis, authorize, maxEvaluationBodyBytes, { acceptsDiagnosisId: nativeTraceDiagnosis.acceptsDiagnosisId })
  : createTraceDiagnosisController(createTraceDiagnosisMock(), authorize, maxEvaluationBodyBytes, mockTraceDiagnosisRoutes);
const nativeDebugWorkbench = process.env.DIAGNOSIS_DEBUG_WORKBENCH_MOCK === '1' ? undefined : createNativeDebugWorkbench({
  records: debugRecords, readSkill: readSkillForWorkflow, complete: completeWorkspaceText, reportError: debugReportError,
  run: runtime && ((context, prompt) => runtime.run(context, { agentKey: runtime.key, prompt, timeoutMs: 120_000 })),
});
const debugWorkbenchController = createDebugWorkbenchController(
  nativeDebugWorkbench ?? createDebugWorkbenchMock({ readSkill: readSkillForWorkflow }), authorize, maxEvaluationBodyBytes,
);
const observationIngestMock = process.env.OBSERVATION_INGEST_MOCK === '1';
const observationCorsOrigins = (process.env.OBSERVATION_INGEST_CORS_ORIGINS ?? '').split(',').map(value => value.trim()).filter(Boolean);
const maxObservationBodyBytes = positiveInt('OBSERVATION_MAX_BODY_BYTES', 32 * 1024 ** 2, 1024, 128 * 1024 ** 2);
const frameworkObservations = observationIngestMock ? createObservationFrameworkMock({ observation: service })
  : createStoredObservationFramework(createFrameworkIntakeRecords(runner), service, undefined, externalScores.readScore);
const telemetryIngestion = createTelemetryIngestion(service,
  observationIngestMock ? createObservationTelemetryMock() : createObservationTelemetryArchive(runner, artifacts),
  observationIngestMock ? undefined : service, { framework: frameworkObservations, collaborations: reportedCollaborations });
const observedIp = createObservedIpResolver();
const observationOtlpController = createObservationOtlpController({
  authorize: authorizeCapture, telemetry: telemetryIngestion, reporter, instanceId, maxBodyBytes: maxObservationBodyBytes, corsOrigins: observationCorsOrigins, observedIp,
});
const observationIngestController = createObservationIngestController(observationIngestMock ? createObservationRasMock() : rasRecords, authorize, {
  maxBodyBytes: maxEvaluationBodyBytes,
  authorizeCapture,
  telemetry: telemetryIngestion,
  framework: frameworkObservations,
  corsOrigins: observationCorsOrigins,
});
const langfuseMockCredentials = process.env.OBSERVATION_LANGFUSE_MOCK === '1';
const langfusePublicKey = langfuseMockCredentials ? required('OBSERVATION_LANGFUSE_MOCK_PUBLIC_KEY') : process.env.OBSERVATION_LANGFUSE_PUBLIC_KEY;
const langfuseSecretKey = langfuseMockCredentials ? required('OBSERVATION_LANGFUSE_MOCK_SECRET_KEY') : process.env.OBSERVATION_LANGFUSE_SECRET_KEY;
if (Boolean(langfuseSecretKey) !== Boolean(langfusePublicKey) || (langfusePublicKey && langfusePublicKey.length > 119) || (langfuseSecretKey &&
    (langfuseSecretKey.length < 24 || langfuseSecretKey === langfusePublicKey || langfuseSecretKey === token))) {
  throw new Error('Use dedicated Langfuse credentials.');
}
const collectorIntegrationController = createCollectorIntegrationController({
  authorize, maxBytes: maxEvaluationBodyBytes,
  langfuse: captureKeys || langfusePublicKey && langfuseSecretKey
    ? createLangfuseTraceIntake({ projectId, publicKey: langfusePublicKey, secretKey: langfuseSecretKey, personal: captureKeys?.verify }, service)
    : undefined,
  skills: process.env.OBSERVATION_SKILL_SYNC_MOCK === '1' ? createOpenCodeSkillSync(skillCatalog) : {
    ...createSkillSyncManifest(skillCatalog),
    syncVersion: createManagedOpenCodeSkillSync(process.env.OBSERVATION_OPENCODE_SKILL_DIRECTORY, skillCatalog),
  },
});
const observationController = createObservationController(service, {
  teamEvidence: service.teamEvidence(indexedBrowser),
  authorize,
  maxBodyBytes: maxObservationBodyBytes,
  observedIp,
});
const readinessController = createReadinessController({
  instanceId, reporter,
  transactional: storage.transactional.check,
  analytical: storage.analytical.check,
  cache: { store: storage.cache, context: { projectId, workspaceId: projectId, principalId: 'readiness', requestId: instanceId } },
});
const server = createServer((req, res) => {
  const requestId = randomUUID();
  let module = 'observation';
  res.setHeader('X-Request-Id', requestId);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  void (async () => {
    const url = new URL(req.url ?? '/', 'http://platform');
    if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { status: 'ok', instanceId });
    if (url.pathname === '/ready' && await readinessController(req, res, url.pathname, requestId)) return;
    const namespace = /^\/v1\/(?:projects\/[^/]+\/)?([^/]+)/.exec(url.pathname)?.[1];
    switch (namespace) {
      case 'access':
      case 'auth': module = 'project-auth'; break;
      case 'clients': module = 'device-commands'; break;
      case 'artifacts': module = 'artifact-upload'; break;
      case 'evaluation':
      case 'optimization':
      case 'diagnosis':
      case 'observation':
      case 'platform': module = namespace; break;
      default: module = 'http';
    }
    if (namespace === 'observation' && await observationOtlpController(req, res, url, requestId)) return;
    const requestedProject = /^\/v1\/projects\/([^/]+)/.exec(url.pathname)?.[1];
    if (requestedProject && requestedProject !== projectId) {
      throw new ApplicationError({ code: 'PROJECT_FORBIDDEN', category: 'forbidden', safeMessage: '无权访问该地址。', retryable: false });
    }
    if (namespace === 'artifacts' && await artifactUploadController(req, res, url, requestId)) return;
    if (await accountsController(req, res, url, requestId)) return;
    if (installDownloadController && await installDownloadController(req, res, url, requestId)) return;
    if (await documentParsingController(req, res, url, requestId)) return;
    if (usageController && await usageController(req, res, url, requestId)) return;
    if (await platformOperationsController(req, res, url, requestId)) return;
    if (deviceLifecycleController && await deviceLifecycleController(req, res, url, requestId)) return;
    if (rasCapabilityController && await rasCapabilityController(req, res, url, requestId)) return;
    if (faultInjectionController && await faultInjectionController(req, res, url, requestId)) return;
    if (deviceManagementController && await deviceManagementController(req, res, url, requestId)) return;
    if (modelConfigurationController && await modelConfigurationController(req, res, url, requestId)) return;
    if (await codingDemo(req, res, url, requestId)) return;
    if (quickstartGuideController && await quickstartGuideController(req, res, url, requestId)) return;
    if (modelBenchmarkGenerationController && await modelBenchmarkGenerationController(req, res, url, requestId)) return;
    if (benchmarkController && await benchmarkController(req, res, url, requestId)) return;
    if (await faultModeController(req, res, url, requestId)) return;
    if (await experimentFeedbackController(req, res, url, requestId)) return;
    if (harborFeedbackController && await harborFeedbackController(req, res, url, requestId)) return;
    if (fixtureFeedbackController && await fixtureFeedbackController(req, res, url, requestId)) return;
    if (await managedExperimentMutationController(req, res, url, requestId)) return;
    if (workbenchController && await workbenchController(req, res, url, requestId)) return;
    if (skillOptimizationController && await skillOptimizationController(req, res, url, requestId)) return;
    if (observationIngestController && await observationIngestController(req, res, url, requestId)) return;
    if (await collectorIntegrationController(req, res, url, requestId)) return;
    if (traceTagController && await traceTagController(req, res, url, requestId)) return;
    if (observationRelationshipsController && await observationRelationshipsController(req, res, url, requestId)) return;
    if (await diagnosisExecutionController(req, res, url, requestId)) return;
    if (observationBrowserController && await observationBrowserController(req, res, url, requestId)) return;
    if (executionArchiveController && await executionArchiveController(req, res, url, requestId)) return;
    if (debugWorkbenchController && await debugWorkbenchController(req, res, url, requestId)) return;
    if (caseDiagnosisController && await caseDiagnosisController(req, res, url, requestId)) return;
    if (evaluationBatchController && await evaluationBatchController(req, res, url, requestId)) return;
    if (specializedController && await specializedController(req, res, url, requestId)) return;
    if (await diagnosisRunController(req, res, url, requestId)) return;
    if (diagnosisController && await diagnosisController(req, res, url, requestId)) return;
    if (traceDiagnosisController && await traceDiagnosisController(req, res, url, requestId)) return;
    if (deviceCommandController && /^\/v1\/projects\/[^/]+\/clients\//.test(url.pathname)) {
      module = 'device-commands';
      if (await deviceCommandController(req, res, url, requestId)) return;
    }
    if (/^\/v1\/projects\/[^/]+\/access\//.test(url.pathname)) {
      module = 'project-auth';
      if (await accessController(req, res, url, requestId)) return;
    }
    if (/^\/v1\/projects\/[^/]+\/evaluation\//.test(url.pathname)) {
      module = 'evaluation';
      if (await agentEvaluationVersionsController(req, res, url, requestId)) return;
      if (await customEvaluatorController(req, res, url, requestId)) return;
      if (await qualityInsightController(req, res, url, requestId)) return;
      if (datasetGenerationController && await datasetGenerationController(req, res, url, requestId)) return;
      if (await evaluationConfigurationController(req, res, url, requestId)) return;
      if (await traceBackflowController(req, res, url, requestId)) return;
      if (await externalScoreImportsController(req, res, url, requestId)) return;
      if (evaluationRequestsController && await evaluationRequestsController(req, res, url, requestId)) return;
      if (await evaluationRecordController(req, res, url, requestId)) return;
      if (await evaluationStopController(req, res, url, requestId)) return;
      if (trajectoryController && await trajectoryController(req, res, url, requestId)) return;
      if (trajectoryExperimentController && await trajectoryExperimentController(req, res, url, requestId)) return;
      if (await experimentRetryController(req, res, url, requestId)) return;
      if (await experimentManagementController(req, res, url, requestId)) return;
      if (await experimentController(req, res, url, requestId)) return;
      return evaluationController(req, res, url, requestId);
    }
    await observationController(req, res, url, requestId);
  })().catch(error => {
    const { category, response } = reporter.capture(error, { requestId, module, instanceId });
    if (!res.headersSent && !res.destroyed) json(res, httpStatusForError(category), response);
    else res.destroy();
  });
});
const workFallbackMs = positiveInt('WORKER_FALLBACK_MS', 10_000, 100, 60_000);
const deviceHandlers: DeviceSocketHandler[] = [harborDeviceEvaluationVersion, teamDeviceEvaluationVersion].map(version => ({
  type: deviceEvaluationKind, version,
  ...(version === harborDeviceEvaluationVersion && { publicInventory: evaluationCapabilities }),
  readyClients: (context, candidates) => registeredCommandRecords.readyClients(
    context, candidates.map(({ clientId }) => clientId), { type: deviceEvaluationKind, version }),
  claim: (context, clientId) => registeredDevice.gateway.claim(context, clientId, version),
  stops: registeredDevice.gateway.stops,
  independentResults: true,
  async progress(context, clientId, { messageId, attempt, progress }) {
    const receipt = await registeredDevice.gateway.answerSaved(context, clientId, messageId, attempt, progress);
    return { state: receipt.state === 'processed' || receipt.state === 'failed' ? receipt.state : 'received' };
  },
  async acknowledge(context, clientId, { messageId, attempt, receivedDigest }) {
    const receipt = await registeredDevice.gateway.acknowledge(context, clientId, messageId, { messageId, attempt, receivedDigest });
    return receipt.state === 'processed' || receipt.state === 'failed' ? receipt.state : 'received';
  },
  async complete(context, clientId, frame) {
    const result = parseDeviceEvaluationResult(frame.result);
    if (result.messageId !== frame.messageId || result.attempt !== frame.attempt) {
      throw commandError('INVALID_DEVICE_MESSAGE', 'invalid-input', '设备回执与命令编号或投递次数不一致。');
    }
    const receipt = await registeredDevice.gateway.complete(context, clientId, result);
    return receipt.state === 'failed' ? 'failed' : 'processed';
  },
}));
function requireRegisteredDevice(context: WorkspaceContext & { ownerId?: string }): void {
  if (!context.ownerId) throw commandError('DEVICE_SCOPE_FORBIDDEN', 'forbidden', '此命令需要已注册设备。');
}
function registeredDeviceOwner(context: WorkspaceContext & { ownerId?: string }): WorkspaceContext {
  requireRegisteredDevice(context);
  return { ...context, principalId: context.ownerId! };
}

deviceHandlers.push({
  ...codingDemoCapability,
  claim: (context, clientId) => codingDemoDevice.claim(context, registeredDeviceOwner(context), clientId),
  acknowledge: (context, clientId, frame) => {
    // Delivery authorization still uses the device principal, but reject unregistered devices first.
    requireRegisteredDevice(context);
    return codingDemoDevice.acknowledge(context, clientId, frame);
  },
  complete: (context, clientId, frame) => codingDemoDevice.complete(context, registeredDeviceOwner(context), clientId, frame),
});

const faultDevice = faultLifecycle.device;
if (faultDevice) {
  deviceHandlers.push({
    type: 'fault.execute', version: '1',
    async register(context, clientId, value) {
      await faultDevice.register(registeredDeviceOwner(context), clientId, { inventory: parseFaultInventory(value),
        catalogScenarios: typeof value === 'object' && value !== null && 'catalogScenarios' in value && value.catalogScenarios === true });
    },
    refresh: (context, candidates) => faultDevice.refresh(context, candidates.flatMap(({ clientId, context }) =>
      context.ownerId ? [{ clientId, ownerId: context.ownerId }] : [])),
    readyClients: (context, candidates) => faultDevice.readyClients(context, candidates.flatMap(({ clientId, context }) =>
      context.ownerId ? [{ clientId, ownerId: context.ownerId }] : [])),
    claim: (context, clientId) => faultDevice.claim(registeredDeviceOwner(context), clientId),
    async acknowledge(context, clientId, { messageId, attempt, receivedDigest }) {
      return (await faultDevice.acknowledge(registeredDeviceOwner(context), clientId, messageId, { attempt, receivedDigest })).state;
    },
    async complete(context, clientId, { messageId, attempt, result }) {
      const saved = await faultDevice.complete(registeredDeviceOwner(context), clientId, messageId,
        { attempt, result: parseFaultDeviceResult(result) });
      return saved.status === 'completed' ? 'processed' : 'failed';
    },
    stops: (context, clientId) => faultDevice.stops(registeredDeviceOwner(context), clientId),
  });
}
if (nativeBenchmark) deviceHandlers.push(createBenchmarkDeviceHandler(nativeBenchmark, registeredDeviceOwner));
const deviceControl = createDeviceControl({ lifecycle: deviceLifecycle, config: deviceManagement, recordEvents: rasRecords.recordEvents });
const deviceSocket = createDeviceExecutionSocket(server, {
  scanIntervalMs: workFallbackMs,
  projectId, authorize: authorizeDeviceExecution, handlers: deviceHandlers,
  ...deviceControl,
  // Fixed credentials are only for ordinary evaluation, even if the client also discovers Docker.
  acceptsCapability: (context, capability) => !!context.ownerId || capability.type === deviceEvaluationKind,
  onCapabilities: (context, clientId, capabilities) =>
    deviceLifecycle.reportCommandCapabilities(context, clientId, capabilities),
  onError: (error, requestId) => { reporter.capture(error, { requestId, module: 'device-commands', instanceId }); },
});
const port = positiveInt('API_PORT', 4310, 1, 65535);
server.listen(port, listenHost);
if (process.env.EVALUATION_HARBOR_VERIFIER_PULL_POLICY !== 'never') {
  void gradingSandbox.warmup().catch(error => reporter.capture(error, {
    requestId: randomUUID(), module: 'verifier-warmup', instanceId,
  }));
}

let running = true;
const shutdownSignal = new AbortController();
function wakeableWorker(name: string, workOnce: (context: WorkspaceContext) => Promise<boolean>) {
  return createWorkTrigger(async () => {
    while (running) {
      const worked = await workOnce({
        projectId, workspaceId: projectId, principalId: name, requestId: randomUUID(), signal: shutdownSignal.signal,
      });
      if (!worked) break;
    }
  }, error => reporter.capture(error, { requestId: randomUUID(), module: name, instanceId }));
}

const eventWorkers = new Map<WorkQueue, ReturnType<typeof wakeableWorker>>();
const scheduledWorkers = [
  wakeableWorker('evaluation-experiment-watch-worker', experimentWatch.workOnce),
  wakeableWorker('evaluation-experiment-trace-worker', createExperimentTraceLinkWorker(
    createExperimentTraceLinkRecords(runner), registeredDevice.resolveSourceTrace,
    (error, context) => reporter.capture(error, { requestId: context.requestId, module: 'evaluation', instanceId }))),
];
function scheduleWorker(queue: WorkQueue, name: string, workOnce: (context: WorkspaceContext) => Promise<boolean>, scheduled = false) {
  const worker = wakeableWorker(name, workOnce);
  eventWorkers.set(queue, worker);
  if (scheduled) scheduledWorkers.push(worker);
}
scheduleWorker('trace-index', 'observation-worker', service.workOnce);
scheduleWorker('trace-visibility', 'trace-visibility-worker', traceVisibility.workOnce);
eventWorkers.set('ordinary-experiment', createConcurrentWorkTrigger(
  positiveInt('EVALUATION_EXPERIMENT_CONCURRENCY', 4, 1, 32),
  onClaimed => experiments.workOnce({
    projectId, workspaceId: projectId, principalId: 'evaluation-worker', requestId: randomUUID(), signal: shutdownSignal.signal,
  }, onClaimed),
  error => reporter.capture(error, { requestId: randomUUID(), module: 'evaluation-worker', instanceId }),
));
scheduleWorker('skill-optimization', 'skill-optimization-worker',
  createEvaluationTaskWorker(diagnosisCopilot.workerRecords, reporter, leaseMs, diagnosisCopilot.handlers));
scheduleWorker('evaluation-task', 'evaluation-worker', createEvaluationTaskWorker(evaluationTaskRecords, reporter, leaseMs, {
  ...(!evaluationRequestsMockEnabled && evaluationJobs.handlers), ...(specialized === nativeSpecialized.service && nativeSpecialized.handlers),
  ...(!workbenchMockEnabled && nativeGrayscale.handlers), ...(!skillOptimization && candidateComposition.handlers),
}));
scheduleWorker('trace-deletion', 'observation-deletion-worker', traceDeletion.workOnce);
scheduleWorker('experiment-retry', 'evaluation-worker', experimentRetries.workOnce);
for (const worker of diagnosisServices.workers) scheduleWorker('diagnosis', worker.name, worker.run);
if (datasetGeneration === nativeDatasetGeneration) scheduleWorker('dataset-generation', 'dataset-generation-worker', nativeDatasetGeneration.workOnce);
if (evaluationConfiguration === nativeEvaluationConfiguration) scheduleWorker('configuration-parse', 'evaluation-config-worker', nativeEvaluationConfiguration.workOnce);
if (evaluationBatch === recordedBatch) scheduleWorker('recorded-batch', 'evaluation-worker', recordedBatch.workOnce);
const harborAdditionalWorker = nativeBenchmark && wakeableWorker('benchmark-additional-evaluation-worker', nativeBenchmark.workAdditional);
if (nativeBenchmark && harborAdditionalWorker) {
  scheduleWorker('benchmark', 'benchmark-worker', context => nativeBenchmark.work(context.projectId, context.signal), true);
  scheduledWorkers.push(wakeableWorker('harbor-job-recovery-worker', nativeBenchmark.workHarbor), harborAdditionalWorker);
}
if (harborImports) scheduledWorkers.push(wakeableWorker('harbor-hub-import-worker', harborImports.work));
if (!mockStandaloneTrajectory || !mockExperimentTrajectory) scheduleWorker('trajectory', 'trajectory-worker', nativeTrajectory.workOnce, true);
if (nativeWorkbench) scheduleWorker('workbench', 'workbench-worker', nativeWorkbench.workOnce, true);
if (workbenchQuality) scheduleWorker('workbench-repair', 'workbench-repair-worker', workbenchQuality.workOnce);
if (nativeTraceDiagnosis) scheduleWorker('trace-diagnosis', 'trace-diagnosis-worker', nativeTraceDiagnosis.workOnce);
if (nativeDebugWorkbench) scheduleWorker('debug-workbench', 'debug-workbench-worker', nativeDebugWorkbench.workOnce);

const periodicWorkers = new Set(scheduledWorkers);
const fallbackWorkers = [...eventWorkers.values()].filter(worker => !periodicWorkers.has(worker));
const wakeAllWorkers = () => {
  for (const worker of fallbackWorkers) worker.wake();
  for (const worker of periodicWorkers) worker.wake();
};
const workFallback = setInterval(() => {
  for (const worker of fallbackWorkers) worker.wake();
}, workFallbackMs).unref();
const scheduledScan = setInterval(() => {
  for (const worker of periodicWorkers) worker.wake();
}, Math.min(1000, workFallbackMs)).unref();
const workListener = storage.transactional.listenForWork({
  wake(queue) {
    if (queue === 'device-execution') deviceSocket.wake();
    else eventWorkers.get(queue)?.wake();
    if (queue === 'benchmark') harborAdditionalWorker?.wake();
  },
  subscribed() { wakeAllWorkers(); deviceSocket.wake(); },
  onError(error) { reporter.capture(error, { requestId: randomUUID(), module: 'work-notifications', instanceId }); },
});
wakeAllWorkers();

function shutdown() {
  if (!running) return;
  running = false;
  shutdownSignal.abort();
  clearInterval(workFallback);
  clearInterval(scheduledScan);
  const finishing = [...fallbackWorkers, ...periodicWorkers].map(worker => worker.close());
  const stopping = Promise.all([deviceSocket.close(), workListener.close(), ...finishing]);
  server.close(() => { void stopping.finally(() => storage.close()); });
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
