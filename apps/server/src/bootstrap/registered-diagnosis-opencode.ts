import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { RegisteredModels } from '../../../../packages/core/diagnosis/interfaces/internal/registered-models';
import { registeredDiagnosisBinding } from '../../../../packages/core/diagnosis/adapters/diagnosis-model';
import { diagnosisError } from '../../../../packages/core/diagnosis/validation/diagnosis-input';
import type { AgentRuntimeProvider } from '../../../../packages/core/foundation/agent-runtime';
import { createOpenCodeRuntime } from '../../../../packages/core/foundation/agent-runtime/adapters/opencode';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import type { Logger } from '../../../../packages/core/foundation/common/logging/logger';
import { modelOutputLimit } from '../../../../packages/core/foundation/model-config/model-configuration-input';
import { parseOfflineModelRequest } from '../../../../packages/core/foundation/task-model/task-model-input';
import { json, readJsonBody } from '../http/project-request';

/** Locate the server's installed CLI independently of any user's provider configuration. */
async function installedBinary(configured?: string) {
  const candidates = configured ? [configured] : [
    ...(process.env.PATH ?? '').split(delimiter).filter(isAbsolute).map(dir => join(dir, 'opencode')),
    join(homedir(), '.opencode', 'bin', 'opencode'),
  ];
  for (const path of candidates) {
    if (isAbsolute(path) && await access(path, constants.X_OK).then(() => true, () => false)) return path;
  }
  throw diagnosisError('DIAGNOSIS_OPENCODE_UNAVAILABLE', 'unavailable', 'The server OpenCode executable is unavailable.');
}

/** Run native OpenCode against a per-run loopback provider. Registry credentials stay in the model service. */
export function createRegisteredDiagnosisRuntime(models: RegisteredModels, logger: Logger, instanceId: string,
  configuredBinary?: string): AgentRuntimeProvider {
  return { key: 'opencode', version: '1.0.0', toolProtocol: 'native', async run(context, input) {
    const binding = registeredDiagnosisBinding(input.model);
    const config = (await models.readSettings(context)).configs.find(item => item.id === binding.configId);
    if (!config) throw diagnosisError('MODEL_CONFIGURATION_NOT_FOUND', 'not-found', 'The bound model configuration is unavailable.');
    const binary = await installedBinary(configuredBinary);
    const token = randomBytes(32).toString('hex');
    const anthropic = config.protocol === 'anthropic';
    const maxOutputTokens = modelOutputLimit(config, 16384);
    const path = anthropic ? 'v1/messages' : 'v1/chat/completions';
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
        const body = parseOfflineModelRequest(await readJsonBody(req, 256 * 1024, 'DIAGNOSIS_MODEL'));
        calls++;
        const reply = await models.forwardBoundRequest({ ...context, signal: AbortSignal.any([signal, disconnected.signal]) },
          binding, path, body, { maxOutputTokens, timeoutMs: 180000, operation: 'diagnosis', taskId: context.requestId });
        if (reply.kind === 'stream') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          await pipeline(Readable.from(reply.chunks), res);
        } else if (reply.kind === 'json') json(res, 200, reply.body);
        else throw diagnosisError('MODEL_PROXY_UPSTREAM_FAILED', 'upstream-failure', 'Unexpected registered model response.');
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
      const runtime = createOpenCodeRuntime({ binary, model: 'registry/bound', logger, instanceId,
        config: { providers: { registry: {
          package: '@opencode/ai/providers/' + (anthropic ? 'anthropic' : 'openai-compatible'),
          settings: { baseURL: 'http://127.0.0.1:' + port + '/v1', apiKey: token },
          models: { bound: { name: 'Registered diagnosis model', limit: { context: 65536, output: maxOutputTokens } } },
        } } },
      });
      return await runtime.run({ ...context, signal }, { ...input, model: runtime.modelBinding });
    } catch (error) {
      throw upstreamError instanceof ApplicationError ? upstreamError : error;
    } finally {
      lifetime.abort();
      server.closeAllConnections();
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
      logger.log('info', 'Registered OpenCode diagnosis session settled', { requestId: context.requestId, module: 'diagnosis', instanceId },
        { operation: 'diagnosis.opencode.settle', modelRequests: calls });
    }
  } };
}
