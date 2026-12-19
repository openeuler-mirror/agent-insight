import { harborHarness } from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';
import { runNativeTrial, skillNotVerified, type NativeTrialProvider } from './harbor-native-trial';
import { probeCommand } from './environment-probe';
import { enterpriseTraceToken } from './harbor-enterprise';
import { modelConnectionError } from './model-connection-error';
import { isEnterpriseEvaluationAgent, jiuwenNoExecutionNodeCode } from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { WebSocket } from 'ws';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';
import type { DeviceEvaluationInput, NativeEvaluationTrace } from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';

export function personalJiuwenEndpoint() {
  try {
    const url = new URL(process.env.AGENT_INSIGHT_JIUWEN_WS_URL || 'ws://127.0.0.1:19000/ws');
    if (url.username || url.password || url.pathname !== '/ws' || url.search || url.hash ||
        !(url.protocol === 'wss:' || url.protocol === 'ws:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) return;
    return url;
  } catch { return; }
}

type Destination = { url: string | URL; headers?: Record<string, string> };
type Frame = { id?: string; type?: string; ok?: boolean; event?: string; payload?: Record<string, unknown>; code?: unknown; error?: unknown };
const validId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id);
const failed = (error?: unknown) => modelConnectionError(error) ?? new ApplicationError({ code: 'DEVICE_JIUWEN_FAILED', category: 'upstream-failure',
  safeMessage: 'JiuwenSwarm 未能完成作答。请检查客户端的模型和网关状态。', retryable: false });

function sessionCreateFailure(frame: Frame, enterprise: boolean) {
  const fields = [frame.code, frame.error, frame.payload?.code, frame.payload?.error];
  // Some gateways return SERVICE_UNAVAILABLE and forward only the Runtime's reason.
  const noNode = /\b(?:NO_POD_AVAILABLE|MAX_PODS_REACHED)\b|外部供给池已耗尽|Pod 冷启动中|\bscope \S+ reached max_pods=\d+\b/;
  if (enterprise && fields.some(field => typeof field === 'string' && noNode.test(field))) {
    return new ApplicationError({ code: jiuwenNoExecutionNodeCode, category: 'unavailable',
      safeMessage: '九问企业版暂无可用执行节点。', retryable: false });
  }
  return failed();
}

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return {}; }
  }
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

// Jiuwen's installed Skill library is shared across sessions. Register a private file
// for this session and require the built-in read_file tool to return the complete document.
function sessionSkill(execution: NonNullable<DeviceEvaluationInput['skillExecution']>) {
  const snapshot = execution.skill;
  let entry: string | undefined;
  let verified = false;
  const reads = new Set<string>();
  return {
    prompt(directory: string | undefined, prompt: string) {
      if (!snapshot) return 'Control group. Do not load or read any Skill.\n\n' + prompt;
      if (!directory) throw skillNotVerified();
      entry = join(directory, 'SKILL.md');
      return 'Use only the session Skill "' + snapshot.name + '". First call read_file with file_path ' +
        JSON.stringify(entry) + ' and follow its instructions. Resolve its resources relative to that file. Do not use installed Skills.\n\n' + prompt;
    },
    event(event: string | undefined, payload: Record<string, unknown>) {
      if (event === 'chat.tool_call') {
        const call = asObject(payload.tool_call ?? payload);
        const name = call.name ?? call.tool_name;
        if (name === 'skill_tool' || name === 'skill') throw skillNotVerified();
        if (name !== 'read_file') return;
        const path = asObject(call.arguments).file_path;
        if (typeof path !== 'string' || !/(?:^|[\\/])SKILL\.md$/i.test(path)) return;
        const id = call.tool_call_id ?? call.id;
        if (!entry || path !== entry || typeof id !== 'string' || !id) throw skillNotVerified();
        reads.add(id);
      }
      if (event !== 'chat.tool_result') return;
      const result = asObject(payload.tool_result ?? payload);
      if (result.tool_name === 'skill_tool' || result.tool_name === 'skill') throw skillNotVerified();
      const raw = asObject(result.raw_output ?? result.result);
      const data = asObject(raw.data ?? raw);
      const id = result.tool_call_id;
      if (typeof id !== 'string' || !reads.delete(id)) {
        if (typeof data.file_path === 'string' && /(?:^|[\\/])SKILL\.md$/i.test(data.file_path)) throw skillNotVerified();
        return;
      }
      if (!snapshot || result.tool_name !== 'read_file' || result.success === false || result.is_error ||
          result.status === 'error' || raw.success === false || (data.file_path && data.file_path !== entry)) throw skillNotVerified();
      const markdown = snapshot.files['SKILL.md'];
      // ReadFileTool renders plain text using Python's cat -n format.
      const numbered = markdown.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n')
        .map((line, i) => String(i + 1).padStart(6) + '\t' + line).join('\n');
      const content = data.content ?? result.rendered_result ?? result.result;
      if (content !== markdown && content !== numbered) throw skillNotVerified();
      verified = true;
    },
    evidence() {
      if (!snapshot) return null;
      if (!verified || reads.size) throw skillNotVerified();
      return { name: snapshot.name, version: snapshot.version,
        contentSha256: createHash('sha256').update(snapshot.files['SKILL.md']).digest('hex') };
    },
  };
}

function runChat(destination: Destination, input: DeviceEvaluationInput, enterpriseId: string | undefined,
  signal: AbortSignal, skillsDir?: string, registerTrace?: (session: string) => Promise<void>) {
  const enterprise = !!enterpriseId;
  signal.throwIfAborted();
  return new Promise<NativeEvaluationTrace>((resolve, reject) => {
    const socket = new WebSocket(destination.url, { headers: destination.headers, maxPayload: 1024 * 1024, handshakeTimeout: 10_000 });
    const createId = randomUUID();
    // Shared AgentServers can omit the selected directory identity from telemetry.
    const requestId = enterpriseId ? enterpriseId + '_' + randomUUID() : randomUUID();
    const skill = input.skillExecution && sessionSkill(input.skillExecution);
    const snapshot = input.skillExecution?.skill;
    const remote = enterprise || !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(destination.url).hostname);
    const uploads = remote && snapshot ? Object.entries(snapshot.files) : [];
    let pending: { id: string; path: string; filename: string; size: number } | undefined;
    let directory = !remote && snapshot && skillsDir ? join(skillsDir, snapshot.name) : undefined;
    let sessionId = '';
    let started = false;
    let done = false;
    let finalText = '';
    const send = (id: string, method: string, params: Record<string, unknown>) => {
      socket.send(JSON.stringify({ type: 'req', id, method, params }));
    };
    // A remote AgentServer cannot read the paired client's filesystem. Use only
    // authenticated session uploads, never the gateway's shared skills.import API.
    const start = () => {
      const file = uploads.shift();
      if (file && snapshot) {
        const [name, content] = file;
        if (!content) throw skillNotVerified();
        const path = 'agent/sessions/' + sessionId + '/uploads/' + requestId + '/' + snapshot.name + '/' + name;
        pending = { id: randomUUID(), path, filename: name, size: Buffer.byteLength(content) };
        send(pending.id, 'file.upload_chunk', { session_id: sessionId, upload_id: pending.id,
          target_rel_path: path, data: Buffer.from(content).toString('base64'), final: true });
        return;
      }
      started = true;
      send(requestId, 'chat.send', { session_id: sessionId, content: skill?.prompt(directory, input.prompt) ?? input.prompt,
        mode: 'agent', ...(input.model && { model_name: input.model }) });
    };
    const finish = (error?: unknown, reference?: NativeEvaluationTrace, graceful = false) => {
      if (done) return;
      done = true;
      signal.removeEventListener('abort', abort);
      if (graceful) socket.close();
      else socket.terminate();
      if (reference) resolve(reference);
      else reject(error ?? failed());
    };
    const abort = () => {
      if (sessionId && socket.readyState === WebSocket.OPEN) {
        send(randomUUID(), enterprise ? 'chat.cancel' : 'chat.interrupt',
          { session_id: sessionId, ...(enterprise && { intent: 'cancel', wait_for_stop: false }) });
        finish(signal.reason, undefined, true);
        return;
      }
      finish(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
    socket.on('error', () => finish(failed()));
    socket.on('close', () => finish(failed()));
    socket.once('open', () => send(createId, 'session.create', {
      mode: 'agent', persist_session: false, title: 'Agent Insight evaluation', create_token: randomUUID(),
    }));
    socket.on('message', async raw => {
      if (done || signal.aborted) return;
      try {
        const data: Frame = JSON.parse(raw.toString());
        const payload = data.payload;
        if (!sessionId && data.type === 'res' && data.id === createId) {
          const id = payload?.session_id ?? payload?.sessionId;
          if (!data.ok) { finish(sessionCreateFailure(data, enterprise)); return; }
          if (!validId(id)) { finish(failed()); return; }
          sessionId = id;
          // Register before even the first Skill upload. A cancelled or rejected registration must not send chat.
          if (registerTrace) await registerTrace(id);
          if (!done && !signal.aborted) start();
        } else if (pending && data.type === 'res' && data.id === pending.id) {
          const path = payload?.path;
          if (!data.ok || typeof path !== 'string' || !path.startsWith('/') || !path.endsWith('/' + pending.path) ||
              payload?.size !== pending.size || payload.upload_id !== pending.id || payload.final !== true) throw skillNotVerified();
          const root = path.slice(0, -pending.filename.length - 1);
          if (directory && root !== directory) throw skillNotVerified();
          directory = root;
          pending = undefined;
          start();
        } else if (data.type === 'res' && data.id === requestId && !data.ok) {
          finish(failed());
        } else if (started && data.type === 'event' && payload?.session_id === sessionId &&
            ((!skill && !enterprise) || !payload.request_id || payload.request_id === requestId)) {
          if (data.event === 'chat.error' || data.event === 'execution.error') { finish(failed(payload.error ?? payload)); return; }
          skill?.event(data.event, payload);
          const content = payload.content ?? payload.text;
          if (data.event === 'chat.delta' && typeof content === 'string') finalText = (finalText + content).slice(0, 16_000);
          if (data.event === 'chat.final' && payload.event_type !== 'runtime.accepted') {
            if (payload.error != null) { finish(failed(payload.error)); return; }
            const text = typeof content === 'string' && content.trim() ? content.slice(0, 16_000) : finalText;
            const id = validId(payload.request_id) ? payload.request_id : requestId;
            finish(undefined, { sessionId, ...(enterprise && { requestId: id }), text, ...(skill && { skillEvidence: skill.evidence() }) });
          }
        }
      } catch (error) { finish(error instanceof ApplicationError ? error : failed()); }
    });
  });
}

export function createNativeJiuwenEvaluationRuntime(harborScript: string | undefined, harbor: NativeTrialProvider,
  config?: { url: string; projectId: string }) {
  return {
    async execute(input: DeviceEvaluationInput, signal?: AbortSignal) {
      let deadline: AbortSignal | undefined;
      const agent = input.runtime?.agent ?? '';
      const enterprise = isEnterpriseEvaluationAgent(agent);
      try {
        let destination: Destination;
        let enterpriseId: string | undefined;
        if (enterprise) {
          const id = agent === 'jiuwenswarm-enterprise' ? process.env.INSIGHT_HARBOR_ENTERPRISE_AGENT : agent;
          if (!id || !harborScript) throw failed();
          const { enterpriseWs } = createRequire(harborScript)(join(dirname(harborScript), 'enterprise-control.cjs')) as {
            enterpriseWs: { resolve(id: string): Promise<Destination> };
          };
          destination = await enterpriseWs.resolve(id);
          enterpriseId = id;
        } else {
          const url = personalJiuwenEndpoint();
          if (!url) throw failed();
          destination = { url };
        }
        const runtime = await harbor(signal ?? new AbortController().signal);
        deadline = AbortSignal.timeout(input.timeoutMs);
        const active = signal ? AbortSignal.any([deadline, signal]) : deadline;
        return await runNativeTrial(runtime, input, {
          harness: enterprise ? harborHarness.enterprise : harborHarness.jiuwen,
          options: { device_agent: agent }, model: input.model,
        }, async (args, _cwd, prompt, abort, skillsDir) => {
          if (args[0] !== agent || args[1] !== (input.model ?? '')) throw failed();
          const token = enterprise && config && enterpriseTraceToken(config, process.env.DEVICE_HARBOR_CAPTURE_KEY);
          const register = token ? async (session: string) => {
            const result = await probeCommand(runtime.python, ['-B', '-m', 'enterprise_rail.client_config', session, enterpriseId!], {
              cwd: dirname(harborScript!), signal: abort, timeout: 8000,
              env: { HOME: process.env.HOME, PATH: process.env.PATH, AGENT_INSIGHT_HOME: process.env.AGENT_INSIGHT_HOME,
                AGENT_INSIGHT_HARBOR_ENTERPRISE_CONFIG: process.env.AGENT_INSIGHT_HARBOR_ENTERPRISE_CONFIG,
                AGENT_INSIGHT_JIUWEN_ENTERPRISE_CONFIG: process.env.AGENT_INSIGHT_JIUWEN_ENTERPRISE_CONFIG,
                INSIGHT_HARBOR_TRACE_TOKEN: token },
            });
            if (result !== 'registered') throw failed();
          } : undefined;
          const nativeTrace = await runChat(destination, { ...input, prompt }, enterpriseId, abort, skillsDir, register);
          return { text: nativeTrace.text, nativeTrace };
        }, active);
      } catch (error) {
        signal?.throwIfAborted();
        if (deadline?.aborted) throw new ApplicationError({ code: 'DEVICE_JIUWEN_TIMEOUT', category: 'unavailable',
          safeMessage: 'JiuwenSwarm 作答超时。', retryable: true });
        if (error instanceof ApplicationError) throw error;
        throw failed();
      }
    },
  };
}
