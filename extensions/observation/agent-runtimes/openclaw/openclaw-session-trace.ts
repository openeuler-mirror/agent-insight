import { createHash } from 'node:crypto';
import { open, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

type Data = Record<string, unknown>;
type Attributes = Record<string, string | number | boolean | undefined>;
type NativeMessage = { id: string; time: number; role: string; body: Data; modelCompletedAt?: number };
type ToolCall = { id: string; name: string; args: unknown; result?: NativeMessage };
type Session = {
  id: string;
  label: string;
  messages: NativeMessage[];
  tools: Map<string, ToolCall[]>;
  children: Map<string, Session>;
};

const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const maxInputBytes = 16 * 1024 * 1024;
const maxSessions = 64;
const maxTextLength = 8_000;
const secretKey = /^(?:authorization|password|credentials?|token|secret|api_?key|.*[_-]key|.*[_-]token|.*secret|apiKey|accessToken)$/i;
const modelStreamApis = new Set([
  'openai-completions', 'openai-responses', 'azure-openai-responses', 'openai-codex-responses', 'anthropic-messages',
  'bedrock-converse-stream', 'google-generative-ai', 'google-gemini-cli', 'google-vertex', 'mistral-conversations',
]);
const completedModelReasons = new Set(['stop', 'length', 'toolUse']);

function record(value: unknown): Data {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Data : {};
}

function text(value: unknown) {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function timestamp(value: unknown) {
  const parsed = typeof value === 'string' ? Date.parse(value) : value;
  return typeof parsed === 'number' && Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function modelCompletion(body: Data, appendedAt: number | undefined) {
  if (body.role !== 'assistant' || !modelStreamApis.has(text(body.api) ?? '') || !text(body.provider) || !text(body.model) ||
      body.model === 'acp-runtime' || !completedModelReasons.has(text(body.stopReason) ?? '')) return;
  // Pi timestamps the assistant before starting the stream and appends it on message_end.
  const started = typeof body.timestamp === 'number' ? timestamp(body.timestamp) : undefined;
  return started !== undefined && appendedAt !== undefined && appendedAt >= started ? appendedAt : undefined;
}

function content(message: Data) {
  if (typeof message.content === 'string') return text(message.content.slice(0, maxTextLength));
  const blocks = Array.isArray(message.content) ? message.content : [];
  return text(blocks.map(record).filter(block => block.type === 'text').map(block => text(block.text) ?? '')
    .join('\n').slice(0, maxTextLength));
}

function encodeAttributes(attributes: Attributes) {
  return Object.entries(attributes).flatMap(([key, value]) => {
    if (value === undefined) return [];
    return [{ key, value: typeof value === 'boolean' ? { boolValue: value } : typeof value === 'number'
      ? { intValue: String(value) } : { stringValue: value } }];
  });
}

function identifier(...parts: string[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function addUsage(response: Data): Attributes {
  const usage = record(response.usage);
  const fields = {
    'gen_ai.usage.input_tokens': usage.input,
    'gen_ai.usage.output_tokens': usage.output,
    'gen_ai.usage.cache_read.input_tokens': usage.cacheRead,
    'gen_ai.usage.total_tokens': usage.totalTokens,
  };
  return Object.fromEntries(Object.entries(fields)
    .filter(([, value]) => Number.isSafeInteger(value) && Number(value) >= 0)) as Attributes;
}

function toolCalls(messages: NativeMessage[]) {
  const pending = new Map<string, ToolCall>();
  const byMessage = new Map<string, ToolCall[]>();
  for (const message of messages) {
    if (message.role === 'toolResult') {
      const id = text(message.body.toolCallId);
      const call = id && pending.get(id);
      if (call) {
        call.result = message;
        pending.delete(call.id);
      }
    } else if (message.role === 'assistant' && Array.isArray(message.body.content)) {
      const calls = message.body.content.map(record).flatMap(block => {
        const id = text(block.id);
        const name = text(block.name);
        if (block.type !== 'toolCall' || !id || !name) return [];
        const call = { id, name, args: block.arguments };
        pending.set(id, call);
        return [call];
      });
      byMessage.set(message.id, calls);
    }
  }
  return byMessage;
}

export async function createOpenClawSessionTrace(stateDirectory: string, sessionKey: string, includeContent = false) {
  const state = await realpath(stateDirectory);
  let totalBytes = 0;
  async function read(name: string) {
    const file = await realpath(name);
    const pathWithinState = relative(state, file);
    if (isAbsolute(pathWithinState) || pathWithinState === '..' || pathWithinState.startsWith('..' + sep)) {
      throw new Error('OPENCLAW_SESSION_PATH_INVALID');
    }
    const source = await open(file);
    try {
      const { size } = await source.stat();
      if (size > maxInputBytes - totalBytes) throw new Error('OPENCLAW_SESSION_TOO_LARGE');
      const buffer = Buffer.alloc(size);
      let offset = 0;
      while (offset < size) {
        const { bytesRead } = await source.read(buffer, offset, size - offset, offset);
        if (bytesRead === 0) throw new Error('OPENCLAW_SESSION_CHANGED');
        offset += bytesRead;
      }
      totalBytes += offset;
      return buffer.toString('utf8');
    } finally {
      await source.close();
    }
  }

  let runs: Data;
  try {
    runs = record(record(JSON.parse(await read(join(state, 'subagents', 'runs.json')))).runs);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    runs = {};
  }
  const seen = new Set<string>();
  const indexes = new Map<string, Data>();
  async function load(key: string, depth: number, parent?: string): Promise<Session | undefined> {
    const agent = /^agent:([A-Za-z0-9_-]{1,128}):[^\r\n]{1,256}$/.exec(key)?.[1];
    if (!agent || depth > 16 || seen.has(key) || seen.size >= maxSessions) return;
    seen.add(key);
    const directory = join(state, 'agents', agent, 'sessions');
    try {
      if (!indexes.has(agent)) indexes.set(agent, record(JSON.parse(await read(join(directory, 'sessions.json')))));
      const entry = record(indexes.get(agent)?.[key]);
      const id = text(entry.sessionId);
      if (!id || !idPattern.test(id) || (parent && entry.spawnedBy && entry.spawnedBy !== parent)) return;
      const entries = (await read(join(directory, id + '.jsonl'))).split('\n').filter(line => line.trim());
      const messages = entries.flatMap(line => {
        const item = record(JSON.parse(line));
        const body = record(item.message);
        const entryId = text(item.id);
        const appendedAt = timestamp(item.timestamp);
        const time = timestamp(body.timestamp) ?? appendedAt;
        const role = text(body.role);
        if (item.type !== 'message' || !entryId || !time || !role) return [];
        const modelCompletedAt = modelCompletion(body, appendedAt);
        return [{ id: entryId, time, role, body, ...(modelCompletedAt !== undefined && { modelCompletedAt }) }];
      }).sort((a, b) => a.time - b.time);
      if (!messages.some(message => message.role === 'assistant')) return;
      const children = new Map<string, Session>();
      const tools = toolCalls(messages);
      for (const call of [...tools.values()].flat()) {
        const result = call.result;
        if (call.name !== 'sessions_spawn' || !result || result.body.isError === true) continue;
        const details = record(result.body.details);
        const child = text(details.childSessionKey);
        const run = record(runs[text(details.runId) ?? '']);
        if (!child || run.childSessionKey !== child || run.requesterSessionKey !== key) continue;
        const session = await load(child, depth + 1, key);
        if (session) children.set(result.id, session);
      }
      return { id, label: text(entry.label) ?? (parent ? agent + ' subagent' : agent), messages, tools, children };
    } catch (error) {
      if (!parent || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return undefined;
    }
  }

  const root = await load(sessionKey, 0);
  if (!root) throw new Error('OPENCLAW_SESSION_NOT_FOUND');
  const traceId = identifier('openclaw-session', root.id, String(includeContent)).slice(0, 32);
  const spans: Array<{ traceId: string; spanId: string; parentSpanId?: string; name: string;
    startTimeUnixNano: string; endTimeUnixNano?: string; attributes: ReturnType<typeof encodeAttributes> }> = [];

  function span(session: Session, key: string, name: string, start: number, end: number | undefined, attributes: Attributes, parentSpanId?: string) {
    const spanId = identifier(traceId, session.id, key).slice(0, 16);
    spans.push({ traceId, spanId, parentSpanId, name,
      startTimeUnixNano: String(BigInt(start) * 1_000_000n),
      ...(end !== undefined && { endTimeUnixNano: String(BigInt(Math.max(start, end)) * 1_000_000n) }),
      attributes: encodeAttributes({ 'gen_ai.conversation.id': session.id, ...attributes }) });
    return spanId;
  }

  function project(session: Session, parentSpanId?: string) {
    const messages = session.messages;
    const assistants = messages.filter(message => message.role === 'assistant');
    const input = messages.find(message => message.role === 'user');
    const output = assistants.map(message => content(message.body)).filter(Boolean).at(-1);
    const completedAt = messages.reduce((latest, message) => Math.max(latest, message.modelCompletedAt ?? message.time), messages[0].time);
    const rootSpan = span(session, 'agent', session.label, messages[0].time, completedAt, {
      ...(!parentSpanId && input ? { 'agent_insight.session_root': true } : {}),
      'gen_ai.operation.name': 'invoke_agent', 'gen_ai.agent.name': session.label,
      input: includeContent && input ? content(input.body) : undefined,
      output: includeContent ? output : undefined,
    }, parentSpanId);
    if (!parentSpanId) {
      let prompt: typeof input;
      let answer: string | undefined;
      let end = 0;
      function finishTurn() {
        if (!prompt) return;
        span(session, 'turn:' + prompt.id, 'turn', prompt.time, end, {
          kind: 'chain', 'agent_insight.session_turn': true,
          input: includeContent ? content(prompt.body) : undefined,
          output: includeContent ? answer : undefined,
        }, rootSpan);
      }
      for (const message of messages) {
        if (message.role === 'user') {
          finishTurn();
          prompt = message;
          answer = undefined;
          end = message.time;
        }
        if (message.role === 'assistant') answer = content(message.body) ?? answer;
        end = Math.max(end, message.modelCompletedAt ?? message.time);
      }
      finishTurn();
    }
    for (const message of assistants) {
      const model = text(message.body.model);
      const llm = span(session, 'llm:' + message.id, model ?? 'Model call', message.time, message.modelCompletedAt, {
        'gen_ai.operation.name': 'chat', 'gen_ai.request.model': model,
        output: includeContent ? content(message.body) : undefined, ...addUsage(message.body),
      }, rootSpan);
      for (const [index, call] of (session.tools.get(message.id) ?? []).entries()) {
        const { id: toolId, name, args, result } = call;
        const error = result?.body.isError === true;
        const toolStart = message.modelCompletedAt ?? message.time;
        const tool = span(session, 'tool:' + message.id + ':' + index, name, toolStart, result?.time ?? toolStart, {
          'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': name,
          'gen_ai.tool.call.id': toolId,
          'gen_ai.tool.call.arguments': includeContent
            ? JSON.stringify(args ?? {}, (key, value) => secretKey.test(key) ? '[redacted]' : value).slice(0, maxTextLength)
            : undefined,
          'gen_ai.tool.call.result': includeContent && result ? content(result.body) : undefined,
          'otel.status_code': error ? 'ERROR' : undefined,
        }, llm);
        const child = result && session.children.get(result.id);
        if (child && !error) project(child, tool);
      }
    }
  }

  project(root);
  return { traceId, payload: { resourceSpans: [{
    resource: { attributes: encodeAttributes({ 'service.name': 'openclaw', 'agent.insight.framework': 'openclaw' }) },
    scopeSpans: [{ scope: { name: 'agent-insight.openclaw-session' }, spans }],
  }] } };
}
