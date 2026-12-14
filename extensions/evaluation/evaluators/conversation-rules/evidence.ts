import type { ObservationSpan } from '../../../../packages/core/observation/interfaces/trace-service';
import { asRecord, enclosingAgent, firstText, isModelSpan, isToolSpan, toolIdentity, toolStatus, traceRoot } from '../trace-evidence';

export interface ConversationEvidence {
  input: string;
  output: string;
  messageIndex: number;
  assistantMessageIndex?: number;
  complete?: boolean;
  traceAnchors?: string[];
  tools?: Array<{ name: string; arguments: Record<string, unknown>; result?: unknown; status?: string }>;
  skill?: string;
  skills?: string[];
  loadedSkills?: string[];
  skillsComplete?: boolean;
  state?: string;
}

export function replayConversation(spans: readonly ObservationSpan[]): ConversationEvidence[] {
  const root = traceRoot(spans);
  if (!root) return [];
  const byId = new Map(spans.map(span => [span.spanId, span]));
  const owns = (span: ObservationSpan) => {
    const owner = enclosingAgent(span, byId);
    return !owner || owner === root;
  };
  const rootSpans = spans.filter(span => span !== root && owns(span));
  const hasUserSpans = rootSpans.some(span => span.attributes.role === 'user' || span.attributes.role === 'opencode');
  const turns: ConversationEvidence[] = [];
  let current: ConversationEvidence | undefined;
  let lastOutput: ObservationSpan | undefined;
  let invalidTools = false;

  function start(input: string, index: number, anchor: string) {
    lastOutput = undefined;
    invalidTools = false;
    current = { input, messageIndex: index, output: '', complete: false, traceAnchors: [anchor] };
    turns.push(current);
  }

  if (!hasUserSpans) {
    const request = firstText(root.attributes.input, root.attributes['input.value'], root.attributes.query);
    if (request) start(request, 0, root.spanId);
  }
  for (const [index, span] of rootSpans.entries()) {
    const attrs = span.attributes;
    if (attrs.role === 'user' || attrs.role === 'opencode') {
      const input = firstText(attrs.content, attrs.input, attrs['input.value']);
      if (input) start(input, index + 1, span.spanId);
      continue;
    }
    if (isModelSpan(span)) {
      const inferredInput = firstText(attrs.input, attrs['gen_ai.input.message']);
      if (!hasUserSpans && inferredInput && inferredInput !== current?.input) start(inferredInput, index + 1, span.spanId);
      if (!current) continue;
      const output = firstText(attrs.content, attrs.output, attrs['output.value'], attrs.result);
      const evaluation = asRecord(asRecord(attrs.interaction).metadata).evaluation;
      current.skill = firstText(attrs.skill, asRecord(evaluation).skill) ?? current.skill;
      current.state = firstText(attrs.state, asRecord(evaluation).state) ?? current.state;
      if (!invalidTools) current.tools ??= [];
      current.loadedSkills ??= [];
      current.skillsComplete ??= true;
      current.complete = Boolean(output && span.endTimeUnixNano && attrs['otel.status_code'] !== 'ERROR');
      if (output) {
        current.output = output;
        current.assistantMessageIndex = index + 1;
        current.traceAnchors?.push(span.spanId);
        lastOutput = span;
      }
      continue;
    }
    if (!current || !isToolSpan(span)) continue;
    if (!invalidTools) current.tools ??= [];
    const { name, args, isSkill, skillName } = toolIdentity(span);
    const status = toolStatus(span);
    if (args === undefined || typeof args !== 'object' || args === null || Array.isArray(args)) {
      invalidTools = true;
      current.tools = undefined;
    } else {
      current.tools?.push({ name, arguments: asRecord(args), status, result: attrs['gen_ai.tool.call.result'] ?? attrs.output });
    }
    if (isSkill) {
      if (!skillName || !status || ['running', 'pending'].includes(status.toLowerCase())) current.skillsComplete = false;
      if (skillName && ['completed', 'success', 'succeeded', 'done', 'ok'].includes(status?.toLowerCase() ?? '')) {
        current.loadedSkills ??= [];
        if (!current.loadedSkills.includes(skillName)) current.loadedSkills.push(skillName);
        current.skills = current.loadedSkills;
      }
    }
    if (span.parentSpanId === lastOutput?.spanId) current.complete = false;
    current.traceAnchors?.push(span.spanId);
  }
  if (current && turns.length === 1 && current.assistantMessageIndex === undefined && !current.tools?.length) {
    const output = firstText(root.attributes.output, root.attributes['output.value'], root.attributes.finalResult);
    if (output && root.endTimeUnixNano && root.attributes['otel.status_code'] !== 'ERROR') {
      current.output = output;
      current.complete = true;
    }
  }
  return turns;
}
