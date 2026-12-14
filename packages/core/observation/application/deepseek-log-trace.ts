import { createHash } from 'node:crypto';
import type { ObservationSpan } from '../interfaces/trace-service';

const framework = 'deepseek-harness';
const source = 'otlp-log';
const agentName = 'DeepSeek Harness';
const turnKey = 'agent_insight.dsh.turn';
const stepKey = 'agent_insight.dsh.step';
const rootKey = 'agent_insight.dsh.root';
const callKey = 'gen_ai.tool.call.id';

export const deepSeekStructureEvents = [
  'turn/start', 'turn/end', 'step/start', 'step/end', 'user/message', 'assistant/message', 'tool/call', 'tool/result',
] as const;
export const deepSeekStructureAttributes = [
  'agent_insight.framework', 'agent_insight.source', 'task.id', 'agent.name', 'session.parent_id', 'traceUser',
  'event.seq', turnKey, stepKey, rootKey, 'kind', 'role', callKey, 'gen_ai.operation.name', 'gen_ai.tool.name',
] as const;

export const isDeepSeekLog = ({ attributes }: ObservationSpan) =>
  attributes['agent_insight.framework'] === framework && attributes['agent_insight.source'] === source;

function counter(value: unknown) {
  const parsed = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return typeof parsed === 'number' && Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function modelStep({ attributes }: ObservationSpan) {
  const turn = counter(attributes[turnKey]), step = counter(attributes[stepKey]);
  return turn !== undefined && step !== undefined ? `${turn}:${step}` : undefined;
}

function presentOrder(a: ObservationSpan, b: ObservationSpan) {
  const time = BigInt(a.startTimeUnixNano) - BigInt(b.startTimeUnixNano);
  return time < 0n ? -1 : time > 0n ? 1 :
    (counter(a.attributes['event.seq']) ?? Infinity) - (counter(b.attributes['event.seq']) ?? Infinity) ||
    a.spanId.localeCompare(b.spanId);
}

type Pair = { start?: ObservationSpan; end?: ObservationSpan; ambiguous?: boolean };

function recordPair(pairs: Map<string, Pair>, key: string | undefined, side: 'start' | 'end', event: ObservationSpan) {
  if (!key) return;
  const pair = pairs.get(key) ?? {};
  if (pair[side]) pair.ambiguous = true;
  else pair[side] = event;
  pairs.set(key, pair);
}

function matched({ start, end, ambiguous }: Pair) {
  if (ambiguous || !start || !end || BigInt(start.startTimeUnixNano) > BigInt(end.startTimeUnixNano)) return;
  const startSeq = counter(start.attributes['event.seq']), endSeq = counter(end.attributes['event.seq']);
  if (startSeq !== undefined && endSeq !== undefined && startSeq >= endSeq) return;
  return { start, end };
}

export function presentDeepSeekLogTrace(rows: readonly ObservationSpan[], structure?: readonly ObservationSpan[]) {
  const isProjectedRoot = (span: ObservationSpan) => isDeepSeekLog(span) && span.attributes[rootKey] === true;
  const visibleRoot = rows.find(isProjectedRoot);
  const projectedRoot = visibleRoot ?? structure?.find(isProjectedRoot);
  if (projectedRoot) {
    return { rootSpanId: projectedRoot.spanId, spans: visibleRoot ? rows : [projectedRoot, ...rows], added: 0 };
  }
  const events = [...new Map([...(structure ?? []), ...rows].filter(isDeepSeekLog)
    .map(span => [span.spanId, span])).values()].sort(presentOrder);
  if (!events.length) return;

  const scopedSteps = new Map<string, Pair>();
  const toolCalls = new Map<string, Pair>();
  const modelStarts = new Map<string, string>();
  let legacyStep: Pair = {};
  let input: string | undefined;
  let output: string | undefined;
  for (const event of events) {
    const key = modelStep(event);
    const sequence = counter(event.attributes['event.seq']);
    if (event.attributes.role === 'user' && typeof event.attributes.input === 'string') input ??= event.attributes.input;
    if (event.name === 'turn/start' || event.name === 'turn/end') legacyStep = {};
    if (event.name === 'step/start') {
      recordPair(scopedSteps, key, 'start', event);
      legacyStep = !key && sequence !== undefined ? { start: event } : {};
    }
    if (event.name === 'assistant/message') {
      if (typeof event.attributes.output === 'string') output = event.attributes.output;
      recordPair(scopedSteps, key, 'end', event);
      if (legacyStep.start) {
        if (key || sequence === undefined || legacyStep.end) legacyStep.ambiguous = true;
        else legacyStep.end = event;
      }
    }
    if (event.name === 'step/end') {
      // Older indexed logs have only sequence and time. Use a closed step containing one response.
      const pair = matched(legacyStep);
      const responseSequence = counter(pair?.end.attributes['event.seq']);
      if (pair && !key && sequence !== undefined && responseSequence !== undefined && sequence > responseSequence &&
          counter(pair.start.attributes['event.seq'])! < responseSequence) {
        modelStarts.set(pair.end.spanId, pair.start.startTimeUnixNano);
      }
      legacyStep = {};
    }
    const call = event.attributes[callKey];
    if (typeof call === 'string' && (event.name === 'tool/call' || event.name === 'tool/result')) {
      recordPair(toolCalls, call, event.name === 'tool/call' ? 'start' : 'end', event);
    }
  }
  for (const step of scopedSteps.values()) {
    const pair = matched(step);
    if (pair) modelStarts.set(pair.end.spanId, pair.start.startTimeUnixNano);
  }
  const toolEnds = new Map<string, ObservationSpan>();
  const toolParents = new Map<string, ObservationSpan>();
  for (const call of toolCalls.values()) {
    const pair = matched(call);
    if (!pair) continue;
    const callStep = modelStep(pair.start), resultStep = modelStep(pair.end);
    if (callStep && resultStep && callStep !== resultStep) continue;
    toolEnds.set(pair.start.spanId, pair.end);
    toolParents.set(pair.end.spanId, pair.start);
  }

  const first = events[0];
  const rootId = createHash('sha256').update(first.traceId + ':deepseek-harness:root').digest('hex').slice(0, 16);
  const root: ObservationSpan = {
    traceId: first.traceId, spanId: rootId, name: agentName, startTimeUnixNano: first.startTimeUnixNano,
    endTimeUnixNano: events.at(-1)!.startTimeUnixNano,
    attributes: {
      [rootKey]: true, 'agent_insight.framework': framework, 'agent_insight.source': source,
      'kind': 'agent', 'gen_ai.operation.name': 'invoke_agent', 'agent.name': agentName,
      ...Object.fromEntries(['task.id', 'session.parent_id', 'traceUser'].flatMap(key => {
        const value = first.attributes[key];
        return value === undefined ? [] : [[key, value]];
      })),
      ...(input !== undefined && { input }), ...(output !== undefined && { output }),
    },
  };

  function apply(event: ObservationSpan): ObservationSpan {
    if (!isDeepSeekLog(event)) return event;
    const parentSpanId = event.parentSpanId ?? toolParents.get(event.spanId)?.spanId ?? rootId;
    if (event.name === 'assistant/message') {
      const start = modelStarts.get(event.spanId);
      return { ...event, parentSpanId, startTimeUnixNano: start ?? event.startTimeUnixNano,
        endTimeUnixNano: start === undefined ? undefined : event.startTimeUnixNano };
    }
    if (event.name === 'tool/call') {
      const end = toolEnds.get(event.spanId);
      return { ...event, parentSpanId, endTimeUnixNano: end?.startTimeUnixNano };
    }
    return { ...event, parentSpanId };
  }

  const visible = new Map(rows.map(span => [span.spanId, apply(span)]));
  for (const span of rows) {
    const tool = toolParents.get(span.spanId);
    if (tool && !visible.has(tool.spanId)) visible.set(tool.spanId, apply(tool));
  }
  return { rootSpanId: rootId, spans: [root, ...visible.values()], added: 1 };
}
