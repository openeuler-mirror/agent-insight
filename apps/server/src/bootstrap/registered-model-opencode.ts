import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { AgentRuntime } from '../../../../packages/core/foundation/agent-runtime/interfaces/agent-runtime';
import { createAgentRuntime } from '../../../../packages/core/foundation/agent-runtime/application/agent-runtime';
import type { BoundModelSession, RuntimeCapacity } from '../../../../packages/core/foundation/agent-runtime/interfaces/internal/runtime-provider';
import { bundledOpenCodeBinary, createOpenCodeProvider } from '../../../../packages/core/foundation/agent-runtime/adapters/opencode';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import type { Logger } from '../../../../packages/core/foundation/common/logging/logger';
import { modelConfigError, modelOutputLimit, parseModelForwardRequest } from '../../../../packages/core/foundation/model-config/model-configuration-input';
import type {
  BoundModelForwarder, ModelConfigurationService, ModelGenerationService, RuntimeModel, RuntimeModelSource,
} from '../../../../packages/core/foundation/model-config/model-configuration-service';
import { json, readJsonBody } from '../http/shared/project-request';

type RegisteredModels = Pick<ModelConfigurationService, 'readSettings'> & Pick<ModelGenerationService, 'bindModel'> &
  BoundModelForwarder & RuntimeModelSource;

/**
 * Run an in-process model provider behind a per-run loopback endpoint. OpenCode
 * only receives a localhost URL and an ephemeral token; the registry model
 * service performs the pinned upstream request.
 */
export function createRegisteredModelSession(models: RegisteredModels, logger: Logger, instanceId: string,
  providerKey = 'opencode'): BoundModelSession {
  return async (context, requested, execute) => {
    const settings = await models.readSettings(context);
    const config = settings.activeConfigId ? settings.configs.find(item => item.id === settings.activeConfigId) : undefined;
    if (!config) {
      throw new ApplicationError({ code: 'AGENT_RUNTIME_MODEL_REQUIRED', category: 'unavailable',
        safeMessage: 'Select an active model in Model Registry.', retryable: false });
    }
    const binding = await models.bindModel(context, config.id);
    if (requested && requested !== providerKey + '-registry:' + binding.revision) {
      throw new ApplicationError({ code: 'AGENT_RUNTIME_MODEL_CHANGED', category: 'conflict',
        safeMessage: 'The registered model changed. Submit a new task.', retryable: false });
    }
    const anthropic = config.protocol === 'anthropic';
    const maxOutputTokens = modelOutputLimit(config);
    const path = anthropic ? 'v1/messages' : 'v1/chat/completions';
    const token = randomBytes(32).toString('hex');
    const lifetime = new AbortController();
    const signal = AbortSignal.any(context.signal ? [context.signal, lifetime.signal] : [lifetime.signal]);
    let upstreamError: unknown;
    let calls = 0;
    const server = createServer(async (req, res) => {
      if (req.method !== 'POST' || req.url?.split('?')[0] !== '/' + path ||
          (anthropic ? req.headers['x-api-key'] !== token : req.headers.authorization !== 'Bearer ' + token)) {
        json(res, 403, { error: 'Forbidden' }); return;
      }
      const disconnected = new AbortController();
      res.once('close', () => disconnected.abort());
      try {
        const body = parseModelForwardRequest(await readJsonBody(req, 256 * 1024, 'AGENT_RUNTIME_MODEL'));
        calls++;
        const reply = await models.forwardBoundRequest({ ...context, signal: AbortSignal.any([signal, disconnected.signal]) },
          binding, path, body, { ...(maxOutputTokens !== undefined && { maxOutputTokens }), timeoutMs: 180000,
            operation: 'agent-runtime', taskId: context.requestId });
        if (reply.kind === 'stream') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          await pipeline(Readable.from(reply.chunks), res);
        } else if (reply.kind === 'json') json(res, 200, reply.body);
        else throw modelConfigError('MODEL_PROXY_UPSTREAM_FAILED', 'upstream-failure',
          'Unexpected registered model response.');
      } catch (error) {
        if (!disconnected.signal.aborted) upstreamError = error;
        if (!res.headersSent) json(res, 400, { error: 'The bound model request failed.' });
        else res.destroy();
      }
    });
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const port = (server.address() as AddressInfo).port;
      return await execute({
        model: 'bound', revision: binding.revision, protocol: anthropic ? 'anthropic' : 'openai-compatible',
        baseURL: 'http://127.0.0.1:' + port + '/v1', apiKey: token,
        ...(maxOutputTokens !== undefined && { limit: { context: 65536, output: maxOutputTokens } }),
      });
    } catch (error) {
      throw upstreamError instanceof ApplicationError ? upstreamError : error;
    } finally {
      lifetime.abort();
      server.closeAllConnections();
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
      logger.log('info', 'Registered OpenCode session settled', { requestId: context.requestId, module: 'agent-runtime', instanceId },
        { operation: 'agent-runtime.opencode.settle', modelRequests: calls });
    }
  };
}

export function createRegisteredOpenCodeRuntime(models: RegisteredModels, options: {
  capacity: RuntimeCapacity;
  logger: Logger;
  instanceId?: string;
  maximumTimeoutMs?: number;
  binary?: string;
}): AgentRuntime {
  const binary = options.binary ?? bundledOpenCodeBinary();
  const provider = createOpenCodeProvider({ binary, logger: options.logger, instanceId: options.instanceId,
    maximumTimeoutMs: options.maximumTimeoutMs });
  const session = createRegisteredModelSession(models, options.logger, options.instanceId ?? 'opencode', provider.key);
  const runtime = createAgentRuntime(provider, { capacity: options.capacity, withBoundModel: session });
  return {
    ...runtime,
    async bindRuntimeModel(context) {
      const current = await models.resolveRuntimeModel(context);
      return current && provider.key + '-registry:' + current.revision;
    },
  };
}
