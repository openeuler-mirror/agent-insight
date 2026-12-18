import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ObservationTraceSummary } from '../trace-service';

export type TraceTagExecutionLookup = (context: WorkspaceContext, executionId: string) => Promise<ObservationTraceSummary | undefined>;
