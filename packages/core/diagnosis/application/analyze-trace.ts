import type { CaseDiagnosisTarget } from '../case-diagnosis-service';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { ArtifactStore } from '../../foundation/storage';
import type { ObservationService, ObservationSpan } from '../../observation/trace-service';
import type { DiagnosisEvidence, DiagnosisRun } from '../diagnosis-service';
import { diagnosisError } from '../diagnosis-input';

type Finding = NonNullable<DiagnosisRun['findings']>[number];
const maxTraceBytes = 32 * 1024 ** 2;
const maxDiagnosisBytes = 64 * 1024 ** 2;
export const traceDiagnosticsAnalyzer = { key: 'trace-integrity', version: '1' } as const;

function outline(spans: readonly ObservationSpan[], source: DiagnosisEvidence): Finding[] {
  const ids = new Set(spans.map(span => span.spanId));
  let failures = 0, unfinished = 0, roots = 0, missingParents = 0;
  for (const span of spans) {
    const status = span.attributes['otel.status_code'];
    const execution = span.attributes.executionStatus ?? span.attributes.execution_status;
    const reported = span.attributes.traceStatus ?? span.attributes.trace_status;
    if (status === 'ERROR' || execution === 'failed' || execution === 'interrupted' ||
        reported === 'failed' || reported === 'timed_out' || reported === 'interrupted') failures++;
    if (span.endTimeUnixNano === undefined) unfinished++;
    if (span.parentSpanId === undefined) roots++;
    else if (!ids.has(span.parentSpanId)) missingParents++;
  }
  const findings: Finding[] = [];
  const add = (code: string, explanation: string) => findings.push({ code, explanation, evidence: [source] });
  add('TRACE_SPAN_COUNTS', `Snapshot contains ${spans.length} spans and ${roots} root spans.`);
  if (failures) add('TRACE_RECORDED_FAILURES', `${failures} spans report failure, interruption, or timeout.`);
  if (unfinished) add('TRACE_UNFINISHED_SPANS', `${unfinished} spans have no recorded end time.`);
  if (missingParents) add('TRACE_MISSING_PARENT_SPANS', `${missingParents} spans refer to a parent absent from the snapshot.`);
  return findings;
}

export function createTraceDiagnostics(observation: Pick<ObservationService, 'getFrozenSnapshot'>, artifacts: ArtifactStore) {
  async function read(context: WorkspaceContext, traceId: string, artifact: ArtifactRef): Promise<readonly ObservationSpan[]> {
    try {
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of await artifacts.read(context, artifact)) {
        size += chunk.length;
        if (size > artifact.sizeBytes) throw new Error('Trace snapshot size changed');
        chunks.push(chunk);
      }
      const bundle = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)));
      if (bundle.format !== 'agent-insight.trace-bundle' || bundle.version !== 2 || bundle.traceId !== traceId ||
          size !== artifact.sizeBytes || !Array.isArray(bundle.spans) || !bundle.spans.length ||
          bundle.spans.some((span: ObservationSpan) => span.traceId !== traceId || !span.spanId || !span.attributes)) {
        throw new Error('The snapshot is not a valid Trace bundle');
      }
      return bundle.spans;
    } catch (cause) {
      if (context.signal?.aborted) throw cause;
      throw diagnosisError('DIAGNOSIS_EVIDENCE_UNAVAILABLE', 'unavailable', '无法读取固定的 Trace 快照。');
    }
  }
  return async (context: WorkspaceContext, evidence: readonly DiagnosisEvidence[], caseFindings: readonly Finding[] = [], benchmarkSnapshot?: CaseDiagnosisTarget) => {
    const findings: Finding[] = [...caseFindings];
    let totalBytes = 0;
    for (const source of evidence) {
      if (!source.traceId) {
        throw diagnosisError('DIAGNOSIS_TRACE_EVIDENCE_REQUIRED', 'invalid-input', '请先从观测记录生成 Trace 快照。');
      }
      const { artifact } = await observation.getFrozenSnapshot(context, source.traceId, source.artifact);
      totalBytes += artifact.sizeBytes;
      if (artifact.sizeBytes > maxTraceBytes || totalBytes > maxDiagnosisBytes) {
        throw diagnosisError('DIAGNOSIS_EVIDENCE_TOO_LARGE', 'payload-too-large', 'Trace 快照超过单次诊断读取限制。');
      }
      findings.push(...outline(await read(context, source.traceId, artifact), source));
    }
    if (benchmarkSnapshot?.artifacts?.length) {
      findings.push({ code: 'CASE_DIAGNOSIS_BENCHMARK_ARTIFACTS',
        explanation: `Recorded Benchmark artifacts: ${benchmarkSnapshot.artifacts.map(artifact => artifact.name + ' (' + artifact.digest + ')').join(', ')}.`,
        evidence });
    }
    async function* content() {
      yield Buffer.from(JSON.stringify({ format: 'agent-insight.diagnosis-report', version: 1,
        analyzer: traceDiagnosticsAnalyzer, evidence, findings, ...(benchmarkSnapshot && { benchmarkSnapshot }) }));
    }
    return { findings, report: await artifacts.put(context, content()) };
  };
}
