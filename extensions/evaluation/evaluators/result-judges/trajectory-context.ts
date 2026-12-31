import type { ObservationSpan } from '../../../../packages/core/observation/interfaces/trace-service';
import { asRecord, enclosingAgent, isAgentSpan, isModelSpan, isToolSpan, structuredValue, toolStatus, traceRoot } from '../trace-evidence';

function text(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  return value == null ? '' : JSON.stringify(value)?.trim() ?? '';
}

function firstText(...values: unknown[]): string {
  return values.map(text).find(Boolean) ?? '';
}

function isTool(span: ObservationSpan): boolean {
  return isToolSpan(span) || span.attributes.role === 'tool';
}

function outputOf(span: ObservationSpan): string {
  const a = span.attributes;
  return firstText(a['gen_ai.tool.call.result'], a['gen_ai.tool.output'], a.output, a['output.value'],
    a['agent_insight.framework.output'], a.content, a.finalResult);
}

export interface TraceToolContext {
  content: string;
  toolName: string;
  toolCallId?: string;
  status?: 'success' | 'error';
  interactionIndex: number;
  agentNodeId: string;
}

// A successful send is evidence of what a member reported, not proof that its claim is true.
function deliveredReport(span: ObservationSpan, member: ObservationSpan | undefined, root: ObservationSpan) {
  const a = span.attributes;
  if (!member || member.parentSpanId !== root.spanId || member.attributes['openjiuwen.execution.subject.kind'] !== 'team_member' ||
      a['gen_ai.tool.name'] !== 'send_message' || a['agentteam.message.recipient'] !== 'team-leader' ||
      a['agent_insight.native.trace_id'] !== root.attributes['agent_insight.native.trace_id'] ||
      a['openjiuwen.execution.subject.id'] !== member.attributes['openjiuwen.execution.subject.id'] ||
      toolStatus(span) !== 'completed') return '';
  const args = asRecord(structuredValue(a['gen_ai.tool.call.arguments']));
  const result = asRecord(structuredValue(a['gen_ai.tool.call.result']));
  const receipt = asRecord(result.data);
  if (result.success !== true || receipt.type !== 'message' || receipt.to !== 'team-leader' ||
      !receipt.from || receipt.from !== a['openjiuwen.execution.subject.id'] || args.to !== receipt.to ||
      typeof args.content !== 'string' || !args.content.trim()) return '';
  return JSON.stringify({ from: receipt.from, to: receipt.to, content: args.content });
}

export function traceToolContexts(spans: readonly ObservationSpan[], finalResult: string): TraceToolContext[] {
  const byId = new Map(spans.map(span => [span.spanId, span]));
  const root = traceRoot(spans);
  const rootAgent = root && isAgentSpan(root) ? root.spanId : 'root';
  const scopes = spans.map(span => isAgentSpan(span) ? span.spanId : enclosingAgent(span, byId)?.spanId ?? rootAgent);
  const normalized = (value: string) => value.replace(/\s+/gu, ' ').trim();
  const target = normalized(finalResult);
  const team = root?.attributes['agent_insight.team.coverage'] === 'native' &&
    !!root.attributes['agent_insight.native.trace_id'] && root.attributes['openjiuwen.execution.subject.kind'] === 'team_leader';
  const producers = spans.flatMap((span, index) => {
    if ((team && scopes[index] !== rootAgent) || !target || (!isModelSpan(span) && !isTool(span))) return [];
    const output = normalized(outputOf(span));
    if (!output || !(output.includes(target) || target.includes(output))) return [];
    return [{ span, index, exact: output === target }];
  });
  producers.sort((a, b) => Number(b.exact) - Number(a.exact) ||
    Number(isModelSpan(b.span)) - Number(isModelSpan(a.span)) || b.index - a.index);
  const producer = producers[0];
  const agentNodeId = producer ? scopes[producer.index] : rootAgent;
  const limit = producer?.index ?? spans.length - 1;
  const compaction = spans.reduce((latest, span, index) => index < limit && scopes[index] === agentNodeId &&
    (span.name === 'compaction' || asRecord(span.attributes.interaction).type === 'compaction') ? index : latest, -1);
  return spans.flatMap((span, index) => {
    if (index <= compaction || index > limit || !isTool(span)) return [];
    const content = scopes[index] === agentNodeId ? outputOf(span)
      : team && root ? deliveredReport(span, byId.get(scopes[index]), root) : '';
    if (!content) return [];
    const a = span.attributes;
    const raw = firstText(toolStatus(span), a.toolStatus).toLowerCase();
    const status = /error|fail|cancel/.test(raw) ? 'error' as const
      : /ok|success|complete/.test(raw) ? 'success' as const : undefined;
    return [{ content, status, toolName: firstText(a['gen_ai.tool.name'], a.toolName, span.name),
      toolCallId: firstText(a['gen_ai.tool.call.id'], a.toolCallId) || undefined, interactionIndex: index, agentNodeId: scopes[index] }];
  });
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((item) => {
      if (typeof item === 'string') return item;
      if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        return textOf(obj.text ?? obj.content ?? obj.output ?? obj.result ?? '');
      }
      return '';
    }).filter(Boolean).join('\n');
  }
  if (content && typeof content === 'object') {
    try { return JSON.stringify(content); } catch { return ''; }
  }
  return String(content ?? '');
}

export function traceSystemInstructions(spans: readonly ObservationSpan[]): string[] {
  const instructions = new Set<string>();
  for (const span of spans) {
    const a = span.attributes;
    if (a.role === 'system' || /^(?:system[ ._-]prompt|system)$/i.test(span.name)) {
      const text = firstText(a.content, a.input, a.output, a['system.prompt']);
      if (text) instructions.add(text.slice(0, 8_000));
    }
    const captured = asRecord(a.interaction);
    for (const messages of [a.requestMessages, captured.requestMessages, a['gen_ai.input.messages'],
      [a.responseMessage, captured.responseMessage]]) {
      if (!Array.isArray(messages)) continue;
      for (const message of messages) {
        const entry = asRecord(message);
        if (entry.role !== 'system') continue;
        const text = textOf(entry.content ?? entry.parts).trim();
        if (text) instructions.add(text.slice(0, 8_000));
      }
    }
    if (instructions.size >= 4) break;
  }
  return [...instructions].slice(0, 4);
}
