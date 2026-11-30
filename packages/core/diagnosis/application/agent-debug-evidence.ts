import { createHash } from 'node:crypto';
import type { AgentDebugReport, DebugFinding, DebugSeverity, SkillsReview } from '../agent-debug-service';
import type { ExecutionArchiveReliability } from '../../observation/execution-archive-service';
import type { ObservationSpan, ObservationTraceDetail, ObservationValue } from '../../observation/trace-service';
import type { ObservationExecutionProjection } from '../../observation/observation-browser-service';
import { diagnosisError } from '../diagnosis-input';

type Faults = ExecutionArchiveReliability['faults'];
interface EvidenceStep {
  step: number;
  spanId: string;
  title: string;
  module: string;
  inputContext: string;
  agentOutput: string;
  environmentResponse: string;
  errorType?: string;
  errorEvidence?: string;
}
export interface ArchivedDebugEvidence {
  executionId: string;
  traceId: string;
  revision: string;
  totalSteps: number;
  steps: EvidenceStep[];
  faults: Faults;
  skill?: { name: string; version: number };
}

const maxSteps = 200;
function brief(value: ObservationValue | undefined, max = 1600): string {
  if (value === undefined || value === null) return '';
  return (typeof value === 'string' ? value : JSON.stringify(value)).slice(0, max);
}

export function debugDigest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function orderedSpans(trace: ObservationTraceDetail, spanId?: string) {
  const children = new Map<string, ObservationSpan[]>();
  for (const span of trace.spans) {
    const parent = span.parentSpanId ?? '';
    const group = children.get(parent) ?? [];
    group.push(span);
    children.set(parent, group);
  }
  const selected = spanId ? trace.spans.filter(span => span.spanId === spanId) : trace.spans;
  const included = new Map(selected.map(span => [span.spanId, span]));
  if (spanId) {
    const queue = [...selected];
    for (const span of queue) {
      for (const child of children.get(span.spanId) ?? []) {
        if (included.has(child.spanId)) continue;
        included.set(child.spanId, child);
        queue.push(child);
      }
    }
  }
  return [...included.values()].sort((a, b) => a.startTimeUnixNano.length - b.startTimeUnixNano.length ||
    a.startTimeUnixNano.localeCompare(b.startTimeUnixNano) || a.spanId.localeCompare(b.spanId));
}

function identifySkill(spans: readonly ObservationSpan[]) {
  const pinned = new Map<string, { name: string; version: number }>();
  for (const span of spans) {
    const { attributes } = span;
    const name = attributes['skill.name'] ?? attributes.skillName;
    const raw = attributes['skill.version'] ?? attributes.skillVersion;
    const version = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : 0;
    if (typeof name === 'string' && name.length <= 200 && name.trim() && Number.isSafeInteger(version) && version > 0) {
      pinned.set(JSON.stringify([name, version]), { name, version });
    }
  }
  return pinned.size === 1 ? [...pinned.values()][0] : undefined;
}

export function findDebugEvidence(trace: ObservationTraceDetail, executionId: string, faults: Faults, projection: ObservationExecutionProjection): ArchivedDebugEvidence {
  const selector = projection.identify(executionId);
  if (!selector || selector.traceId !== trace.traceId || !projection.summarize(trace).some(row => row.executionId === executionId)) {
    throw diagnosisError('AGENT_DEBUG_EXECUTION_NOT_FOUND', 'not-found', 'Execution not found.');
  }
  if (trace.indexing) throw diagnosisError('AGENT_DEBUG_TRACE_INDEXING', 'conflict', 'Wait for Trace indexing before running Agent Debug.');
  const spans = orderedSpans(trace, selector.spanId);
  const steps = spans.slice(0, maxSteps).map((span, index): EvidenceStep => {
    const attributes = span.attributes;
    const kind = attributes.kind ?? attributes['gen_ai.operation.name'];
    const module = kind === 'tool' || kind === 'execute_tool' ? 'action' : kind === 'llm' || kind === 'chat' ? 'reflection' : 'system';
    const rawStatus = attributes['otel.status_code'] ?? attributes.status ?? attributes.executionStatus ?? attributes.execution_status;
    const status = typeof rawStatus === 'string' ? rawStatus.toLowerCase() : '';
    const failed = ['error', 'failed', 'timeout', 'timed_out', 'interrupted', 'status_code_error'].includes(status)
      || attributes['otel.status_code'] === 2;
    const output = brief(attributes.output ?? attributes['output.value'] ?? attributes.content);
    const error = brief(attributes['exception.message'] ?? attributes.errorMessage ?? attributes.error ?? attributes['otel.status_message']);
    return {
      step: index + 1, spanId: span.spanId, title: span.name.slice(0, 240), module,
      inputContext: brief(attributes.query ?? attributes.input ?? attributes['input.value'] ?? attributes.arguments),
      agentOutput: module === 'action' ? '' : output,
      environmentResponse: module === 'action' ? error || output : error,
      ...(failed && { errorType: module === 'action' ? 'TOOL_EXECUTION_ERROR' : 'RECORDED_SPAN_ERROR',
        errorEvidence: error || output || 'Recorded status: ' + String(rawStatus ?? 2) }),
    };
  });
  return { executionId, traceId: trace.traceId, revision: trace.revision, totalSteps: spans.length, steps, skill: identifySkill(selector.spanId ? spans : spans.filter(span => span.spanId === trace.rootSpanId || !span.parentSpanId)),
    faults: faults.slice(0, 20).map(fault => ({ ...fault, summary: fault.summary?.slice(0, 1000) ?? null, timeline: fault.timeline.slice(0, 5) })) };
}

function finding(id: string, severity: DebugSeverity, summary: string, quote: string, guidance: string, step: EvidenceStep, hypothesis: boolean): DebugFinding {
  return {
    id, severity, summary, evidence: quote, correctionGuidance: guidance,
    supplementalEvidence: [{
      summary, severity, facts: [quote], mechanism: hypothesis ? 'Model interpretation of this recorded step.' : 'The indexed span reports an execution error.',
      faultChain: [], correctionGuidance: guidance,
      anchors: [{ traceStepIndex: step.step, traceNodeLabel: step.title, spanId: step.spanId }],
      details: { source: hypothesis ? 'model-hypothesis' : 'recorded-status', spanId: step.spanId },
    }],
  };
}

const readText = (value: unknown, max: number) => typeof value === 'string' && value.trim() && value.length <= max;
const errorResult = () => diagnosisError('AGENT_DEBUG_MODEL_RESULT_INVALID', 'upstream-failure', 'The model returned invalid or ungrounded Agent Debug findings.');
const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const severityValues = ['low', 'medium', 'high'];

export function parseModelFindings(raw: string, evidence: ArchivedDebugEvidence): DebugFinding[] {
  let decoded: unknown;
  try { decoded = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { throw errorResult(); }
  if (!isObject(decoded) || !Array.isArray(decoded.findings) || decoded.findings.length > 12) throw errorResult();
  const observed = new Map(evidence.steps.map(step => [step.spanId, step]));
  return decoded.findings.map((item, index) => {
    if (!isObject(item) || typeof item.spanId !== 'string' || !readText(item.summary, 1000) ||
        !readText(item.guidance, 1000) || !severityValues.includes(String(item.severity))) throw errorResult();
    const step = observed.get(item.spanId);
    if (!step) throw errorResult();
    const quote = [step.errorEvidence, step.environmentResponse, step.agentOutput, step.inputContext].find(Boolean);
    if (!quote) throw errorResult();
    return finding('model-hypothesis-' + (index + 1), item.severity as DebugSeverity, item.summary as string, quote, item.guidance as string, step, true);
  });
}

export function makeAgentDebugReport(
  evidence: ArchivedDebugEvidence, at: string, durationMs: number,
  model?: { text: string; modelLabel?: string },
): AgentDebugReport {
  const recorded = evidence.steps.filter(step => step.errorType !== undefined);
  const guidance = 'Inspect the failed step and verify its input and prerequisites before retrying.';
  const findings = recorded.map(step => finding('span-error-' + step.spanId, 'high', step.title + ' reported an error.',
    step.errorEvidence!, guidance, step, false));
  const first = recorded[0];
  const rootCause: AgentDebugReport['rootCause'] = first ? {
    criticalModule: first.module, criticalErrorType: first.errorType!, summary: first.title + ' is the earliest recorded failing step.',
    evidence: first.errorEvidence!, correctionGuidance: guidance,
  } : null;
  const detectorFindings = evidence.faults.map((fault, index): DebugFinding => ({
    id: fault.timeline[0]?.eventId ?? 'ras-event-' + index, severity: fault.severity === 'critical' ? 'high' : 'medium',
    summary: fault.faultType + ' was reported by the reliability detector.',
    evidence: fault.summary ?? fault.firstOccurredAt, correctionGuidance: 'Check the recorded detector event and its recovery timeline.',
  }));
  return {
    executionId: evidence.executionId, generatedAt: at, interactionHash: debugDigest(evidence),
    modelLabel: model?.modelLabel,
    ...(evidence.totalSteps > evidence.steps.length && { skippedReason: `Analysed ${evidence.steps.length} of ${evidence.totalSteps} indexed steps.` }),
    rootCause, findings: [...findings, ...(model ? parseModelFindings(model.text, evidence) : [])], detectorFindings,
    issues: recorded.map(step => ({ id: 'span-error-' + step.spanId, module: step.module, step: step.step,
      errorType: step.errorType!, severity: 'high', evidence: step.errorEvidence!, reasoning: 'The source Span records an error status.', spanId: step.spanId })),
    phase1Grid: evidence.steps.map(step => ({ step: step.step, module: step.module, errorDetected: Boolean(step.errorType),
      errorType: step.errorType ?? '', evidence: step.errorEvidence ?? '',
      reasoning: step.errorType ? 'The Span records an error.' : 'The Span has no recorded error status.', spanId: step.spanId })),
    stepRecords: evidence.steps.map(({ step, title, inputContext, agentOutput, environmentResponse, spanId }) => ({ step, title, inputContext, agentOutput, environmentResponse, spanId })),
    stats: { stepCount: evidence.steps.length, candidateWindowCount: recorded.length, issueCount: recorded.length,
      llmCallCount: model ? 1 : 0, durationMs },
  };
}

export function promptEvidence(evidence: ArchivedDebugEvidence) {
  const list: object[] = [];
  let size = 0;
  for (const step of evidence.steps) {
    const sample = { spanId: step.spanId, title: step.title, status: step.errorType,
      input: step.inputContext.slice(0, 280), output: (step.environmentResponse || step.agentOutput).slice(0, 400) };
    size += Buffer.byteLength(JSON.stringify(sample)) + 1;
    if (size > 11_000) break;
    list.push(sample);
  }
  return JSON.stringify(list);
}

export function parseSkillReview(raw: string, evidence: ArchivedDebugEvidence, at: string): SkillsReview {
  let result: unknown;
  try { result = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { throw errorResult(); }
  if (!Array.isArray(result) || result.length > 20) throw errorResult();
  const observed = new Map(evidence.steps.map(step => [step.spanId, step]));
  const keyActionResults = result.map((item, index): SkillsReview['keyActionResults'][number] => {
    if (!isObject(item) || !readText(item.actionContent, 500) || !readText(item.guidance, 750) ||
      !['covered', 'partial', 'missing', 'not_applicable'].includes(String(item.coverage))) throw errorResult();
    const span = typeof item.spanId === 'string' ? observed.get(item.spanId) : undefined;
    const coverage = item.coverage as SkillsReview['keyActionResults'][number]['coverage'];
    if ((coverage === 'covered' || coverage === 'partial') && !span || item.spanId && !span) throw errorResult();
    return { actionId: 'skill-action-' + (index + 1), actionContent: item.actionContent as string, coverage,
      severity: coverage === 'missing' ? 'medium' : 'low', traceComparisonAnalysis: span ? span.title + ' (' + span.spanId + ')' : 'No matching step was identified in the selected evidence.',
      skillImprovementSuggestion: item.guidance as string };
  });
  return { status: 'done', generatedAt: at, keyActionResults, skillSuggestions: [] };
}
