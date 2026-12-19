import { harborHarness } from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';
import { modelConnectionError } from './model-connection-error';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { encodeOpenCodeRun, encodeOpenCodeSession, type OpenCodeRun } from '../../../../../extensions/observation/agent-runtimes/opencode/otlp';
import { openCodeSpoolFiles, readOpenCodeRuns } from '../../../../../extensions/observation/agent-runtimes/opencode/spool';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { runNativeTrial, type NativeTrialRuntime } from './harbor-native-trial';
import { prepareOpenCodeSkillWorkspace } from './opencode-skill-workspace';
import type { DeviceEvaluationInput } from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';

const maximumSpoolBytes = 64 * 1024 * 1024;

type OpenCodeOptions = {
  binary: string;
  cwd: string;
  configPath?: string;
  model?: string;
  harbor: (signal: AbortSignal) => Promise<NativeTrialRuntime>;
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
  sessionId: string, timeoutMs: number, signal: AbortSignal): Promise<{ modelError?: ApplicationError; exitCode: number }> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const ownProcessGroup = process.platform !== 'win32';
    const child = spawn(options.binary, args, {
      cwd: options.cwd, env, detached: ownProcessGroup, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
    });
    let failure: unknown;
    let modelError: ApplicationError | undefined;
    let onlyTransportErrors = true;
    // CLI events may include large tool output. Only inspect bounded error frames.
    let line = '';
    let oversized = false;
    const readEvent = () => {
      if (!oversized && line.includes('"error"')) {
        try {
          const event = JSON.parse(line);
          if (event?.type === 'error') {
            const error = modelConnectionError(event.error);
            if (event.sessionID !== sessionId || event.error?.type !== 'provider.transport' ||
              error?.definition.code !== 'DEVICE_MODEL_CONNECTION_FAILED') onlyTransportErrors = false;
            modelError = error ?? modelError;
          }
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
    const abort = () => terminate(signal.reason ?? processError());
    const timer = setTimeout(() => terminate(timedOut()), timeoutMs);
    signal.addEventListener('abort', abort, { once: true });
    child.on('error', () => terminate(processError()));
    child.stdin.on('error', () => terminate(processError()));
    child.on('close', code => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      readEvent();
      // OpenCode 2.2 can exit 1 even after it successfully retries a broken response stream.
      if (failure) reject(failure);
      else if (code === 0 || (code === 1 && onlyTransportErrors && modelError)) resolve({ modelError, exitCode: code });
      else reject(modelError ?? processError());
    });
    if (signal.aborted) abort();
    else child.stdin.end(prompt);
  });
}

async function readSession(spool: string, sessionId: string, signal: AbortSignal) {
  const files = openCodeSpoolFiles(spool);
  let bytes = 0;
  for (const file of files) {
    bytes += (await stat(file)).size;
    if (bytes > maximumSpoolBytes) {
      throw new ApplicationError({ code: 'DEVICE_OPENCODE_TRACE_TOO_LARGE', category: 'payload-too-large',
        safeMessage: '设备采集的 OpenCode Trace 超出大小限制。', retryable: false });
    }
  }
  const { runs } = await readOpenCodeRuns(files, Infinity);
  signal.throwIfAborted();
  return runs.filter(item => item.sessionId === sessionId).sort((a, b) => a.startedAt - b.startedAt);
}

function recoveredAfterDisconnect(turn: OpenCodeRun | undefined) {
  if (turn?.status !== 'success' || !turn.endedAt) return false;
  const responses = turn.interactions.filter(message => message.role === 'assistant' && !message.subagent_session_id);
  const last = responses.at(-1);
  return last?.finish === 'stop' && last.status !== 'error' && !!last.timeInfo?.completed && !!last.content?.trim() &&
    responses.slice(0, -1).some(message => message.finish === 'error' && message.status === 'error');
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
        if (input.runtime?.platform !== 'opencode') throw processError();
        const agent = input.runtime.agent;
        const env: NodeJS.ProcessEnv = { ...process.env, PWD: options.cwd, AGENT_INSIGHT_OPENCODE_EVALUATION_SPOOL: spool,
          ...(options.configPath && { OPENCODE_CONFIG: options.configPath }) };
        delete env.DEVICE_CLIENT_TOKEN;
        delete env.DEVICE_HARBOR_CAPTURE_KEY;
        const execute = async (args: string[], cwd: string, instruction: string, signal: AbortSignal, skillsDir?: string) => {
          const isolated = input.skillExecution && agent
            ? await prepareOpenCodeSkillWorkspace(options.binary, cwd, skillsDir, agent, input.skillExecution, env, signal) : undefined;
          env.PWD = cwd;
          const deadline = performance.now() + input.timeoutMs;
          let reportedFailure: ApplicationError | undefined;
          const prompts = input.conversation?.turns.map(turn => turn.input) ?? [instruction];
          let session: OpenCodeRun[] = [];
          for (const [index, prompt] of prompts.entries()) {
            const remaining = Math.ceil(deadline - performance.now());
            if (remaining <= 0) throw timedOut();
            const { exitCode, modelError } = await runOpenCode({ ...options, cwd }, args, prompt, isolated?.env ?? env,
              sessionId, remaining, signal);
            signal.throwIfAborted();
            // Verify a nonzero exit before submitting another turn. A later answer cannot clear an earlier failure.
            if (exitCode !== 0 || index === prompts.length - 1) session = await readSession(spool, sessionId, signal);
            if (exitCode !== 0) {
              if (session.length !== index + 1 || !recoveredAfterDisconnect(session[index])) throw modelError ?? processError();
            } else reportedFailure ??= modelError;
          }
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
        };
        let deadline: AbortSignal | undefined;
        try {
          const runtime = await options.harbor(signal ?? new AbortController().signal);
          deadline = AbortSignal.timeout(input.timeoutMs);
          const active = signal ? AbortSignal.any([signal, deadline]) : deadline;
          return await runNativeTrial(runtime, input, {
            harness: harborHarness.opencode, options: { native_agent: agent, device_session: sessionId },
            binary: options.binary, model,
          }, execute, active);
        } catch (error) {
          signal?.throwIfAborted();
          if (deadline?.aborted) throw timedOut();
          if (error instanceof ApplicationError) throw error;
          throw processError();
        }
      } finally {
        await rm(spool, { recursive: true, force: true });
      }
    },
  };
}
