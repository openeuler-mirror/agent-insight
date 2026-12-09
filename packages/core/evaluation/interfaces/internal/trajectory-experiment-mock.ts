import type { CallContext } from '../../../foundation/common/context/call-context';
import type { DatasetVersion } from '../dataset-service';
import type { TrajectoryExperimentService } from '../trajectory-experiment-service';

export interface TrajectoryExperimentMock extends TrajectoryExperimentService {
  readDataset(context: CallContext, id: string, revision?: string): Promise<DatasetVersion>;
}
