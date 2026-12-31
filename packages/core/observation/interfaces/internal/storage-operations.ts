import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ObservationSpan, OtlpIntakeMetadata, OtlpWireFormat, TraceEvidence, TraceStatus } from '../trace-service';
import type { ArtifactRef } from '../../../foundation/common/shared-interfaces/artifact-ref';
import type { StorageOperation } from '../../../foundation/storage';
import type { SummaryBasis } from './trace-summary-projection';

export interface SkillBinding {
  readonly name: string;
  readonly version: number;
  readonly digest: string;
  readonly contentSha256?: string;
}

export type ReadActiveSkillVersions = (context: WorkspaceContext, names: readonly string[], verify: readonly string[]) =>
  Promise<readonly SkillBinding[]>;

export type SkillSnapshot = (SkillBinding | {
  readonly name: string;
  readonly unbound: true;
  readonly reason?: 'no_active_version' | 'lookup_failed';
}) & {
  readonly spanKey?: string;
  readonly callKey?: string;
};

export interface AcceptedBatch {
  receiptId: string;
  source: 'otlp' | 'bundle';
  key: string;
  raw: ArtifactRef & OtlpIntakeMetadata & {
    readonly otlpWire?: OtlpWireFormat;
    readonly skillBindings?: readonly SkillSnapshot[];
  };
  skillCalls?: readonly { traceId: string; name: string; spanKey: string; callKey: string }[];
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

export type ResolveTraceReadPrincipal = (context: WorkspaceContext) => string | undefined;

export type JiuwenStructure = { spans: ObservationSpan[]; dispatchTargets: ReadonlyMap<string, string[]> };

type Read<I, O> = StorageOperation<'snapshot', 'workspace', I, O>;
type Write<I, O> = StorageOperation<'transaction', 'workspace', I, O>;

export interface ObservationOperations {
  'observation.project-spans': StorageOperation<'analytical-append', 'workspace', {
    receiptId: string; sequenceId: string; contentDigest: string; spans: readonly ObservationSpan[];
  }, void>;
  'observation.read-spans': StorageOperation<'analytical-query', 'workspace', {
    traceIds: readonly string[]; receiptIds: readonly string[]; boundedTeamView?: boolean;
  }, ObservationSpan[]>;
  'observation.span-page': StorageOperation<'analytical-query', 'workspace', {
    traceId: string; receiptIds: readonly string[]; masked: readonly string[]; revision: string; limit: number;
    after?: { start: string; id: string }; focus?: string;
  }, {
    spans: ObservationSpan[]; anchors: ObservationSpan[]; sessionTurns?: ObservationSpan[]; jiuwenStructure?: JiuwenStructure; logStructure?: ObservationSpan[];
    benchmarkUserPrompt?: string | null;
    langfuseSummary?: { input: string | null; output: string | null; hasUserSpan: boolean };
    count: number; root?: string; agentName?: string | null; tokens?: number; status?: TraceStatus; name?: string; timestamp?: string; latencyMs?: number | null;
  }>;
  'observation.related-log-traces': StorageOperation<'analytical-query', 'workspace', {
    parentSessionId: string; excludeTraceId: string;
  }, string[]>;
  'observation.accept': Write<AcceptedBatch, BatchRow>;
  'observation.claim': Write<{ token: string; leaseMs: number }, BatchRow | undefined>;
  'observation.renew': Write<{ id: string; token: string; leaseMs: number }, boolean>;
  'observation.finish': Write<{ id: string; token: string; errorId?: string; retryMs?: number; summaryBasis?: SummaryBasis }, boolean>;
  'observation.receipt': Read<{ id: string }, BatchRow | undefined>;
  'observation.trace-batches': Read<{ traceId: string }, readonly { receipt_id: string; principal_id: string; state: BatchRow['state'] }[]>;
  'observation.related-log-trace-batches': Read<{ traceIds: readonly string[]; expectedOwner: string },
    readonly { trace_id: string; receipt_id: string }[]>;
  'observation.list': Read<{ after: string; limit: number; principalId?: string; fullyIndexedOnly?: boolean },
    readonly { trace_id: string; receipt_id: string }[]>;
  'observation.deletion-masks': Read<{ traceIds: readonly string[] }, readonly { trace_id: string; span_id: string }[]>;
  'observation.deleted-receipt': Read<{ receiptId: string }, boolean>;
  'observation.snapshot-get': Read<{ key: string }, TraceEvidence | undefined>;
  'observation.snapshot-by-artifact': Read<{ traceId?: string; artifactId: string }, TraceEvidence | undefined>;
  'observation.snapshot-save': Write<{ key: string; evidence: TraceEvidence }, TraceEvidence>;
}
