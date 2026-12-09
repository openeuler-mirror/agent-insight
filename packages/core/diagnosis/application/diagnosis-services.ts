import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import type { ArtifactStore } from '../../foundation/storage';
import type { Logger } from '../../foundation/common/logging/logger';
import type { ObservationService } from '../../observation/interfaces/trace-service';
import type { ObservationExecutionProjection } from '../../observation/interfaces/observation-browser-service';
import type { TraceDiagnosisRecords } from '../adapters/trace-diagnosis-run-records';
import type { DiagnosisAnalyzerRef, DiagnosisRun } from '../interfaces/diagnosis-service';
import type { DiagnosisEvidenceReader } from '../interfaces/diagnosis-evidence-service';
import type { DiagnosisPluginRegistry } from '../interfaces/diagnosis-plugin-service';
import { type ReadDiagnosisSkillDigest } from './analyze-trace';
import { createCaseDiagnosisTasks } from './experiment-case-diagnosis';
import { createDiagnosisEvidenceAccess } from './diagnosis-evidence';
import { createDiagnosisPluginRuns } from './diagnosis-plugin-runs';
import { createDiagnosisRuns } from './diagnosis-runs';
import { diagnosisOptimizationEvidence } from './diagnosis-optimization-evidence';
import type { NativeDebugReporter } from './native-debug-worker';

/** E2 owns one task lifecycle for all diagnosis sources. */
export function createDiagnosisServices(options: {
  runner: TransactionRunner<WorkspaceContext>;
  records: TraceDiagnosisRecords;
  projectId: string;
  observation: ObservationService;
  projection: ObservationExecutionProjection;
  artifacts: ArtifactStore;
  plugins: DiagnosisPluginRegistry;
  defaultAnalyzer: DiagnosisAnalyzerRef;
  model: { select(context: WorkspaceContext): Promise<string> };
  readSkillDigest: ReadDiagnosisSkillDigest;
  logger: Logger;
  instanceId: string;
  reportError: NativeDebugReporter;
  evidenceReaders?: readonly DiagnosisEvidenceReader[];
}) {
  const { records, logger, instanceId, model } = options;
  const current = createDiagnosisPluginRuns({
    records, registry: options.plugins, defaultAnalyzer: options.defaultAnalyzer, artifacts: options.artifacts,
    evidence: createDiagnosisEvidenceAccess(options.observation, options.projection, options.artifacts, options.evidenceReaders),
    selectModel: model.select, logger, instanceId, reportError: options.reportError,
  });
  const caseRecords = createCaseDiagnosisTasks(current);
  const runs = createDiagnosisRuns({ records, current, logger, instanceId });
  return {
    runs, caseRecords,
    workers: [{ name: 'diagnosis-worker', run: current.workOnce }],
    async readOptimizationSource(context: WorkspaceContext, id: string) {
      return diagnosisOptimizationEvidence(await runs.getRun(context, id));
    },
  };
}
