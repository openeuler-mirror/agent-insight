import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { hasStorageUniqueConflict } from '../../foundation/storage/runtime/transaction-failure';
import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { ArtifactStore } from '../../foundation/storage';
import { defineStatement as stmt } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import { observationError } from '../validation/observation-errors';
import type { ObservationTelemetryService, OtlpTelemetryEnvelope } from '../interfaces/observation-telemetry-service';

type TelemetryBatch = Pick<WorkspaceContext, 'projectId'|'workspaceId'|'principalId'> & {
  kind: 'logs' | 'metrics';
  digest: string;
  ref: ArtifactRef;
  count: number;
};

const persist = stmt<'write', TelemetryBatch, never>('write', 'observation.telemetry.record-batch',
  `INSERT INTO observation_telemetry_batches (project_id,workspace_id,principal_id,signal_kind,digest,artifact_ref,record_count)
    VALUES ($1,$2,$3,$4,$5,$6,$7)`,
  input => [input.projectId,input.workspaceId,input.principalId,input.kind,input.digest,JSON.stringify(input.ref),input.count]);

export function createObservationTelemetryArchive(db: TransactionRunner<WorkspaceContext>, artifacts: ArtifactStore): ObservationTelemetryService {
  const operations = registerTransactions(db, 'workspace', 'observation.telemetry');
  const recordBatch = operations.transaction('record-batch', async (session, context, kind: TelemetryBatch['kind'],
    digest: string, ref: ArtifactRef, count: number) => {
    await session.execute(persist, { ...context, kind, digest, ref, count });
  });

  async function save(context: WorkspaceContext, kind: TelemetryBatch['kind'], count: number, envelope: OtlpTelemetryEnvelope) {
    if (!count) return;
    const bytes = Buffer.from(JSON.stringify(envelope));
    const digest = createHash('sha256').update(bytes).digest('hex');
    async function* content() { yield bytes; }
    try {
      const ref = await artifacts.put(context, content());
      await recordBatch(context, kind, digest, ref, count);
    } catch (error) {
      if (hasStorageUniqueConflict(error, 'observation_telemetry_batches_pkey')) return;
      throw observationError('OBSERVATION_TELEMETRY_STORE_UNAVAILABLE', 'unavailable', 'The telemetry archive is temporarily unavailable.', true, error);
    }
  }

  return {
    async recordLogs(context, logs, envelope) {
      await save(context, 'logs', logs.length, envelope);
      const byFramework = new Map<string, { received: number; sessions: Set<string> }>();
      const sessions = new Set<string>();
      for (const log of logs) {
        const count = byFramework.get(log.framework) ?? { received: 0, sessions: new Set<string>() };
        count.received++;
        if (log.sessionId) { sessions.add(log.sessionId); count.sessions.add(log.sessionId); }
        byFramework.set(log.framework, count);
      }
      return { status: 'accepted', received: logs.length, sessions: [...sessions],
        frameworks: Object.fromEntries([...byFramework].map(([framework, count]) => [
          framework, { received: count.received, sessions: [...count.sessions] },
        ])) };
    },
    async recordMetrics(context, metrics, envelope) {
      await save(context, 'metrics', metrics.length, envelope);
      return { status: 'accepted', model: metrics[0]?.model, endpoint: metrics[0]?.endpoint,
        metrics: {
          gauges: metrics.filter(item => item.kind === 'gauge').length,
          counters: metrics.filter(item => item.kind === 'sum').length,
          histograms: metrics.filter(item => item.kind === 'histogram' || item.kind === 'exponentialHistogram').length,
        },
        ignored: !metrics.length };
    },
  };
}
