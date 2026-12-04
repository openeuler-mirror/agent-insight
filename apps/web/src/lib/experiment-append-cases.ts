import type { DatasetVersion, Experiment, ExperimentEvidence } from './api/evaluation';
import type { TraceDetail } from './api/observation';
import { experimentSpanOutput } from './experiment-reference-import';

type FrozenCase = Pick<DatasetVersion['cases'][number], 'id' | 'input' | 'expectedOutput'>;

export interface PickedAppendCase {
  traceId: string;
  detail?: TraceDetail;
  spanId: string;
  caseId: string;
  reference: string;
}

export function canAppendExperimentCases(experiment: Experiment) {
  return experiment.plan.mode === 'score_only' && !experiment.plan.comparison &&
    (experiment.state === 'draft' || experiment.state === 'completed' || experiment.state === 'failed');
}

const normalized = (value: string) => value.normalize('NFKC').trim();

export function frozenAppendCandidates(cases: readonly FrozenCase[], input: string) {
  return cases.filter(item => normalized(item.input) === normalized(input));
}

export function appendTraceInput(trace: TraceDetail) {
  const root = trace.spans.find(span => span.spanId === trace.rootSpanId);
  const input = root?.attributes.input ?? root?.attributes.query ??
    trace.spans.find(span => span.attributes.role === 'user')?.attributes.content;
  return typeof input === 'string' ? input : '';
}

export function appendCaseEvidence(picked: readonly PickedAppendCase[], frozenCases?: readonly FrozenCase[]): ExperimentEvidence[] | undefined {
  const identities = new Set<string>();
  const evidence: ExperimentEvidence[] = [];
  for (const { traceId, detail, spanId, caseId, reference } of picked) {
    if (!detail || detail.indexing || detail.traceId !== traceId || !caseId || identities.has(caseId)) return;
    const span = detail.spans.find(item => item.spanId === spanId);
    if (!span || experimentSpanOutput(span) == null) return;
    const frozenCase = frozenCases && frozenAppendCandidates(frozenCases, appendTraceInput(detail)).find(item => item.id === caseId);
    if (frozenCases && !frozenCase) return;
    identities.add(caseId);
    evidence.push({
      caseId, traceId, revision: detail.revision, spanId,
      ...(reference !== (frozenCase?.expectedOutput ?? '') && { referenceOutput: reference }),
    });
  }
  return evidence;
}
