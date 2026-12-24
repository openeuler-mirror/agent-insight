import type { DeviceSkillExecution } from '../../../foundation/device-protocol/evaluation-execution';
import type { ExperimentDeviceSelection, ExperimentExecutor } from '../experiment-service';
import type { ResolveSourceTrace } from './experiment-trace-links';
import type { WorkbenchExperimentCatalog } from '../workbench-evaluation-service';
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
