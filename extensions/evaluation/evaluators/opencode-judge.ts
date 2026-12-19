import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createAgentRuntime } from '../../../packages/core/foundation/agent-runtime/application/agent-runtime';
import { createOpenCodeProvider } from '../../../packages/core/foundation/agent-runtime/adapters/opencode';
import type { TrajectoryJudge } from '../../../packages/core/evaluation/interfaces/internal/trajectory-judge';
import type { RuntimeModel } from '../../../packages/core/foundation/model-config/model-configuration-service';

type Request = <T>(index: number, method: string, ...args: unknown[]) => Promise<T>;

// This loopback provider is private to one attempt. Only a model payload can cross the
// Harbor channel. The host owns the binding, endpoint, headers and credentials.
export function openCodeJudge(index: number, request: Request): TrajectoryJudge {
  return async (context, prompt, _, system, tools) => {
    const { protocol, limit, attempt, timeoutMs } = await request<Pick<RuntimeModel, 'protocol' | 'limit'> &
      { attempt: number; timeoutMs: number }>(index, 'bindModel');
    context.signal?.throwIfAborted();
    const token = randomBytes(32).toString('hex');
    const anthropic = protocol === 'anthropic';
    const path = anthropic ? '/v1/messages' : '/v1/chat/completions';
    const events: Record<string, unknown>[] = [];
    let failure: unknown;
    let rejected = false;
    const server = createServer(async (req, res) => {
      if (req.method !== 'POST' || req.url?.split('?')[0] !== path ||
          (anthropic ? req.headers['x-api-key'] !== token : req.headers.authorization !== 'Bearer ' + token)) {
        res.writeHead(403).end();
        return;
      }
      try {
        const chunks: Buffer[] = [];
        let bytes = 0;
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > 256 * 1024) throw new Error('Model request too large');
          chunks.push(chunk);
        }
        context.signal?.throwIfAborted();
        const payload = JSON.parse(Buffer.concat(chunks).toString());
        const body = await request<string>(index, 'forwardModel', attempt, payload);
        res.writeHead(200, { 'content-type': payload.stream ? 'text/event-stream' : 'application/json' }).end(body);
      } catch (error) {
        failure = error;
        res.writeHead(400).end('{}');
      }
    });
    const startedAt = Date.now();
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Invalid provider address');
      const runtime = createAgentRuntime(createOpenCodeProvider({
        binary: '/usr/local/bin/opencode', declaredToolsOnly: true, maximumTimeoutMs: timeoutMs,
        onRunEvent: event => { events.push(event); },
      }), {
        capacity: (_, execute) => execute(), // Harbor already admitted this Case.
        withBoundModel: (_, __, execute) => execute({
          revision: String(attempt), model: 'bound', protocol, limit,
          baseURL: 'http://127.0.0.1:' + address.port + '/v1', apiKey: token,
        }),
      });
      const result = await runtime.run(context, { agentKey: runtime.key, systemAgent: 'evaluator', prompt, system,
        timeoutMs, tools, requireToolCompletion: false,
        onEvent: event => { if (event.status === 'rejected') rejected = true; },
      });
      context.signal?.throwIfAborted();
      await request(index, 'runEvents', attempt, { sessionId: result.sessionId, events, startedAt, endedAt: Date.now() });
      if (rejected) throw new Error('Evaluator Skill tool failed');
      return result.text;
    } catch (error) {
      throw failure ?? error;
    } finally {
      server.closeAllConnections();
      server.close();
    }
  };
}
