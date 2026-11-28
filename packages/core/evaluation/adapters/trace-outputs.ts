import type { ArtifactStore } from '../../foundation/storage';
import type { TraceEvidenceService, ObservationSpan } from '../../observation/trace-service';
import type { EvaluationValue } from '../evaluation-service';
import { experimentError, type ExperimentEvidence } from '../application/experiments';

export function createExperimentEvidence(observation: TraceEvidenceService, artifacts: ArtifactStore): ExperimentEvidence {
  return {
    async readOutputs(context, trace, key) {
      const { artifact } = await observation.freeze(context, trace.traceId, { revision: trace.revision }, key);
      if (artifact.sizeBytes > 32 * 1024 ** 2) {
        throw experimentError('EXPERIMENT_EVIDENCE_TOO_LARGE', 'payload-too-large', 'Trace 快照超过评分读取限制。');
      }
      let spans: readonly ObservationSpan[];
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
          bundle.version !== 2 || bundle.traceId !== trace.traceId || !Array.isArray(bundle.spans)) {
          throw new Error('Invalid Trace evidence');
        }
        spans = bundle.spans;
      } catch (cause) {
        throw experimentError('EXPERIMENT_EVIDENCE_UNAVAILABLE', 'unavailable', '无法读取已固定的 Trace 输出。', true, cause);
      }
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
