import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ObservationTraceDetail } from '../../../observation/interfaces/trace-service';
import type { DatasetDraft } from '../dataset-service';
import type { DatasetBackflowReceipt } from '../evaluation-requests-service';

export type Changes = Omit<DatasetBackflowReceipt, 'datasetId' | 'revision'>;

export type DatasetBackflowPlan = Changes & (
  { kind: 'create'; document: DatasetDraft } |
  { kind: 'replace'; datasetId: string; revision: string; document: DatasetDraft } |
  { kind: 'none'; datasetId: string; revision: string }
);

export interface DatasetBackflowOperation {
  readonly digest: string;
  readonly plan: DatasetBackflowPlan;
}

export interface DatasetBackflowJournal {
  read(context: WorkspaceContext, key: string): Promise<DatasetBackflowOperation | undefined>;
  reserve(context: WorkspaceContext, key: string, operation: DatasetBackflowOperation): Promise<DatasetBackflowOperation>;
}

export type SelectBackflowExecutionTrace = (trace: ObservationTraceDetail, spanId: string) => ObservationTraceDetail | undefined;
