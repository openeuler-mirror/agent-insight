import type { PortableTraceSession, TraceBundleV1 } from './portable-trace';
import type { RawInteraction } from './trace-display/agent-trace';
import { normalizeLangfuseRequestMessages } from './trace-display/request-messages';
import { stringifyClaudeContent } from './trace-display/interaction-content';
import { splitToolOutput, type TraceEvent, type TraceSourceRef } from './presentation';

export type SignalLocation = 'model' | 'call' | 'result' | 'step';
type SignalLocations = Record<string, SignalLocation | null>;
type NodeView = { step_index: number; error?: boolean; text?: string; signals?: string[]; signal_locations?: SignalLocations };
type Interaction = Partial<RawInteraction> & {
  spanId?: string;
  content_blocks?: unknown;
  reasoning_content?: string;
  reasoning?: string;
  thinking?: string;
  responseMessage?: Interaction & { text?: string };
  toolCalls?: RawInteraction['tool_calls'];
  tool_call_id?: string;
  traceReconstruction?: unknown;
};

export type PortraitKind = 'system' | 'llm' | 'tool' | 'user' | 'skill' | 'other';

export interface PortraitStep {
  step: number;
  kind: PortraitKind;
  weight: number;
  tokenKind: 'recorded' | 'allocated' | 'estimated';
  signals: string[];
  signalLocations?: SignalLocations;
  error: boolean;
  conclusion: boolean;
  tool?: string;
  response?: 'body' | 'reasoning' | 'unavailable';
  body?: string;
  reasoning?: string;
  hasModelInput?: boolean;
  preview?: {
    model?: { response: NonNullable<PortraitStep['response']>; weight: number; body?: string; reasoning?: string };
    callId?: string;
    call?: number;
    arguments?: string;
    error?: string;
    result?: { weight: number; empty: boolean; text?: string };
  };
}
export interface PortraitContext {
  id: string;
  beforeStep: number | null;
  kind: 'system' | 'user';
  content: string;
  agent?: string;
  executionId?: string;
  weight: number;
}
export interface TracePortrait {
  llmCalls: number;
  llmEstimated: boolean;
  toolCalls: number;
  toolErrors: number;
  userInteractions: number;
  signalCount: number | null;
  signalSteps: number;
  totalTokens: number | null;
  tokensPartial: boolean;
  durationSeconds: number | null;
  signalNames?: Record<string, string>;
  steps: PortraitStep[];
  context: PortraitContext[];
}

function tokenNumber(value?: number | null): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function usageTokens(usage?: Interaction['usage']): number | undefined {
  if (tokenNumber(usage?.total)) return usage.total;
  const parts = [usage?.input, usage?.output, usage?.reasoning].filter(tokenNumber);
  if (parts.length) return parts.reduce((sum, value) => sum + value, 0);
}

function capturedUser(raw?: Interaction) {
  return raw && !raw.trace_synthetic && !raw.traceReconstruction &&
    (raw.trace_kind === 'user' || ['user', 'human'].includes(raw.role?.trim().toLowerCase() ?? ''));
}

function interactionView(raw?: Interaction): Interaction | undefined {
  if (!raw) return undefined;
  const view = { ...raw.responseMessage, ...raw };
  return {
    ...view,
    content: view.content || raw.responseMessage?.text,
    reasoning_content: view.reasoning_content || view.reasoning || view.thinking,
    tool_calls: view.tool_calls?.length ? view.tool_calls : view.toolCalls ?? view.tool_calls,
  };
}

export function readTraceSource(session: PortableTraceSession | null | undefined, ref: TraceSourceRef): {
  interaction?: Interaction; span?: NonNullable<PortableTraceSession['langfuseTraceNodes']>[number];
} {
  if (ref.interactionIndex !== undefined) {
    const interaction = session?.interactions[ref.interactionIndex] as Interaction | undefined;
    const spanId = ref.spanId ?? interaction?.spanId;
    const span = session?.langfuseTraceNodes?.find(node => node.spanId === spanId);
    if (!interaction || interaction.requestMessages?.length || span?.kind !== 'llm') return { interaction, span };
    const requestMessages = normalizeLangfuseRequestMessages(span.input);
    return { span, interaction: requestMessages.length ? { ...interaction, requestMessages } : interaction };
  }
  const span = session?.langfuseTraceNodes?.find(item => item.spanId === ref.spanId);
  const interaction = ref.spanId ? session?.interactions.find(item => item !== null && typeof item === 'object' && 'spanId' in item && item.spanId === ref.spanId) as Interaction | undefined : undefined;
  if (interaction) return {interaction,span};
  if (span?.kind !== 'llm') return { span };
  return { span, interaction: { role: 'assistant', spanId: span.spanId, model: span.model,
    requestMessages: normalizeLangfuseRequestMessages(span.input),
    usage: { total: span.usage?.totalTokens, input: span.usage?.inputTokens, output: span.usage?.outputTokens },
  } satisfies Interaction };
}

function originalMetrics(bundle: TraceBundleV1, sources: Map<string, Interaction[]>) {
  const root = bundle.executions.find(node => node.execution.id === bundle.rootExecutionId) ?? bundle.executions[0];
  const traceTokens = tokenNumber(root?.execution.tokens) ? root.execution.tokens : null;
  let userInteractions = 0;
  let totalTokens: number | null = null;
  let tokensPartial = false;
  for (const { execution } of bundle.executions) {
    const interactions = sources.get(execution.id) ?? [];
    userInteractions += interactions.filter(capturedUser).length;
    if (traceTokens !== null) continue;
    if (tokenNumber(execution.tokens)) {
      totalTokens = (totalTokens ?? 0) + execution.tokens;
      continue;
    }
    const turns = interactions.filter(item => item?.role?.toLowerCase() === 'assistant');
    const usage = turns.map(item => item.usage?.estimated ? undefined : usageTokens(item.usage)).filter(tokenNumber);
    if (usage.length) totalTokens = (totalTokens ?? 0) + usage.reduce((sum, value) => sum + value, 0);
    if (usage.length !== turns.length || usage.length === 0 || (execution.llmCallCount ?? 0) > usage.length) {
      tokensPartial = true;
    }
  }
  const start = Date.parse(root?.session?.startTime ?? '');
  const end = Date.parse(root?.session?.endTime ?? '');
  const durationSeconds = Number.isFinite(start) && end >= start ? (end - start) / 1000 :
    tokenNumber(root?.execution.latency) ? root.execution.latency / 1000 : null;
  return { userInteractions, totalTokens: traceTokens ?? totalTokens, tokensPartial, durationSeconds };
}

function textWeight(text: string) {
  const wide = text.match(/[^\x00-\x7F]/gu)?.length ?? 0;
  return Math.max(1, Math.ceil((text.length - wide) / 4 + wide / 2));
}

function promptRole(role?: string) {
  return role === 'system' || role === 'developer';
}

function portraitContext(bundle: TraceBundleV1, events: TraceEvent[], sources: Map<string, Interaction[]>): PortraitContext[] {
  const placements = new Map<string, Map<number, number>>();
  for (const event of events) {
    for (const { executionId, interactionIndex: originalIndex, spanId } of event.meta?.source_refs ?? []) {
      const nativeIndex = spanId ? sources.get(executionId)?.findIndex(raw => raw.spanId === spanId) : undefined;
      const interactionIndex = originalIndex ?? (nativeIndex !== undefined && nativeIndex >= 0 ? nativeIndex : undefined);
      if (interactionIndex === undefined) continue;
      const byIndex = placements.get(executionId) ?? new Map<number, number>();
      if (!byIndex.has(interactionIndex)) byIndex.set(interactionIndex, event.step_index);
      placements.set(executionId, byIndex);
    }
  }
  const context: PortraitContext[] = [];
  const prompts = new Set<string>();
  const ordered = [...bundle.executions].sort((a, b) =>
    Number(b.execution.id === bundle.rootExecutionId) - Number(a.execution.id === bundle.rootExecutionId));
  const firstStepsAfter = new Map<string, number | null>();
  let firstStep: number | null = null;
  for (const { execution } of [...ordered].reverse()) {
    firstStepsAfter.set(execution.id, firstStep);
    const first = placements.get(execution.id)?.values().next().value;
    if (first !== undefined) firstStep = first;
  }
  for (const { execution, session } of ordered) {
    const interactions = sources.get(execution.id) ?? [];
    const byIndex = placements.get(execution.id);
    const following = [...(byIndex?.entries() ?? [])].sort(([a], [b]) => a - b);
    const nextExecutionStep = firstStepsAfter.get(execution.id) ?? null;
    const native = new Map(session?.langfuseTraceNodes?.filter(node => node.kind === 'llm').map(node => [node.spanId, node]));
    let next = 0;
    for (const [index, raw] of interactions.entries()) {
      if (!raw || typeof raw !== 'object') continue;
      while (next < following.length && following[next][0] < index) next++;
      const beforeStep = following[next]?.[1] ?? nextExecutionStep;
      const role = raw.role?.trim().toLowerCase();
      const owner = raw.subagent_session_id || execution.agentSessionId || execution.id;
      const agent = raw.subagent_name || raw.agent || execution.subagentName || execution.agentName || undefined;
      function add(kind: PortraitContext['kind'], content: string, slot: number, represented = false) {
        if (!content) return;
        if (kind === 'system') {
          const key = JSON.stringify([owner, content.replace(/\s+/g, ' ')]);
          if (prompts.has(key)) return;
          prompts.add(key);
        }
        if (!represented) context.push({ id: JSON.stringify([execution.id, index, slot]), beforeStep, kind, content, agent, executionId: execution.id, weight: textWeight(content) });
      }
      if (promptRole(role)) add('system', stringifyClaudeContent(raw.content).trim(), -1, byIndex?.has(index));
      if (capturedUser(raw) && !byIndex?.has(index)) add('user', stringifyClaudeContent(raw.content ?? raw.parts).trim(), -1);
      const messages = raw.requestMessages?.length ? raw.requestMessages :
        raw.spanId ? normalizeLangfuseRequestMessages(native.get(raw.spanId)?.input) : [];
      for (const [slot, message] of messages.entries()) {
        if (!promptRole(message.role?.trim().toLowerCase())) continue;
        const content = stringifyClaudeContent(message.content).trim();
        if (!/^…\[省略 \d+ 条历史消息\]$/.test(content)) add('system', content, slot);
      }
    }
  }
  const sessions = new Map(bundle.executions.map(node => [node.execution.id, node.session]));
  for (const event of events) {
    const ref = event.meta?.source_refs?.[0];
    if (!ref?.spanId || ref.messageIndex !== undefined) continue;
    const { interaction } = readTraceSource(sessions.get(ref.executionId), ref);
    for (const [index, message] of (interaction?.requestMessages ?? []).entries()) {
      const content = promptRole(message.role) ? stringifyClaudeContent(message.content).trim() : '';
      if (!content || /^…\[省略 \d+ 条历史消息\]$/.test(content)) continue;
      const key = JSON.stringify([ref.executionId, content.replace(/\s+/g, ' ')]);
      if (prompts.has(key)) continue;
      prompts.add(key);
      context.push({ id: JSON.stringify([ref.executionId, ref.spanId, index]), beforeStep: event.step_index,
        kind: 'system', content, executionId: ref.executionId, weight: textWeight(content) });
    }
  }
  return context;
}

function modelResponse(event: TraceEvent, raw?: Interaction): Pick<PortraitStep, 'response' | 'body' | 'reasoning'> {
  const structured = [raw?.content_blocks, raw?.content, raw?.parts].find(value =>
    Array.isArray(value) && value.some(part => part && typeof part === 'object' &&
      ['text', 'output_text', 'reasoning', 'thinking', 'redacted_thinking'].includes(part.type)),
  );
  const parts = Array.isArray(structured) ? structured : undefined;
  const capturedReasoning = raw?.reasoning_content?.trim() || stringifyClaudeContent(
    parts?.filter(part => part && ['reasoning', 'thinking'].includes(part.type)).map(part => part.text ?? part.thinking),
  ).trim();
  const structuredBody = stringifyClaudeContent(parts?.filter(part => part && ['text', 'output_text'].includes(part.type))).trim();
  const plainBody = stringifyClaudeContent(raw?.content).trim();
  const recordedBody = structuredBody || ((!parts || parts === raw?.parts) && plainBody !== capturedReasoning ? plainBody : '');
  const output = event.output?.trim();
  const belief = event.belief?.trim();
  const body = output || recordedBody;
  const reasoning = capturedReasoning || (!parts && belief !== body ? belief : undefined);
  return {
    response: body ? 'body' : reasoning || parts?.some(part => part?.type === 'redacted_thinking') ? 'reasoning' : 'unavailable',
    body: body && body !== (output || belief) ? body : undefined,
    reasoning,
  };
}

function toolPreview(event: TraceEvent, raw: Interaction | undefined, model: boolean, standalone: boolean): PortraitStep['preview'] {
  if (standalone) {
    const text = event.output || event.belief;
    return { callId: raw?.tool_call_id || event.meta?.call_id || undefined,
      result: { weight: textWeight(text || event.error || ''), empty: false, text } };
  }
  const { command, result: normalized } = splitToolOutput(event);
  const toolRef = event.meta?.source_refs?.[0]?.toolCallIndex;
  const rawCall = toolRef !== undefined ? raw?.tool_calls?.[toolRef] : undefined;
  const toolPart = rawCall?.id ? raw?.parts?.find(part => part.type === 'tool' && part.callID === rawCall.id) : undefined;
  const rawError = rawCall?.error ?? toolPart?.state?.error;
  const error = (typeof rawError === 'string' ? rawError :
    rawError && typeof rawError === 'object' && 'message' in rawError ? stringifyClaudeContent(rawError.message) : '').trim();
  const rawArguments = rawCall?.function?.arguments ?? rawCall?.arguments;
  const args = typeof rawArguments === 'string' ? rawArguments.trim() : rawArguments == null ? '' : JSON.stringify(rawArguments);
  const rawResult = rawCall?.output ?? rawCall?.result;
  const recorded = normalized !== undefined || rawResult != null;
  const result = normalized ?? (typeof rawResult === 'string' ? rawResult.trim() : rawResult == null ? '' : JSON.stringify(rawResult));
  const preview: NonNullable<PortraitStep['preview']> = {
    callId: rawCall?.id || event.meta?.call_id || undefined,
    call: textWeight(command || event.meta?.tool || ''),
    arguments: args && !command.trim().endsWith(args) ? args : undefined,
    error: error && error !== event.error ? error : undefined,
  };
  if (recorded || event.status === 'failure' || event.status === 'success' || event.error) {
    preview.result = { weight: textWeight([result, event.error].filter(Boolean).join('\n')),
      empty: recorded && !result && !event.error, text: normalized === undefined && result ? result : undefined };
  }
  if (model) {
    const modelRaw = raw && !event.belief ? { ...raw, content: undefined } : raw;
    const { response, body, reasoning } = modelResponse({ ...event, output: undefined }, modelRaw);
    if (response && (response !== 'unavailable' || rawCall)) {
      preview.model = { response, body, reasoning, weight: textWeight([body, reasoning, event.belief].filter(Boolean).join('\n')) };
    }
  }
  return preview;
}

export function buildTracePortrait(bundle: TraceBundleV1, events: TraceEvent[], nodes: NodeView[] | null,
  excludedUserInputs: TraceSourceRef[] = []): TracePortrait {
  const views = new Map(nodes?.map(node => [node.step_index, node]));
  const sources = new Map(bundle.executions.map(node => {
    const interactions = (node.session?.interactions ?? []) as Interaction[];
    return [node.execution.id, excludedUserInputs.length ? [...interactions] : interactions];
  }));
  for (const { executionId, interactionIndex } of excludedUserInputs) {
    const source = sources.get(executionId);
    if (!source || interactionIndex === undefined || !source[interactionIndex]) continue;
    source[interactionIndex] = { ...source[interactionIndex], trace_synthetic: true };
  }
  const sessions = new Map(bundle.executions.map(node => [node.execution.id, node.session]));
  const metrics = originalMetrics(bundle, sources);
  const lastModelSteps = new Map<string, { step: number; hasConclusion: boolean }>();
  const modelTurns = new Set<string>();
  const groups = new Map<string, { tokens: number; estimated: boolean; totalWeight: number; steps: PortraitStep[] }>();
  const steps = events.map(event => {
    const node = views.get(event.step_index);
    const ref = event.meta?.source_refs?.[0];
    const raw = ref && interactionView(readTraceSource(sessions.get(ref.executionId), ref).interaction);
    const rawRole = raw?.role?.trim().toLowerCase();
    const role = event.meta?.role?.trim().toLowerCase() ?? rawRole;
    const tool = event.meta?.tool || undefined;
    const key = ref ? JSON.stringify([ref.executionId, ref.interactionIndex ?? ref.spanId]) : String(event.step_index);
    const user = role === 'user' || event.event_type === 'user_input';
    const system = promptRole(role) || event.event_type === 'system_prompt';
    const final = event.event_type.startsWith('final');
    const model = !system && !user && role !== 'tool' && raw?.trace_kind !== 'execute_tool' && raw?.trace_kind !== 'tool' &&
      (role === 'assistant' || role === 'subagent' || role === 'opencode' || Boolean(event.belief) || final);
    const kind: PortraitKind = system ? 'system' : user ? 'user' :
      tool?.toLowerCase() === 'skill' || /^skill(?:[._]|$)/.test(event.event_type) ? 'skill' :
      tool || role === 'tool' ? 'tool' : model ? 'llm' : 'other';
    const response = kind === 'llm' ? modelResponse(event, raw) : {};
    if (user && !capturedUser(raw)) metrics.userInteractions++;
    if (model) {
      modelTurns.add(key);
      lastModelSteps.set(ref?.executionId ?? event.agent_name, {
        step: event.step_index, hasConclusion: response.response === 'body' && !raw?.tool_calls?.length,
      });
    }
    const preview = kind === 'tool' || (kind === 'skill' && tool) ? toolPreview(event, raw, model, role === 'tool') : undefined;
    const item: PortraitStep = {
      step: event.step_index, kind,
      weight: textWeight([event.input, event.belief, event.output, event.error, response.reasoning, response.body]
        .filter((value, index, list) => value && list.indexOf(value) === index).join('\n')),
      tokenKind: 'estimated', signals: node?.signal_locations ? Object.keys(node.signal_locations) : node?.signals ?? [],
      signalLocations: node?.signal_locations,
      error: event.status === 'failure' || Boolean(event.error || node?.error),
      conclusion: (kind === 'llm' && (Boolean(node?.text) || final || Boolean(node?.signals?.includes('completion_claim')))) ||
        (raw?.trace_name === 'Bench submission summary' && preview?.model?.response === 'body'),
      tool: user || system ? undefined : tool,
      hasModelInput: model && Boolean(raw?.requestMessages?.length) || undefined,
      preview,
      ...response,
    };
    const usage = raw?.usage;
    const tokens = usageTokens(usage);
    if (!user && !system && tokens && tokens > 0) {
      const group = groups.get(key) ?? { tokens, estimated: Boolean(usage?.estimated), totalWeight: 0, steps: [] };
      group.totalWeight += item.weight;
      group.steps.push(item);
      groups.set(key, group);
    }
    return item;
  });
  const conclusions = new Set([...lastModelSteps.values()].filter(item => item.hasConclusion).map(item => item.step));
  for (const step of steps) if (conclusions.has(step.step)) step.conclusion = true;
  for (const group of groups.values()) {
    for (const step of group.steps) {
      step.weight = group.tokens * step.weight / group.totalWeight;
      step.tokenKind = group.estimated ? 'estimated' : group.steps.length === 1 ? 'recorded' : 'allocated';
    }
  }
  const counts = bundle.executions.map(node => node.execution.llmCallCount);
  const llmEstimated = !counts.length || counts.some(count => count == null);
  const tools = new Map<string, boolean>();
  for (const [index, step] of steps.entries()) {
    if (!step.tool && step.kind !== 'tool') continue;
    const event = events[index];
    const scope = event.meta?.source_refs?.[0]?.executionId ?? event.agent_name;
    const key = step.preview?.callId ? JSON.stringify([scope, step.preview.callId]) : event.event_id;
    tools.set(key, step.error || tools.get(key) === true);
  }
  return {
    ...metrics,
    llmCalls: llmEstimated ? modelTurns.size : counts.reduce<number>((sum, count) => sum + (count ?? 0), 0),
    llmEstimated,
    toolCalls: tools.size,
    toolErrors: [...tools.values()].filter(Boolean).length,
    signalCount: nodes ? steps.reduce((sum, step) => sum + step.signals.length, 0) : null,
    signalSteps: steps.filter(step => step.signals.length > 0).length,
    steps,
    context: portraitContext(bundle, events, sources),
  };
}
