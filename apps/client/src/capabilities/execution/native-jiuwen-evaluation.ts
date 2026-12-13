import { modelConnectionError } from './model-connection-error';
import { isEnterpriseEvaluationAgent, jiuwenNoExecutionNodeCode } from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';
import { randomUUID } from 'node:crypto';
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

function runChat(destination: Destination, input: DeviceEvaluationInput, enterpriseId: string | undefined, signal: AbortSignal) {
  const enterprise = !!enterpriseId;
  signal.throwIfAborted();
  return new Promise<NativeEvaluationTrace>((resolve, reject) => {
    const socket = new WebSocket(destination.url, { headers: destination.headers, maxPayload: 1024 * 1024, handshakeTimeout: 10_000 });
    const createId = randomUUID();
    // Shared AgentServers can omit the selected directory identity from telemetry.
    const requestId = enterpriseId ? enterpriseId + '_' + randomUUID() : randomUUID();
    let sessionId = '';
    let done = false;
    let finalText = '';
    const send = (id: string, method: string, params: Record<string, unknown>) => {
      socket.send(JSON.stringify({ type: 'req', id, method, params }));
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
    socket.on('message', raw => {
      if (done || signal.aborted) return;
      try {
        const data: Frame = JSON.parse(raw.toString());
        const payload = data.payload;
        if (data.type === 'res' && data.id === createId) {
          const id = payload?.session_id ?? payload?.sessionId;
          if (!data.ok) { finish(sessionCreateFailure(data, enterprise)); return; }
          if (!validId(id)) { finish(failed()); return; }
          sessionId = id;
          send(requestId, 'chat.send', { session_id: id, content: input.prompt, mode: 'agent',
            ...(input.model && { model_name: input.model }) });
        } else if (data.type === 'res' && data.id === requestId && !data.ok) {
          finish(failed());
        } else if (sessionId && data.type === 'event' && payload?.session_id === sessionId &&
            (!enterprise || !payload.request_id || payload.request_id === requestId)) {
          if (data.event === 'chat.error' || data.event === 'execution.error') { finish(failed(payload.error ?? payload)); return; }
          const content = payload.content ?? payload.text;
          if (data.event === 'chat.delta' && typeof content === 'string') finalText = (finalText + content).slice(0, 16_000);
          if (data.event === 'chat.final' && payload.event_type !== 'runtime.accepted') {
            if (payload.error != null) { finish(failed(payload.error)); return; }
            const text = typeof content === 'string' && content.trim() ? content.slice(0, 16_000) : finalText;
            const id = validId(payload.request_id) ? payload.request_id : requestId;
            finish(undefined, { sessionId, ...(enterprise && { requestId: id }), text });
          }
        }
      } catch { finish(failed()); }
    });
  });
}

export function createNativeJiuwenEvaluationRuntime(harborScript?: string) {
  return {
    async execute(input: DeviceEvaluationInput, signal?: AbortSignal) {
      const deadline = AbortSignal.timeout(input.timeoutMs);
      const active = signal ? AbortSignal.any([deadline, signal]) : deadline;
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
        return { nativeTrace: await runChat(destination, input, enterpriseId, active) };
      } catch (error) {
        signal?.throwIfAborted();
        if (deadline.aborted) throw new ApplicationError({ code: 'DEVICE_JIUWEN_TIMEOUT', category: 'unavailable',
          safeMessage: 'JiuwenSwarm 作答超时。', retryable: true });
        if (error instanceof ApplicationError) throw error;
        throw failed();
      }
    },
  };
}
