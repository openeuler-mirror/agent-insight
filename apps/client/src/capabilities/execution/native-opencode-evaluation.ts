import { modelConnectionError } from './model-connection-error';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { encodeOpenCodeRun, encodeOpenCodeSession } from '../../../../../extensions/observation/agent-runtimes/opencode/otlp';
import { openCodeSpoolFiles, readOpenCodeRuns } from '../../../../../extensions/observation/agent-runtimes/opencode/spool';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { prepareOpenCodeSkillWorkspace } from './opencode-skill-workspace';
import type { DeviceEvaluationInput } from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';

const maximumSpoolBytes = 64 * 1024 * 1024;

type OpenCodeOptions = {
  binary: string;
  cwd: string;
  configPath?: string;
  model?: string;
  agent?: string;
};

const processError = () => new ApplicationError({
  code: 'DEVICE_OPENCODE_FAILED', category: 'upstream-failure',
  safeMessage: '设备上的 OpenCode 未能完成此次会话。请检查本地运行配置及工具权限。', retryable: false,
});
const missingTrace = () => new ApplicationError({
  code: 'DEVICE_OPENCODE_TRACE_UNAVAILABLE', category: 'unavailable',
  safeMessage: '没有捕获到这次 OpenCode 会话的完整 Trace。请检查设备是否已安装最新版 OpenCode 采集器。', retryable: false,
});
const timedOut = () => new ApplicationError({
  code: 'DEVICE_OPENCODE_TIMEOUT', category: 'unavailable', safeMessage: '设备上的 OpenCode 执行超时。', retryable: true,
});

function runOpenCode(options: OpenCodeOptions, args: string[], prompt: string, env: NodeJS.ProcessEnv,
  timeoutMs: number, signal?: AbortSignal): Promise<ApplicationError | undefined> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const ownProcessGroup = process.platform !== 'win32';
    const child = spawn(options.binary, args, {
      cwd: options.cwd, env, detached: ownProcessGroup, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
    });
    let failure: unknown;
    let modelError: ApplicationError | undefined;
    // CLI events may include large tool output. Only inspect bounded error frames.
    let line = '';
    let oversized = false;
    const readEvent = () => {
      if (!oversized && line.includes('"error"')) {
        try {
          const event = JSON.parse(line);
          if (event?.type === 'error') modelError = modelConnectionError(event.error) ?? modelError;
        } catch { /* non-JSON CLI output */ }
      }
      line = '';
      oversized = false;
    };
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      const parts = chunk.split('\n');
      for (const [index, part] of parts.entries()) {
        if (index) readEvent();
        if (line.length + part.length > 65536) oversized = true;
        if (!oversized) line += part;
      }
    });
    child.stdout.on('error', () => terminate(processError()));
    const terminate = (error: unknown) => {
      failure ??= error;
      if (!child.pid) return;
      try {
        if (ownProcessGroup) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {}
    };
    const abort = () => terminate(signal?.reason ?? processError());
    const timer = setTimeout(() => terminate(timedOut()), timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    child.on('error', () => terminate(processError()));
    child.stdin.on('error', () => terminate(processError()));
    child.on('close', code => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      readEvent();
      if (failure || code !== 0) reject(failure ?? modelError ?? processError());
      else resolve(modelError);
    });
    if (signal?.aborted) abort();
    else child.stdin.end(prompt);
  });
}

export function createNativeOpenCodeEvaluationRuntime(options: OpenCodeOptions) {
  if (!isAbsolute(options.binary) || !isAbsolute(options.cwd) || options.configPath && !isAbsolute(options.configPath)) {
    throw new Error('DEVICE_OPENCODE_CONFIGURATION_INVALID');
  }
  return {
    async execute(input: DeviceEvaluationInput, signal?: AbortSignal) {
      signal?.throwIfAborted();
      const spool = await mkdtemp(join(tmpdir(), 'insight-opencode-evaluation-'));
      const sessionId = 'ses_' + randomBytes(13).toString('hex');
      try {
        const model = input.model || options.model;
        const agent = input.runtime?.platform === 'opencode' ? input.runtime.agent : options.agent;
        const args = ['run', '--standalone', '--format', 'json', '--session', sessionId, '--title', 'Evaluation case',
          ...(agent ? ['--agent', agent] : []), ...(model ? ['--model', model] : [])];
        const env: NodeJS.ProcessEnv = { ...process.env, PWD: options.cwd, AGENT_INSIGHT_OPENCODE_EVALUATION_SPOOL: spool,
          ...(options.configPath && { OPENCODE_CONFIG: options.configPath }) };
        delete env.DEVICE_CLIENT_TOKEN;
        const isolated = input.skillExecution && agent
          ? await prepareOpenCodeSkillWorkspace(options.binary, spool, agent, input.skillExecution, env, signal) : undefined;
        const deadline = performance.now() + input.timeoutMs;
        let reportedFailure: ApplicationError | undefined;
        for (const prompt of input.conversation?.turns.map(turn => turn.input) ?? [input.prompt]) {
          const remaining = Math.ceil(deadline - performance.now());
          if (remaining <= 0) throw timedOut();
          const error = await runOpenCode(isolated ? { ...options, cwd: isolated.cwd } : options, args, prompt, isolated?.env ?? env, remaining, signal);
          reportedFailure ??= error;
        }
        signal?.throwIfAborted();
        const files = openCodeSpoolFiles(spool);
        let bytes = 0;
        for (const file of files) {
          bytes += (await stat(file)).size;
          if (bytes > maximumSpoolBytes) {
            throw new ApplicationError({ code: 'DEVICE_OPENCODE_TRACE_TOO_LARGE', category: 'payload-too-large',
              safeMessage: '设备采集的 OpenCode Trace 超出大小限制。', retryable: false });
          }
        }
        // The CLI has exited, so all events in this per-case spool have settled.
        const { runs } = await readOpenCodeRuns(files, Infinity);
        signal?.throwIfAborted();
        const session = runs.filter(item => item.sessionId === sessionId).sort((a, b) => a.startedAt - b.startedAt);
        const run = session.at(-1);
        if (!run || session.some(item => item.status !== 'success' || !item.endedAt)) throw reportedFailure ?? missingTrace();
        if (input.conversation && (session.length !== input.conversation.turns.length || session.some((turn, i) =>
          turn.interactions.find(message => !message.subagent_session_id && message.role === 'user')?.content !== input.conversation!.turns[i].input ||
          !turn.interactions.some(message => !message.subagent_session_id && message.role === 'assistant' && message.content?.trim() &&
            !['tool_calls', 'tool_use', 'length', 'error'].includes(message.finish ?? ''))))) throw missingTrace();
        await isolated?.verify(run);
        const trace = input.conversation ? encodeOpenCodeSession(session) : encodeOpenCodeRun(run);
        const root = trace.resourceSpans[0].scopeSpans[0].spans.find(span => !span.parentSpanId);
        if (input.conversation && root) root.attributes.push({ key: 'evaluation.completed_turn_ids',
          value: { stringValue: JSON.stringify(input.conversation.turns.map(turn => turn.id)) } });
        if (input.runtime?.platform === 'opencode') {
          const identity = root?.attributes.find(attribute => attribute.key === 'agent.name')?.value;
          if (!identity || !('stringValue' in identity) || identity.stringValue !== input.runtime.agent) throw missingTrace();
        }
        const output = root?.attributes.find(attribute => attribute.key === 'output')?.value;
        const text = output && 'stringValue' in output ? output.stringValue : undefined;
        if (!text?.trim()) throw missingTrace();
        return { text, trace };
      } finally {
        await rm(spool, { recursive: true, force: true });
      }
    },
  };
}
