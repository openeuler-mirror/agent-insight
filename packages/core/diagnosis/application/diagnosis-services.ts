import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import type { ArtifactStore } from '../../foundation/storage';
import type { Logger } from '../../foundation/common/logging/logger';
import type { ObservationService } from '../../observation/interfaces/trace-service';
import type { ObservationExecutionProjection } from '../../observation/interfaces/observation-browser-service';
import type { TraceDiagnosisRecords } from '../interfaces/internal/trace-diagnosis-records';
import type { DiagnosisAnalyzerRef, DiagnosisRun } from '../interfaces/diagnosis-service';
import type { DiagnosisEvidenceReader } from '../interfaces/diagnosis-evidence-service';
import type { DiagnosisPluginRegistry } from '../interfaces/diagnosis-plugin-service';
import type { ReadDiagnosisSkillDigest } from '../interfaces/internal/trace-diagnostics';
import { createDiagnosisExecutionQueries } from './diagnosis-execution-queries';
import { createCaseDiagnosisTasks } from './experiment-case-diagnosis';
import { createDiagnosisEvidenceAccess } from './diagnosis-evidence';
import { createDiagnosisPluginRuns } from './diagnosis-plugin-runs';
import { createDiagnosisRuns } from './diagnosis-runs';
import { createArtifactDiagnosisEvidence } from '../adapters/artifact-diagnosis-evidence';
import { diagnosisOptimizationEvidence } from './diagnosis-optimization-evidence';
import type { NativeDebugReporter } from '../interfaces/internal/native-debug';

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
    evidence: createDiagnosisEvidenceAccess(options.observation, options.projection, options.artifacts, [createArtifactDiagnosisEvidence(options.artifacts).reader, ...(options.evidenceReaders ?? [])]),
    selectModel: model.select, logger, instanceId, reportError: options.reportError,
  });
  const teamFallback = options.defaultAnalyzer.key === 'diagnosis'
    ? options.plugins.get({ key: 'team-evidence', version: '1' })?.descriptor.ref : undefined;
  const caseRecords = createCaseDiagnosisTasks(current, teamFallback);
  const runs = createDiagnosisRuns({ records, current, logger, instanceId });
  return {
    runs, caseRecords,
    executionQueries(browser: Parameters<typeof createDiagnosisExecutionQueries>[0]['browser']) {
      return createDiagnosisExecutionQueries({ browser, records, async analyzerKeys(context) {
        return (await current.listAnalyzers(context)).analyzers.map(item => item.ref.key);
      } });
    },
    workers: [{ name: 'diagnosis-worker', run: current.workOnce }],
    async readOptimizationSource(context: WorkspaceContext, id: string) {
      return diagnosisOptimizationEvidence(await runs.getRun(context, id));
    },
  };
}
