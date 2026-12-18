import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ObservedExecution } from '../observation-browser-service';
import type { ObservationRasService } from '../observation-ras-service';
import type { ObservationService } from '../trace-service';

export interface FaultObservedEvidenceDependencies {
  resolveExecution(context: WorkspaceContext, taskId: string): Promise<ObservedExecution | undefined>;
  readTrace: ObservationService['getTraceDetail'];
  listRasEvents: ObservationRasService['listEvents'];
}
