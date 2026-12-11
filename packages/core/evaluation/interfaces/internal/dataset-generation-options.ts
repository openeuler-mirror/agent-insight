import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ErrorReporter } from '../../../foundation/common/errors/app-error';
import type { ObservationTraceDetail } from '../../../observation/interfaces/trace-service';
import type { DatasetGenerationRecords } from './dataset-generation-records';
import type { DatasetService } from '../dataset-service';

export type ReadTraceDetails = (context: WorkspaceContext, query: {
  cursor: string; limit: number; ownReceiptsOnly: true; fullyIndexedOnly: true;
}) => Promise<{ items: readonly ObservationTraceDetail[]; nextCursor?: string }>;

export interface DatasetGenerationOptions {
  datasets: DatasetService;
  listTraceDetails: ReadTraceDetails;
  records: DatasetGenerationRecords;
  reporter: ErrorReporter;
  leaseMs: number;
  maxDatasetBytes?: number;
  now?: () => number;
}
