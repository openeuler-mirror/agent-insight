import type { WorkspaceContext } from '../../../foundation/common/context/call-context';

export interface SummaryBasis {
  readonly traceIds: readonly string[];
  readonly signature: string;
}

export interface TraceSummaryMask {
  readonly trace_id: string;
  readonly span_id: string;
}

export interface TraceSummaryProjection {
  prepare(context: WorkspaceContext, traceIds: readonly string[], pendingReceipt?: string, addedMasks?: readonly TraceSummaryMask[]):
    Promise<SummaryBasis | undefined>;
  backfill(context: WorkspaceContext): Promise<void>;
  purgeSuperseded(context: WorkspaceContext, traceId: string): Promise<void>;
}

export type PrepareIndexedSummary = (context: WorkspaceContext, traceIds: readonly string[], receiptId: string) =>
  Promise<SummaryBasis | undefined>;
