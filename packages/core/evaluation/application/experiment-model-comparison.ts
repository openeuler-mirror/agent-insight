import { matchesExperimentTraceAgent } from '../interfaces/experiment-agent-identity';
import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ObservationSpan, ObservationTraceDetail } from '../../observation/interfaces/trace-service';
import { experimentError, maxExperimentCases } from '../validation/experiment-input';
import type { ExperimentModelComparison, ExperimentModelPair, ScoreExperimentCase } from '../interfaces/experiment-service';

const maxTraceCandidates = 1000;
const text = (...values: unknown[]) => {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
};
const skillVersion = (value: unknown) => typeof value === 'number' ? String(value) : text(value);
const output = ({ attributes }: ObservationSpan) =>
  [attributes.finalResult, attributes.output, attributes['output.value'], attributes['agent_insight.framework.output'],
    attributes.role === 'assistant' ? attributes.content : undefined].find(value =>
    value != null && (typeof value !== 'string' || value.trim()));
const model = ({ attributes }: ObservationSpan) =>
  text(attributes['gen_ai.response.model'], attributes['gen_ai.request.model'], attributes.model);

function candidate(trace: ObservationTraceDetail) {
  if (trace.status === 'running' || trace.indexing) return undefined;
  const root = trace.spans.find(span => span.spanId === trace.rootSpanId);
  if (!root || root.parentSpanId) return undefined;
  const attributes = root.attributes;
  const user = trace.spans.find(span => span.attributes.role === 'user');
  const input = text(attributes.query, attributes.input, attributes['input.value'], user?.attributes.content, user?.attributes.input);
  const agent = text(attributes.subagentName, attributes.agentName, attributes['agent.name'], attributes['gen_ai.agent.name'], attributes['service.name']);
  const span = output(root) != null ? root : [...trace.spans].reverse().find(child =>
    (child.attributes.role === 'assistant' || typeof child.attributes['agent_insight.framework.output'] === 'string') && output(child) != null);
  const models = new Set(trace.spans.map(model).filter(Boolean));
  return {
    traceId: trace.traceId, revision: trace.revision, startedAt: trace.startedAt, input, agent,
    framework: text(attributes.framework, attributes['agent_insight.framework'], attributes['agent.framework']),
    platform: text(attributes.platform),
    model: model(root) || (models.size === 1 ? models.values().next().value : undefined),
    skill: text(attributes.skill, attributes['skill.name']),
    version: skillVersion(attributes.skillVersion ?? attributes['skill.version']),
    spanId: span?.spanId,
  };
}

type Candidate = NonNullable<ReturnType<typeof candidate>>;

function candidates(traces: readonly ObservationTraceDetail[]) {
  return traces.flatMap(trace => {
    const item = candidate(trace);
    return item ? [item] : [];
  });
}

function pairModels(selection: ExperimentModelComparison, candidates: Candidate[]) {
  const ordered = candidates.sort((left, right) => right.startedAt.localeCompare(left.startedAt) || right.traceId.localeCompare(left.traceId));
  const byInput = new Map<string, { a?: Candidate; b?: Candidate }>();
  for (const item of ordered) {
    if (!matchesExperimentTraceAgent(selection, item.agent, item.framework, item.platform) || !item.input) continue;
    const side = item.model === selection.modelA ? 'a' : item.model === selection.modelB ? 'b' : undefined;
    if (!side) continue;
    const pair = byInput.get(item.input) ?? {};
    pair[side] ??= item;
    byInput.set(item.input, pair);
  }

  const groups = [...byInput.values()];
  if (!groups.some(group => group.a) || !groups.some(group => group.b)) {
    throw experimentError('EXPERIMENT_COMPARISON_GROUP_EMPTY', 'invalid-input', '两个模型都需要有当前 Agent 的已完成 Trace。');
  }

  const pairs: ExperimentModelPair[] = [];
  const evidence: ScoreExperimentCase[] = [];
  let unmatched = 0;
  for (const [input, { a, b }] of byInput) {
    const id = createHash('sha256').update(input).digest('hex');
    const descriptor = { id, input, traceA: a?.traceId, traceB: b?.traceId };
    if (!a || !b) {
      if (unmatched >= maxExperimentCases / 2) continue;
      unmatched++;
      pairs.push({ ...descriptor, status: 'unpaired' });
    } else if (a.skill !== b.skill || a.version !== b.version || !a.spanId || !b.spanId) {
      if (unmatched >= maxExperimentCases / 2) continue;
      unmatched++;
      const reason = a.skill !== b.skill ? 'skill' : a.version !== b.version ? 'skill_version' : 'output';
      pairs.push({ ...descriptor, status: 'incomparable', reason });
    } else {
      if (evidence.length >= maxExperimentCases) continue;
      const caseA = id + ':a';
      const caseB = id + ':b';
      pairs.push({ ...descriptor, status: 'paired', caseA, caseB });
      evidence.push(
        { caseId: caseA, comparisonCaseId: id, comparisonSide: 'a', traceId: a.traceId, revision: a.revision, spanId: a.spanId },
        { caseId: caseB, comparisonCaseId: id, comparisonSide: 'b', traceId: b.traceId, revision: b.revision, spanId: b.spanId },
      );
    }
    if (evidence.length >= maxExperimentCases && unmatched >= maxExperimentCases / 2) break;
  }
  return { pairs, evidence };
}

export function buildModelComparison(selection: ExperimentModelComparison, traces: readonly ObservationTraceDetail[]) {
  return pairModels(selection, candidates(traces));
}

export interface ExperimentComparisonTraceReader {
  (context: WorkspaceContext, page: { cursor: string; limit: number; ownReceiptsOnly: true }):
    Promise<{ items: readonly ObservationTraceDetail[]; nextCursor?: string }>;
}

export async function findModelComparison(context: WorkspaceContext, selection: ExperimentModelComparison,
  read: ExperimentComparisonTraceReader) {
  const traces: Candidate[] = [];
  let cursor = '';
  let scanned = 0;
  while (scanned < maxTraceCandidates) {
    context.signal?.throwIfAborted();
    const page = await read(context, { cursor, limit: 25, ownReceiptsOnly: true });
    scanned += page.items.length;
    traces.push(...candidates(page.items));
    if (!page.nextCursor) return pairModels(selection, traces);
    if (page.nextCursor === cursor || !page.items.length) break;
    cursor = page.nextCursor;
  }
  throw experimentError('EXPERIMENT_COMPARISON_SCAN_LIMIT', 'payload-too-large', '可比较的历史 Trace 超过扫描上限。');
}
