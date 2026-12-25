import type { DeviceSkillExecution } from '../../../foundation/device-protocol/evaluation-execution';
import type { DatasetService } from '../dataset-service';
import type { NativeWorkbenchCase } from './workbench-native-records';
import type { ExperimentDeviceSelection, ExperimentExecutor, FrozenExperimentPlan } from '../experiment-service';
import type { ResolveSourceTrace } from './experiment-trace-links';
import type { WorkbenchAsset, WorkbenchExperimentCatalog } from '../workbench-evaluation-service';
import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ObservationService, ObservationTraceDetail } from '../../../observation/interfaces/trace-service';

export interface ObservationReader extends Pick<ObservationService, 'getTraceDetail'> {
  listIndexedTraceDetails(context: WorkspaceContext, page: { cursor: string; limit: number; ownReceiptsOnly: true }):
    Promise<{ items: readonly ObservationTraceDetail[]; nextCursor?: string }>;
}

export type WorkbenchDeviceTarget = WorkbenchExperimentCatalog['executionTargets'][number] & {
  readonly selection: ExperimentDeviceSelection;
};

export interface WorkbenchDeviceExecution {
  resolveSourceTrace?: ResolveSourceTrace;
  targets(context: WorkspaceContext): Promise<readonly WorkbenchDeviceTarget[]>;
  execute(context: WorkspaceContext, input: Parameters<ExperimentExecutor['executeCase']>[1] & {
    readonly deviceSelection: ExperimentDeviceSelection;
    readonly skillExecution: DeviceSkillExecution;
  }): ReturnType<ExperimentExecutor['executeCase']>;
}

export type ReplaySource = Pick<FrozenExperimentPlan, 'evaluators' | 'customEvaluatorSnapshots' | 'evaluatorSettings' | 'evaluatorDefaults'> &
  { name: string; cases: NativeWorkbenchCase[] };

export interface TraceReplayOptions {
  datasets: Pick<DatasetService, 'create'>;
  targets: WorkbenchDeviceExecution['targets'];
  readOrdinary(context: WorkspaceContext, id: string, asset: WorkbenchAsset, digest: string): Promise<ReplaySource>;
}
