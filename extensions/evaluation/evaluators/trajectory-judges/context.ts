import type { EvaluatorInput } from '../../../../packages/core/evaluation/interfaces/evaluation-service';
import type { ObservationSpan } from '../../../../packages/core/observation/interfaces/trace-service';
import { evidenceText } from '../judge';
import { asRecord, enclosingAgent, firstText, isAgentSpan, isModelSpan, isToolSpan, structuredValue,
  toolIdentity, toolStatus, traceRoot } from '../trace-evidence';
import type { InteractionPart, InteractionUsage, RawInteraction, ToolCall } from './agent-trace';
import type { EvaluatorCaseContext } from './catalog';

import type { EvaluatedSkill } from '../skill-evidence';

export interface FaithfulPresetContext {
  experimentTrace?: { taskId?: string; executionId?: string };
  signal?: AbortSignal;
  retry?: EvaluatorInput['retry'];
  evaluatedSkills?: readonly EvaluatedSkill[];
  scoringComplete?: EvaluatorInput['scoringComplete'];
  referenceTrajectory?: string;
  evaluationFocus?: string;
  caseInput: string;
  actualOutput: string;
  referenceOutput: string;
  interactions: RawInteraction[];
  faultInjectionType?: string;
  evaluatorContext?: EvaluatorCaseContext;
  evaluatorContextError?: string;
}

function timestamp(value: string | undefined) {
  return value && /^\d+$/u.test(value) ? Number(BigInt(value) / 1_000_000n) : undefined;
}

function timeInfo(span: ObservationSpan) {
  return { created: timestamp(span.startTimeUnixNano), completed: timestamp(span.endTimeUnixNano) };
}

function count(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function usage(span: ObservationSpan): InteractionUsage | undefined {
  const attrs = span.attributes;
  const read = count(attrs['gen_ai.usage.cache_read.input_tokens']);
  const write = count(attrs['gen_ai.usage.cache_creation.input_tokens']);
  const input = count(attrs['gen_ai.usage.input_tokens']);
  const output = count(attrs['gen_ai.usage.output_tokens']);
  const reasoning = count(attrs['gen_ai.usage.reasoning.output_tokens']);
  const total = count(attrs['gen_ai.usage.total_tokens']);
  if ([read, write, input, output, reasoning, total].every(value => value === undefined)) return undefined;
  return { input: input === undefined ? undefined : Math.max(0, input - (read ?? 0) - (write ?? 0)),
    output: output === undefined ? undefined : Math.max(0, output - (reasoning ?? 0)), reasoning,
    cache: { read, write }, total: total ?? (input ?? 0) + (output ?? 0) };
}

function toolCall(span: ObservationSpan): ToolCall {
  const attrs = span.attributes;
  const { name, args, skillName } = toolIdentity(span);
  return {
    id: firstText(attrs['gen_ai.tool.call.id']) ?? span.spanId,
    function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) },
    state: toolStatus(span),
    output: attrs['gen_ai.tool.call.result'] ?? attrs.output ?? attrs.content,
    error: firstText(attrs['error.message'], attrs['otel.status_description']),
    exit_code: count(attrs['process.exit.code'] ?? attrs.exit_code),
    timing: { started_at: timestamp(span.startTimeUnixNano), completed_at: timestamp(span.endTimeUnixNano) },
    ...(skillName && { skill: { name: skillName } }),
  };
}

function modelAncestor(span: ObservationSpan, all: ReadonlyMap<string, ObservationSpan>) {
  let parent = span.parentSpanId;
  const visited = new Set([span.spanId]);
  while (parent && !visited.has(parent)) {
    visited.add(parent);
    const ancestor = all.get(parent);
    if (!ancestor || isAgentSpan(ancestor)) break;
    if (isModelSpan(ancestor)) return ancestor.spanId;
    parent = ancestor.parentSpanId;
  }
}

function session(span: ObservationSpan) {
  return firstText(span.attributes.subagentSessionId, span.attributes['task.id']) ?? span.spanId;
}

// Jiuwen reports model replies as OTel message parts. Never stringify reasoning or tool calls as an answer.
function assistantText(value: unknown): string | undefined {
  const messages = structuredValue(value);
  if (!Array.isArray(messages)) return;
  const message = asRecord(messages.at(-1));
  if (message.role !== 'assistant' || !Array.isArray(message.parts)) return;
  const text = message.parts.map(asRecord)
    .filter(part => part.type === 'text' && typeof part.content === 'string')
    .map(part => part.content).join('');
  return firstText(text);
}

function spanInteractions(spans: readonly ObservationSpan[], includeRootQuery: boolean, legacyPointTimings: boolean): RawInteraction[] {
  const root = traceRoot(spans);
  if (!root) return [];
  const spansById = new Map(spans.map(span => [span.spanId, span]));
  const toolsByModel = new Map<string, ObservationSpan[]>();
  const tools = new Map(spans.filter(isToolSpan).map(span => [span.spanId, modelAncestor(span, spansById)]));
  const children = new Map(spans.filter(span => span !== root && span.parentSpanId && isAgentSpan(span))
    .map(span => [span.parentSpanId!, session(span)]));
  for (const span of spans) {
    const modelId = tools.get(span.spanId);
    if (modelId) {
      const calls = toolsByModel.get(modelId) ?? [];
      calls.push(span);
      toolsByModel.set(modelId, calls);
    }
  }
  const agent = firstText(root.attributes['gen_ai.agent.name'], root.attributes['agent.name'], root.attributes.agentName);
  const hasRootUser = spans.some(span => span !== root && ['user', 'opencode'].includes(String(span.attributes.role)) &&
    (!enclosingAgent(span, spansById) || enclosingAgent(span, spansById) === root));
  const interactions: RawInteraction[] = [];
  let lastRootUser: string | undefined;
  const addRootUser = (content: string | undefined, span: ObservationSpan) => {
    if (!content || content === lastRootUser) return;
    lastRootUser = content;
    interactions.push({ role: 'user', agent, content, timeInfo: timeInfo(span) });
  };
  // Ordinary experiments compare recorded turns. A task description is not a user turn.
  if (includeRootQuery && !hasRootUser) addRootUser(firstText(root.attributes.input, root.attributes['input.value'], root.attributes.query), root);

  for (const span of spans) {
    const attrs = span.attributes;
    const role = firstText(attrs.role);
    if (span === root || isAgentSpan(span) || role === 'system') continue;
    const owner = enclosingAgent(span, spansById);
    const scope = owner && owner !== root ? { subagent_session_id: session(owner),
      subagent_name: firstText(owner.attributes.subagentName, owner.attributes['agent.name'], owner.attributes['gen_ai.agent.name']) } : {};
    const time = timeInfo(span);
    // master projected imported session interactions as point events when the end was missing.
    if (legacyPointTimings && root.attributes.sourceKind === 'import' && attrs.interaction !== undefined) {
      time.completed ??= time.created;
    }
    if (role === 'user' || role === 'opencode') {
      interactions.push({ ...scope, role: 'user', trace_kind: 'user', agent, content: firstText(attrs.content, attrs.input), timeInfo: time });
      continue;
    }
    const attachTools = (calls: readonly ObservationSpan[]) => {
      const items = calls.map(toolCall);
      const parts: InteractionPart[] = calls.flatMap((call, index) => {
        const child = children.get(call.spanId) ?? firstText(call.attributes['agent.insight.tool.child.session.id']);
        return child ? [{ type: 'tool', callID: items[index].id, state: { sessionID: child } }] : [];
      });
      return { tool_calls: items, ...(parts.length && { parts }) };
    };
    if (isModelSpan(span)) {
      if (!hasRootUser && !scope.subagent_session_id) addRootUser(firstText(attrs.input, attrs['gen_ai.input.message']), span);
      interactions.push({ ...scope, ...attachTools(toolsByModel.get(span.spanId) ?? []), role: scope.subagent_session_id ? 'subagent' : 'assistant',
        trace_kind: 'llm', agent, content: firstText(attrs.content, attrs.output, attrs['output.value'])
          ?? assistantText(attrs['gen_ai.output.messages']),
        model: firstText(attrs['gen_ai.request.model'], attrs.model), usage: usage(span), timeInfo: time,
        status: attrs['otel.status_code'] === 'ERROR' ? 'error' : undefined,
        error_summary: firstText(attrs['otel.status_description'], attrs['error.message']) });
    } else if (isToolSpan(span) && !tools.get(span.spanId)) {
      interactions.push({ ...scope, ...attachTools([span]), role: 'trace', agent, timeInfo: time });
    }
  }
  return interactions;
}

export function trajectoryContext(input: EvaluatorInput, spans: readonly ObservationSpan[], legacyPointTimings = false): FaithfulPresetContext {
  const root = traceRoot(spans);
  const ordinary = input.source === 'ordinary_experiment';
  const interactions = spanInteractions(spans, !ordinary, legacyPointTimings);
  return {
    ...(ordinary && { experimentTrace: {
      taskId: firstText(root?.attributes['task.id'], root?.attributes.taskId),
      executionId: firstText(root?.attributes.executionId) ?? root?.traceId,
    } }),
    scoringComplete: input.scoringComplete, retry: input.retry, caseInput: input.taskInput ?? interactions.find(item => item.role === 'user')?.content ?? '',
    actualOutput: evidenceText(input.output ?? root?.attributes.output ?? root?.attributes.finalResult),
    referenceOutput: evidenceText(input.reference),
    faultInjectionType: input.faultInjectionType ?? firstText(root?.attributes.faultInjectionType, root?.attributes['fault.type']),
    ...(input.caseContext && { evaluatorContext: { schemaVersion: 1 as const,
      availableTools: [...input.caseContext.availableTools], availableSkills: [...input.caseContext.availableSkills ?? []] } }),
    referenceTrajectory: input.referenceTrajectory, evaluationFocus: input.evaluationFocus,
    interactions,
  };
}
