import type { DatasetVersion, Experiment, ExperimentEvidence } from '../../api/modules/evaluation/evaluation';
import type { TraceDetail } from '../../api/modules/observation/observation';
import { experimentSpanOutput } from './experiment-reference-import';

type FrozenCase = Pick<DatasetVersion['cases'][number], 'id' | 'input' | 'expectedOutput'>;

export interface PickedAppendCase {
  traceId: string;
  executionSpanId?: string;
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
  const input = root?.attributes.query ?? root?.attributes.input ?? root?.attributes['input.value'] ??
    trace.spans.find(span => span.attributes.role === 'user')?.attributes.content;
  return typeof input === 'string' ? input : '';
}

export function appendCaseEvidence(picked: readonly PickedAppendCase[], frozenCases?: readonly FrozenCase[]): ExperimentEvidence[] | undefined {
  const identities = new Set<string>();
  const evidence: ExperimentEvidence[] = [];
  for (const { traceId, executionSpanId, detail, spanId, caseId, reference } of picked) {
    if (!detail || detail.indexing || detail.traceId !== traceId || !caseId || identities.has(caseId)) return;
    const span = detail.spans.find(item => item.spanId === spanId);
    if (!span || experimentSpanOutput(span) == null) return;
    const frozenCase = frozenCases && frozenAppendCandidates(frozenCases, appendTraceInput(detail)).find(item => item.id === caseId);
    if (frozenCases && !frozenCase) return;
    identities.add(caseId);
    evidence.push({
      caseId, traceId, ...(executionSpanId && { executionSpanId }), revision: detail.revision, spanId,
      ...(reference !== (frozenCase?.expectedOutput ?? '') && { referenceOutput: reference }),
    });
  }
  return evidence;
}
