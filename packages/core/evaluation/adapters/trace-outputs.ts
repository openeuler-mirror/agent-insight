import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { ArtifactStore } from '../../foundation/storage';
import type { TraceEvidenceService, ObservationService, ObservationSpan } from '../../observation/interfaces/trace-service';
import type { EvaluationValue } from '../interfaces/evaluation-service';
import { experimentError } from '../validation/experiment-input';
import type { ExperimentEvidence } from '../interfaces/internal/experiments';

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

function makeSpanInputReader(spans: readonly ObservationSpan[]) {
  const byId = new Map(spans.map(span => [span.spanId, span]));
  return (spanId: string) => {
    const selected = byId.get(spanId);
    if (!selected) return undefined;
    const ancestry = new Set<string>();
    let root = selected;
    while (root.parentSpanId && !ancestry.has(root.spanId)) {
      ancestry.add(root.spanId);
      const parent = byId.get(root.parentSpanId);
      if (!parent) break;
      root = parent;
    }
    ancestry.add(root.spanId);
    const user = spans.find(span => span.attributes.role === 'user' &&
      (span.spanId === root.spanId || Boolean(span.parentSpanId && ancestry.has(span.parentSpanId))));
    const value = [root.attributes.query, root.attributes.input, root.attributes['input.value'], user?.attributes.content, user?.attributes.input]
      .find(item => item != null && (typeof item !== 'string' || item.trim()));
    return typeof value === 'string' || value === undefined ? value : JSON.stringify(value);
  };
}

export function createExperimentEvidence(
  observation: TraceEvidenceService & Pick<ObservationService, 'getTraceDetail'>, artifacts: ArtifactStore,
): ExperimentEvidence {
  return {
    async readOutputs(context, trace, key) {
      const { artifact } = await observation.freeze(context, trace.traceId, { revision: trace.revision, ...(trace.executionSpanId && { executionSpanId: trace.executionSpanId }) }, key);
      const spans = await readTraceSnapshotSpans(context, artifacts, artifact, trace.traceId);
      const outputs = new Map<string, EvaluationValue>();
      for (const span of spans) {
        const { output, content, role } = span.attributes;
        const values = [span.attributes.finalResult, output, span.attributes['output.value'],
          span.attributes['agent_insight.framework.output'], role === 'assistant' || role === 'tool' ? content : undefined];
        const value = values.find(item => item != null && (typeof item !== 'string' || item.trim())) ??
          values.find(item => item != null);
        outputs.set(span.spanId, value ?? null);
      }
      const user = spans.find(span => span.attributes.role === 'user');
      const root = spans.find(span => !span.parentSpanId);
      const request = user?.attributes.content ?? user?.attributes.input ??
        root?.attributes.input ?? root?.attributes['input.value'] ?? root?.attributes.query;
      const input = request == null ? undefined : typeof request === 'string' ? request : JSON.stringify(request);
      return { artifact, outputs, input, inputForSpan: makeSpanInputReader(spans) };
    },
    async readTrajectory(context, traceId, pinned, key) {
      let artifact = pinned;
      if (!artifact) {
        try {
          const trace = await observation.getTraceDetail(context, traceId);
          if (trace.indexing || !trace.spans.length) return undefined;
          artifact = (await observation.freeze(context, traceId, { revision: trace.revision }, key)).artifact;
        } catch (error) {
          if (error instanceof ApplicationError && error.definition.category === 'not-found') return undefined;
          throw error;
        }
      }
      const saved = artifact;
      let spans: Promise<readonly ObservationSpan[]> | undefined;
      return { trajectory: { artifact: saved, traceId }, reader: {
        async read(_context, evidence, cursor) {
          if (cursor !== undefined || evidence.traceId !== traceId || evidence.artifact.id !== saved.id ||
              evidence.artifact.revision !== saved.revision || evidence.artifact.digest !== saved.digest) {
            throw experimentError('EXPERIMENT_EVIDENCE_MISMATCH', 'invalid-input', '评分请求与已固定的 Trace 证据不一致。');
          }
          spans ??= readTraceSnapshotSpans(context, artifacts, saved, traceId);
          return { items: await spans as unknown as readonly EvaluationValue[] };
        },
      } };
    },
  };
}
