import { encodeOpenCodeRun, type OpenCodeRun } from './otlp';

type Message = OpenCodeRun['interactions'][number];
type Part = NonNullable<Message['parts']>[number] & { partID?: string; messageID: string; tokens?: Message['usage']; reason?: string };
export interface OpenCodeRuntimeEvents {
  sessionId: string;
  startedAt: number;
  endedAt: number;
  events: readonly { type: string; sessionID: string; part: Part }[];
}
export interface OpenCodeModelCall {
  startedAt: number;
  endedAt: number;
  messages: readonly { role: string; content?: unknown }[];
  usage?: { inputTokens?: number; outputTokens?: number; reasoningTokens?: number; finishReason?: string };
}

function content(value: unknown) {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

// CLI v2 can emit just a final text part, without step_start or step_finish.
// Join by message ID first, then use the corresponding provider call for missing usage.
export function encodeRuntimeTrace(run: OpenCodeRuntimeEvents, calls: readonly OpenCodeModelCall[], model: string,
  agent: string, metadata: Record<string, string>) {
  const groups = new Map<string, Part[]>();
  for (const event of run.events) {
    if (event.sessionID !== run.sessionId || !event.part?.messageID) continue;
    const parts = groups.get(event.part.messageID) ?? [];
    parts.push(event.part);
    groups.set(event.part.messageID, parts);
  }
  const first = calls[0];
  const turnId = groups.keys().next().value;
  if (!first || !turnId) return;
  const interactions: Message[] = first.messages.filter(m => m.role === 'system' || m.role === 'user')
    .map(m => ({ role: m.role, content: content(m.content), timeInfo: { created: first.startedAt } }));
  let index = 0;
  for (const [messageID, raw] of groups) {
    const call = calls[index++];
    const finish = raw.find(p => p.type === 'step-finish');
    const parts = raw.filter(p => p.type === 'text' || p.type === 'tool' || p.type === 'reasoning').map(p =>
      p.type === 'tool' && p.partID ? { ...p, callID: p.callID ?? p.id, id: p.partID } : p);
    const text = parts.filter(p => p.type === 'text').map(p => p.text).join('');
    const tools = parts.filter(p => p.type === 'tool').map(p => ({
      id: p.callID ?? p.id, type: 'function', function: { name: p.tool, arguments: content(p.state?.input) },
    }));
    const usage = finish?.tokens ?? (call?.usage && {
      input: call.usage.inputTokens, output: call.usage.outputTokens, reasoning: call.usage.reasoningTokens,
    });
    const created = call?.startedAt ?? parts[0]?.time?.start ?? run.startedAt;
    const completed = Math.max(call?.endedAt ?? created, ...parts.map(p => p.state?.time?.end ?? p.time?.end ?? created));
    interactions.push({ role: 'assistant', agent, messageID, modelID: model, providerID: 'platform', parts,
      content: text || content(tools), timeInfo: { created, completed }, usage, finish: finish?.reason ?? call?.usage?.finishReason,
      inputMessages: call?.messages, outputMessages: [{ role: 'assistant', content: text, ...(tools.length && { tool_calls: tools }) }] });
  }
  const packet = encodeOpenCodeRun({ sessionId: run.sessionId, turnId, startedAt: run.startedAt,
    endedAt: run.endedAt, status: 'success', interactions });
  const root = packet.resourceSpans[0].scopeSpans[0].spans.find(span => !span.parentSpanId)!;
  for (const [key, stringValue] of Object.entries(metadata)) root.attributes.push({ key, value: { stringValue } });
  return Buffer.from(JSON.stringify(packet));
}
