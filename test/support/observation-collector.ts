import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createErrorReporter } from '../../packages/core/foundation/common/errors/runtime';
import type { AnalyticalStore, ArtifactStore, TransactionalStore } from '../../packages/core/foundation/storage';
import { createObservationTelemetryMock } from '../../packages/core/observation/adapters/observation-telemetry-mock';
import { indexedExecutions } from '../../packages/core/observation/application/indexed-observation';
import { createObservation } from '../../packages/core/observation/application/observation';
import type {
  AcceptedBatch, BatchRow, ReadActiveSkillVersions, ObservationOperations,
} from '../../packages/core/observation/interfaces/internal/storage-operations';
import { createTelemetryIngestion } from '../../packages/core/observation/application/telemetry-ingestion';
import type { ObservationSpan, OtlpWireFormat } from '../../packages/core/observation/interfaces/trace-service';

const context = { projectId: 'fixture', workspaceId: 'fixture', principalId: 'collector-fixture', requestId: 'collector-replay' };
const jsonWire: OtlpWireFormat = { media: 'json', compression: 'identity', maxBytes: 16 * 1024 * 1024 };

export function createCollectorReplay(options?: Parameters<typeof createTelemetryIngestion>[3], readActiveSkills?: ReadActiveSkillVersions,
  receipts?: Pick<TransactionalStore<ObservationOperations>, 'transaction'>) {
  const raw = new Map<string, Buffer>();
  const batches: { row: BatchRow; traceIds: readonly string[] }[] = [];
  const projected = new Map<string, readonly ObservationSpan[]>();
  const artifacts: ArtifactStore = {
    async put(who, content) {
      const chunks: Uint8Array[] = [];
      for await (const chunk of content) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const id = createHash('sha256').update(body).digest('hex');
      raw.set(id, body);
      return { id, projectId: who.projectId, revision: '1', digest: 'sha256:' + id, sizeBytes: body.length };
    },
    async read(_who, ref) {
      const body = raw.get(ref.id);
      assert.ok(body, 'The worker must read the accepted payload');
      return (async function* () { yield body; })();
    },
    async remove(_who, ref) { raw.delete(ref.id); },
  };
  const transactional = {
    async transaction(operation: string, who: typeof context, input: unknown) {
      assert.deepEqual(who, context);
      if (operation === 'observation.accept') {
        const accepted = input as AcceptedBatch;
        const row: BatchRow = receipts ? await receipts.transaction('observation.accept', context, accepted) : {
          receipt_id: accepted.receiptId, sequence_id: String(batches.length + 1),
          source: accepted.source, artifact_ref: JSON.stringify(accepted.raw), content_digest: accepted.raw.digest.slice(7),
          state: 'accepted', lease_token: null, attempts: 0, error_id: null };
        batches.push({ row, traceIds: accepted.traceIds });
        return row;
      }
      if (operation === 'observation.claim') return batches.find(batch => batch.row.state === 'accepted')?.row;
      assert.equal(operation, 'observation.finish');
      const { id, errorId } = input as { id: string; errorId?: string };
      assert.equal(errorId, undefined, 'The worker must finish indexing the collector sample');
      const batch = batches.find(batch => batch.row.receipt_id === id);
      assert.ok(batch);
      assert.ok(projected.has(id), 'The worker must write the normalized spans');
      batch.row.state = 'indexed';
      return true;
    },
    async read(operation: string, who: typeof context, input: { traceId?: string }) {
      assert.deepEqual(who, context);
      if (operation === 'observation.deletion-masks') return [];
      assert.equal(operation, 'observation.trace-batches');
      return batches.filter(batch => batch.traceIds.includes(input.traceId!))
        .map(({ row }) => ({ receipt_id: row.receipt_id, principal_id: who.principalId, state: row.state }));
    },
  } as TransactionalStore<ObservationOperations>;
  const analytical = {
    async append(operation: string, who: typeof context, input: { receiptId: string; spans: readonly ObservationSpan[] }) {
      assert.deepEqual(who, context);
      assert.equal(operation, 'observation.project-spans');
      projected.set(input.receiptId, input.spans);
    },
    async query(operation: string, who: typeof context, input: {
      receiptIds: readonly string[]; traceIds?: readonly string[]; traceId?: string; limit: number; focus?: string;
    }) {
      assert.deepEqual(who, context);
      const unique = new Map<string, ObservationSpan>();
      for (const span of input.receiptIds.flatMap(id => projected.get(id) ?? [])) {
        unique.set(span.traceId + ':' + span.spanId, span);
      }
      const visible = [...unique.values()];
      if (operation === 'observation.span-page') {
        const trace = visible.filter(span => span.traceId === input.traceId);
        const anchors = trace.filter(span => span.spanId === input.focus);
        return { spans: trace.slice(0, input.limit + 1), anchors, count: trace.length,
          jiuwenStructure: { spans: trace, dispatchTargets: new Map() }, logStructure: trace };
      }
      assert.equal(operation, 'observation.read-spans');
      return visible.filter(span => input.traceIds?.includes(span.traceId));
    },
  } as Pick<AnalyticalStore<ObservationOperations>, 'append' | 'query'>;
  const logger = { log() {} };
  const observation = createObservation(transactional, analytical, artifacts, createErrorReporter(logger), logger, 'collector-replay', 60_000, undefined, readActiveSkills);
  const telemetry = createTelemetryIngestion(observation, createObservationTelemetryMock(), observation, options);

  return {
    context,
    readSpanPage(traceId: string, limit: number, focus?: string) {
      return observation.getTraceSpanPage(context, traceId, { limit, focus });
    },
    async ingest(signal: 'traces' | 'logs', packet: unknown, wire = jsonWire) {
      const content = packet instanceof Uint8Array ? packet : Buffer.from(JSON.stringify(packet));
      return telemetry.ingestOtlp(context, { signal, content, wire });
    },
    async read() {
      for (const batch of batches) {
        if (batch.row.state === 'accepted') assert.equal(await observation.workOnce(context), true);
      }
      assert.equal(await observation.workOnce(context), false);
      return Promise.all([...new Set(batches.flatMap(batch => [...batch.traceIds]))].map(async traceId => {
        const detail = await observation.getTraceDetail(context, traceId);
        return { detail, executions: indexedExecutions(detail) };
      }));
    },
  };
}

export async function replayCollectorTrace(packet: unknown, wire?: OtlpWireFormat) {
  const replay = createCollectorReplay();
  await replay.ingest('traces', packet, wire);
  const traces = await replay.read();
  assert.equal(traces.length, 1, 'Expected a single Trace from the collector fixture');
  const before = traces[0];
  await replay.ingest('traces', packet, wire);
  const retried = await replay.read();
  assert.equal(retried.length, 1);
  const after = retried[0];
  assert.deepEqual(after.detail.spans, before.detail.spans);
  assert.deepEqual(after.executions.map(({ traceRevision, ...rest }) => rest),
    before.executions.map(({ traceRevision, ...rest }) => rest));
  return after;
}
