import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { ArtifactStore } from '../../foundation/storage';
import type { TraceEvidenceService, ObservationSpan } from '../../observation/trace-service';
import type { EvaluationValue } from '../evaluation-service';
import { experimentError } from '../experiment-input';
import { type ExperimentEvidence } from '../application/experiments';

export async function readTraceSnapshotSpans(context: WorkspaceContext, artifacts: Pick<ArtifactStore, 'read'>,
  artifact: ArtifactRef, traceId: string): Promise<readonly ObservationSpan[]> {
  if (artifact.sizeBytes > 32 * 1024 ** 2) {
    throw experimentError('EXPERIMENT_EVIDENCE_TOO_LARGE', 'payload-too-large', 'Trace 快照超过评分读取限制。');
  }
  try {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for await (const chunk of await artifacts.read(context, artifact)) {
      bytes += chunk.length;
      if (bytes > artifact.sizeBytes) throw new Error('Trace evidence size changed');
      chunks.push(chunk);
    }
    const bundle = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    if (bytes !== artifact.sizeBytes || bundle.format !== 'agent-insight.trace-bundle' ||
        bundle.version !== 2 || bundle.traceId !== traceId || !Array.isArray(bundle.spans)) {
      throw new Error('Invalid Trace evidence');
    }
    return bundle.spans;
  } catch (cause) {
    throw experimentError('EXPERIMENT_EVIDENCE_UNAVAILABLE', 'unavailable', '无法读取已固定的 Trace 输出。', true, cause);
  }
}

export function createExperimentEvidence(observation: TraceEvidenceService, artifacts: ArtifactStore): ExperimentEvidence {
  return {
    async readOutputs(context, trace, key) {
      const { artifact } = await observation.freeze(context, trace.traceId, { revision: trace.revision }, key);
      const spans = await readTraceSnapshotSpans(context, artifacts, artifact, trace.traceId);
      const outputs = new Map<string, EvaluationValue>();
      for (const span of spans) {
        const { output, content, role } = span.attributes;
        const value = output ?? (role === 'assistant' || role === 'tool' ? content : undefined);
        if (value !== undefined && value !== null) outputs.set(span.spanId, value);
      }
      return { artifact, outputs };
    },
  };
}
