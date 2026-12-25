import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../../foundation/common/shared-interfaces/artifact-ref';
import type { DeviceLifecycleService } from '../../../foundation/device-management/device-lifecycle-service';
import type { ArtifactStore } from '../../../foundation/storage';
import type { BenchmarkEvaluationDispatch, BenchmarkManifest, BenchmarkService } from '../benchmark-service';
import type { HarborBenchmark } from '../harbor-benchmark';
import type { EvaluationValue, EvaluatorRegistry } from '../evaluation-service';
import type { ExperimentTrajectoryReader } from './experiments';
import type { CustomExperimentEvaluators } from './trajectory-custom-evaluators';
import type { NativeBenchmarkCase, NativeBenchmarkRecords } from './benchmark-native-records';

export interface NativeBenchmarkConfig {
  records: NativeBenchmarkRecords;
  artifacts: ArtifactStore;
  readAgentSkill?(context: WorkspaceContext, name: string, version: number): Promise<Readonly<Record<string, string>> | undefined>;
  manifest?: BenchmarkManifest;
  importedManifests?: (context: WorkspaceContext, datasetId?: string) => Promise<readonly BenchmarkManifest[]>;
  importedDatasetDescription?: (datasetId: string) => string | undefined;
  signingKey: string;
  devices: Pick<DeviceLifecycleService, 'listRegistered'>;
  dispatchEvaluation?: (task: BenchmarkEvaluationDispatch, signal?: AbortSignal) => Promise<void>;
  reporter?: (error: unknown) => void;
  faultModes?: BenchmarkService['faultModes'];
  deviceLeaseMs?: number;
  harborExecutionLeaseMs?: number;
  harborWorkerLeaseMs?: number;
  harbor?: HarborBenchmark;
  harborPreflight?: boolean;
  reliabilityMaxSlots?: number;
  additionalEvaluation?: HarborAdditionalEvaluation;
  now?: () => number;
}

export interface HarborAdditionalEvaluation {
  evaluators: EvaluatorRegistry;
  resolveEnterpriseTrace?(context: WorkspaceContext, reference: NonNullable<NativeBenchmarkCase['enterpriseTrace']>): Promise<string | undefined>;
  freezeTrace(context: WorkspaceContext, traceId: string, key: string):
    Promise<{ artifact: ArtifactRef; output?: EvaluationValue } | undefined>;
  readTrajectory?: ExperimentTrajectoryReader;
  custom?: CustomExperimentEvaluators;
}
