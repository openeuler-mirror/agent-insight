import { createHash } from 'node:crypto';
import type { TraceDiagnosisReport, DebugFinding, DebugSeverity, SkillsReview } from '../interfaces/execution-diagnosis-service';
import type { ExecutionArchiveReliability } from '../../observation/interfaces/execution-archive-service';
import { belongsToJiuwenAgent, isFailedJiuwenSkillLoad, isJiuwenSkillLoader, isJiuwenSkillTool, isJiuwenSpan, matchesJiuwenSkillLoad, type ObservationSpan, type ObservationTraceDetail, type ObservationValue } from '../../observation/interfaces/trace-service';
import type { ObservationExecutionProjection } from '../../observation/interfaces/observation-browser-service';
import type { ArchivedDebugEvidence, EvidenceStep } from '../interfaces/internal/debug-evidence';
import { identifySkill, executionSkillEvidence, jiuwenVersionLoads, type RecordedDiagnosisSkill } from '../interfaces/trace-skill-evidence';
import { diagnosisError } from '../validation/diagnosis-input';
import { recordedWorkflowDelegations, skillFromParentDelegation } from './workflow-delegation';

const maxSteps = 200;
function brief(value: ObservationValue | undefined, max = 1600): string {
  if (value === undefined || value === null) return '';
  return (typeof value === 'string' ? value : JSON.stringify(value)).slice(0, max);
}

export function debugDigest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function orderedSpans(trace: ObservationTraceDetail, spanId?: string, excluded?: ReadonlySet<string>) {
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
        if (included.has(child.spanId) || excluded?.has(child.spanId)) continue;
        included.set(child.spanId, child);
        queue.push(child);
      }
    }
  }
  return [...included.values()].sort((a, b) => a.startTimeUnixNano.length - b.startTimeUnixNano.length ||
    a.startTimeUnixNano.localeCompare(b.startTimeUnixNano) || a.spanId.localeCompare(b.spanId));
}

function failedStep(span: ObservationSpan) {
  const a = span.attributes;
  const status = a['otel.status_code'] ?? a.status ?? a.executionStatus ?? a.execution_status;
  if (status === 2 || (typeof status === 'string' &&
    ['error', 'failed', 'timeout', 'timed_out', 'interrupted', 'status_code_error'].includes(status.toLowerCase()))) return true;
  return isFailedJiuwenSkillLoad(span);
}

export function findDebugEvidence(trace: ObservationTraceDetail, executionId: string, faults: ArchivedDebugEvidence['faults'], projection: ObservationExecutionProjection,
  includeWorkflow = false): ArchivedDebugEvidence {
  const selector = projection.identify(executionId);
  const executions = projection.summarize(trace);
  if (!selector || selector.traceId !== trace.traceId || !executions.some(row => row.executionId === executionId)) {
    throw diagnosisError('TRACE_DIAGNOSIS_EXECUTION_NOT_FOUND', 'not-found', 'Execution not found.');
  }
  if (trace.indexing) throw diagnosisError('TRACE_DIAGNOSIS_TRACE_INDEXING', 'conflict', 'Wait for Trace indexing before running Diagnosis.');
  const spans = orderedSpans(trace, selector.spanId);
  const root = spans.find(span => span.spanId === (selector.spanId ?? trace.rootSpanId));
  const subagents = new Set(executions.flatMap(row => row.isSubagent && row.spanId ? [row.spanId] : []));
  // Keep the whole timeline, but restrict version selection and finding anchors to this execution.
  let owned = root && subagents.size ? orderedSpans(trace, root.spanId, subagents) : spans;
  const jiuwen = root && (isJiuwenSpan(root) || owned.some(isJiuwenSkillLoader));
  let loads: ObservationSpan[] = [];
  if (root && jiuwen) {
    const attached = subagents.size ? undefined : new Set(orderedSpans(trace, root.spanId).map(span => span.spanId));
    const excluded = new Set(subagents);
    const detached: string[] = [];
    for (const span of owned) {
      const loader = isJiuwenSkillLoader(span);
      if (!belongsToJiuwenAgent(span, root, loader && !subagents.size, attached?.has(span.spanId))) excluded.add(span.spanId);
      else if (loader && attached && !attached.has(span.spanId)) detached.push(span.spanId);
    }
    const linked = attached && !excluded.size ? attached
      : new Set(orderedSpans(trace, root.spanId, excluded).map(span => span.spanId));
    // Preserve accepted single-agent loads without a parent chain, including legacy reports.
    for (const id of detached) linked.add(id);
    loads = jiuwenVersionLoads(root, new Map(spans.map(span => [span.spanId, span])), subagents, linked);
    owned = owned.filter(span => linked.has(span.spanId));
  }
  const ownedIds = new Set(owned.map(span => span.spanId));
  const available = spans.slice(0, maxSteps);
  const toStep = (span: ObservationSpan, index: number): EvidenceStep => {
    const attributes = span.attributes;
    const kind = attributes.kind ?? attributes['gen_ai.operation.name'];
    const loader = isJiuwenSkillLoader(span);
    const module = kind === 'tool' || kind === 'execute_tool' || loader ? 'action' : kind === 'llm' || kind === 'chat' ? 'reflection' : 'system';
    const rawStatus = attributes['otel.status_code'] ?? attributes.status ?? attributes.executionStatus ?? attributes.execution_status;
    const failed = failedStep(span);
    const output = brief(attributes.output ?? attributes['output.value'] ?? attributes.content ??
      (includeWorkflow || loader ? attributes['gen_ai.tool.call.result'] : undefined) ??
      (loader ? attributes['gen_ai.tool.output'] : undefined));
    const error = brief(attributes['exception.message'] ?? attributes.errorMessage ?? attributes.error ?? attributes['otel.status_message']);
    return {
      step: index + 1, spanId: span.spanId, title: span.name.slice(0, 240), module,
      ...(!ownedIds.has(span.spanId) && { outsideExecution: true }),
      inputContext: brief(attributes.query ?? attributes.input ?? attributes['input.value'] ?? attributes.arguments ??
        (includeWorkflow || loader ? attributes['gen_ai.tool.call.arguments'] : undefined) ??
        (loader ? attributes['gen_ai.tool.input'] : undefined)),
      agentOutput: module === 'action' ? '' : output,
      environmentResponse: module === 'action' ? error || output : error,
      ...(failed && { errorType: module === 'action' ? 'TOOL_EXECUTION_ERROR' : 'RECORDED_SPAN_ERROR',
        errorEvidence: error || output || 'Recorded status: ' + String(rawStatus ?? 2) }),
    };
  };
  const steps = available.map(toStep);
  let skill: RecordedDiagnosisSkill | undefined;
  const pendingLoad = root?.parentSpanId && isJiuwenSkillLoader(root) && !trace.spans.some(span => span.spanId === root.parentSpanId);
  if (!pendingLoad && root?.attributes['agent_insight.skill.binding_unverified'] !== true) {
    if (root && loads.length) {
      skill = executionSkillEvidence(root, loads)?.skill;
    } else {
      skill = includeWorkflow && selector.spanId && root
        ? identifySkill([root]) ?? skillFromParentDelegation(trace.spans.find(span => span.spanId === root.parentSpanId))
        : identifySkill(selector.spanId ? owned : spans.filter(span =>
          (span.spanId === trace.rootSpanId || !span.parentSpanId) && !isJiuwenSkillLoader(span)));
    }
  }
  // Failed attempts stay visible, but only a matching retry can support this Skill's findings.
  let skillSample: ArchivedDebugEvidence['skillSample'];
  if (skill) {
    const matches = (span: ObservationSpan) => !isJiuwenSkillTool(span) || matchesJiuwenSkillLoad(span, skill);
    for (const [index, span] of available.entries()) {
      if (!matches(span)) steps[index].outsideSkill = true;
    }
    if (jiuwen && spans.length > maxSteps) {
      // Freeze a bounded review sample independently of the diagnostic timeline.
      skillSample = sampleTraceEvidence({ steps: owned.filter(matches).slice(0, maxSteps).map(toStep) });
    }
  }
  const rootSpanId = root?.spanId ?? spans.find(span => !span.parentSpanId)?.spanId;
  const delegations = includeWorkflow && rootSpanId ? recordedWorkflowDelegations(available, subagents, rootSpanId) : undefined;
  return { executionId, traceId: trace.traceId, revision: trace.revision, totalSteps: spans.length, steps, skill,
    ...(skillSample && { skillSample }),
    ...(delegations && { delegations }),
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
const errorResult = () => diagnosisError('TRACE_DIAGNOSIS_MODEL_RESULT_INVALID', 'upstream-failure', 'The model returned invalid or ungrounded Diagnosis findings.');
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

export function checkRecordedTrace(evidence: ArchivedDebugEvidence): NonNullable<TraceDiagnosisReport['phase1Grid']> {
  return evidence.steps.map(step => ({
    step: step.step, module: step.module, errorDetected: Boolean(step.errorType), errorType: step.errorType ?? '',
    evidence: step.errorEvidence ?? '', reasoning: step.errorType ? 'The Span records an error.' : 'The Span has no recorded error status.',
    spanId: step.spanId,
  }));
}

export function makeTraceDiagnosisReport(
  evidence: ArchivedDebugEvidence, at: string, durationMs: number,
  { model, checks = checkRecordedTrace(evidence) }: {
    model?: { findings: readonly DebugFinding[]; modelLabel?: string }; checks?: TraceDiagnosisReport['phase1Grid'];
  } = {},
): TraceDiagnosisReport {
  const recorded = evidence.steps.filter(step => step.errorType !== undefined);
  const guidance = 'Inspect the failed step and verify its input and prerequisites before retrying.';
  const findings = recorded.map(step => finding('span-error-' + step.spanId, 'high', step.title + ' reported an error.',
    step.errorEvidence!, guidance, step, false));
  const first = recorded[0];
  const rootCause: TraceDiagnosisReport['rootCause'] = first ? {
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
    rootCause, findings: [...findings, ...(model?.findings ?? [])], detectorFindings,
    issues: recorded.map(step => ({ id: 'span-error-' + step.spanId, module: step.module, step: step.step,
      errorType: step.errorType!, severity: 'high', evidence: step.errorEvidence!, reasoning: 'The source Span records an error status.', spanId: step.spanId })),
    phase1Grid: checks,
    stepRecords: evidence.steps.map(({ step, title, inputContext, agentOutput, environmentResponse, spanId }) => ({ step, title, inputContext, agentOutput, environmentResponse, spanId })),
    stats: { stepCount: evidence.steps.length, candidateWindowCount: recorded.length, issueCount: recorded.length,
      llmCallCount: model ? 1 : 0, durationMs },
  };
}

export function sampleTraceEvidence(evidence: Pick<ArchivedDebugEvidence, 'steps'>) {
  const list: ReturnType<typeof traceStepSample>[] = [];
  let size = 0;
  for (const step of evidence.steps) {
    const sample = traceStepSample(step);
    size += Buffer.byteLength(JSON.stringify(sample)) + 1;
    if (size > 11_000) break;
    list.push(sample);
  }
  return list;
}

export function traceStepSample(step: EvidenceStep) {
  return { spanId: step.spanId, title: step.title, status: step.errorType,
    input: step.inputContext.slice(0, 280), output: (step.environmentResponse || step.agentOutput).slice(0, 400) };
}

export function promptEvidence(evidence: ArchivedDebugEvidence) {
  return JSON.stringify(sampleTraceEvidence(evidence));
}

export function belongsToReviewedSkill(step: EvidenceStep) {
  return !step.outsideExecution && !step.outsideSkill;
}

export function sampleSkillEvidence(evidence: ArchivedDebugEvidence) {
  return evidence.skillSample ?? sampleTraceEvidence({ steps: evidence.steps.filter(belongsToReviewedSkill) });
}

export function parseSkillReview(raw: string, evidence: ArchivedDebugEvidence, at: string): SkillsReview {
  let decoded: unknown;
  try { decoded = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { throw errorResult(); }
  const report = Array.isArray(decoded) ? { steps: decoded, suggestions: [] } : decoded;
  if (!isObject(report) || !Array.isArray(report.steps) || report.steps.length > 20 ||
      !Array.isArray(report.suggestions) || report.suggestions.length > 8 ||
      (report.summary !== undefined && !readText(report.summary, 1200))) throw errorResult();
  const observed = new Map(sampleSkillEvidence(evidence).map(step => [step.spanId, step]));
  const keyActionResults = report.steps.map((item, index): SkillsReview['keyActionResults'][number] => {
    if (!isObject(item) || !readText(item.actionContent, 500) || !readText(item.guidance, 750) ||
      !['covered', 'partial', 'missing', 'not_applicable'].includes(String(item.coverage))) throw errorResult();
    const span = typeof item.spanId === 'string' ? observed.get(item.spanId) : undefined;
    const coverage = item.coverage as SkillsReview['keyActionResults'][number]['coverage'];
    if ((coverage === 'covered' || coverage === 'partial') && !span || item.spanId && !span) throw errorResult();
    return { actionId: 'skill-action-' + (index + 1), actionContent: item.actionContent as string, coverage,
      severity: coverage === 'missing' ? 'medium' : 'low', traceComparisonAnalysis: span ? span.title + ' (' + span.spanId + ')' : 'No matching step was identified in the selected evidence.',
      skillImprovementSuggestion: item.guidance as string };
  });
  const skillSuggestions = report.suggestions.map((item): SkillsReview['skillSuggestions'][number] => {
    if (!isObject(item) || !readText(item.category, 100) || !readText(item.summary, 500) ||
        !readText(item.improvementSuggestion, 750) || !severityValues.includes(String(item.severity)) ||
        !Array.isArray(item.steps) || item.steps.length === 0 || item.steps.length > 5) throw errorResult();
    const actions = [...new Set(item.steps)].map(number => {
      if (!Number.isInteger(number) || number < 1 || number > keyActionResults.length) throw errorResult();
      return keyActionResults[number - 1];
    });
    if (!actions.some(action => action.coverage === 'partial' || action.coverage === 'missing')) throw errorResult();
    return {
      category: item.category as string,
      severity: item.severity as DebugSeverity,
      summary: item.summary as string,
      evidence: actions.map(action => action.actionContent + ' — ' + action.traceComparisonAnalysis).join('\n'),
      improvementSuggestion: item.improvementSuggestion as string,
    };
  });
  return {
    status: 'done', generatedAt: at, keyActionResults, skillSuggestions,
    ...(typeof report.summary === 'string' && { reasonText: report.summary.trim() }),
  };
}
