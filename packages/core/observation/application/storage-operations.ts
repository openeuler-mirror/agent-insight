import type { ObservationSpan, TraceEvidence } from '../trace-service';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { StorageOperation } from '../../foundation/storage';

export interface AcceptedBatch {
  receiptId: string;
  source: 'otlp' | 'bundle';
  key: string;
  raw: ArtifactRef;
  traceIds: readonly string[];
}

export interface BatchRow {
  receipt_id: string;
  sequence_id: string;
  source: AcceptedBatch['source'];
  artifact_ref: string;
  content_digest: string;
  state: 'accepted' | 'indexed' | 'failed';
  lease_token: string | null;
  attempts: number;
  error_id: string | null;
}

type Read<I, O> = StorageOperation<'snapshot', 'workspace', I, O>;
type Write<I, O> = StorageOperation<'transaction', 'workspace', I, O>;

export interface ObservationOperations {
  'observation.project-spans': StorageOperation<'analytical-append', 'workspace', {
    receiptId: string; sequenceId: string; spans: readonly ObservationSpan[];
  }, void>;
  'observation.read-spans': StorageOperation<'analytical-query', 'workspace', {
    traceIds: readonly string[]; receiptIds: readonly string[];
  }, ObservationSpan[]>;
  'observation.accept': Write<AcceptedBatch, BatchRow>;
  'observation.claim': Write<{ token: string; leaseMs: number }, BatchRow | undefined>;
  'observation.renew': Write<{ id: string; token: string; leaseMs: number }, boolean>;
  'observation.finish': Write<{ id: string; token: string; errorId?: string; retryMs?: number }, boolean>;
  'observation.receipt': Read<{ id: string }, BatchRow | undefined>;
  'observation.trace-batches': Read<{ traceId: string }, { receipt_id: string; state: BatchRow['state'] }[]>;
  'observation.list': Read<{ after: string; limit: number }, { trace_id: string; receipt_id: string }[]>;
  'observation.snapshot-get': Read<{ key: string }, TraceEvidence | undefined>;
  'observation.snapshot-save': Write<{ key: string; evidence: TraceEvidence }, TraceEvidence>;
}
