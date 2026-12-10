import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { promisify } from 'node:util';
import { encodeOpenCodeRun, type OpenCodeRun } from '../../../../../extensions/observation/agent-runtimes/opencode/otlp';
import { readOpenCodeSkillEvidence } from '../../../../../extensions/observation/agent-runtimes/opencode/skill-evidence';

const run = promisify(execFile);
type Message = OpenCodeRun['interactions'][number];
type Part = NonNullable<Message['parts']>[number];
type Event = { type: string; sessionID?: string; timestamp?: number; part?: Part & { messageID?: string; tokens?: Message['usage'] } };
type ToolState = NonNullable<Part['state']> & { content?: unknown };

function toolOutput(state: ToolState): string {
  const content = state.content ?? state.output;
  if (Array.isArray(content)) return content.filter(item => item?.type === 'text').map(item => String(item.text ?? '')).join('\n');
  return typeof content === 'string' ? content : '';
}

export async function runCodingDemoOpenCode(input: {
  binary: string; cwd: string; configPath?: string; model?: string; prompt: string; traceId: string; signal?: AbortSignal;
}) {
  const startedAt = Date.now();
  const cwd = await realpath(input.cwd);
  const env: NodeJS.ProcessEnv = { ...process.env, PWD: cwd, ...(input.configPath && { OPENCODE_CONFIG: input.configPath, OPENCODE_DISABLE_MODELS_FETCH: '1' }) };
  delete env.DEVICE_CLIENT_TOKEN;
  env.OPENCODE_PERMISSION = JSON.stringify({
    external_directory: 'deny', webfetch: 'deny', websearch: 'deny', task: 'deny', bash: 'deny',
  });
  // OpenCode v2 removed --pure/--dir: the spawn cwd (and PWD) already isolate the workspace.
  const sessionId = 'ses_' + randomBytes(13).toString('hex');
  const args = ['run', '--standalone', '--format', 'json', '--session', sessionId, '--agent', 'build',
    '--title', 'Coding Agent demo', ...(input.model ? ['--model', input.model] : []), input.prompt];
  const child = run(input.binary, args, {
    cwd, env, timeout: 300_000, maxBuffer: 8 * 1024 * 1024, signal: input.signal,
  });
  child.child.stdin?.end();
  const { stdout } = await child;
  const messages = new Map<string, Message>();
  const [providerID, ...model] = input.model?.split('/') ?? [];
  for (const line of stdout.split('\n')) {
    if (!line.startsWith('{')) continue;
    const event = JSON.parse(line) as Event;
    if (event.type === 'error') throw new Error('DEVICE_DEMO_OPENCODE_FAILED');
    if (!event.sessionID || !event.part?.messageID || event.sessionID !== sessionId) continue;
    const { part } = event;
    const { messageID } = part;
    if (!messageID) continue;
    const time = event.timestamp ?? Date.now();
    const message = messages.get(messageID) ?? { role: 'assistant', messageID, agent: 'build',
      providerID, modelID: model.join('/') || undefined, timeInfo: { created: time }, parts: [] };
    if (event.type === 'tool_use' && part.tool === 'skill' && part.state?.status === 'completed') {
      const state = part.state as ToolState;
      const metadata = state.metadata as { metadata?: unknown; name?: unknown; directory?: unknown; truncated?: unknown } | undefined;
      const evidence = await readOpenCodeSkillEvidence(
        (state.input as { id?: unknown } | undefined)?.id, toolOutput(state),
        (metadata?.metadata ?? metadata) as { name?: unknown; directory?: unknown; truncated?: unknown } | undefined);
      if (evidence) state.skillEvidence = evidence;
    }
    if (event.type === 'tool_use' || event.type === 'text') message.parts?.push(part);
    if (event.type === 'text' && part.text) message.content = (message.content || '') + part.text;
    if (event.type === 'step_finish' && part.tokens) message.usage = part.tokens;
    message.timeInfo = { created: message.timeInfo?.created, completed: time };
    messages.set(messageID, message);
  }
  if (![...messages.values()].some(message => message.content)) throw new Error('DEVICE_DEMO_OPENCODE_TRACE_MISSING');
  const trace = encodeOpenCodeRun({ sessionId, turnId: input.traceId, startedAt, endedAt: Date.now(), status: 'success',
    interactions: [{ role: 'user', content: input.prompt, timeInfo: { created: startedAt } }, ...messages.values()] });
  return { resourceSpans: trace.resourceSpans.map(resource => ({ ...resource,
    scopeSpans: resource.scopeSpans.map(scope => ({ ...scope,
      spans: scope.spans.map(span => ({ ...span, traceId: input.traceId })),
    })),
  })) };
}
