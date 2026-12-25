import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DeviceCommandService } from '../../../../../../packages/core/foundation/device-commands/device-command-service';
import { commandError } from '../../../../../../packages/core/foundation/device-commands/device-command-errors';
import type { Envelope } from '../../../../../../packages/core/foundation/device-protocol';
import { json, readJsonBody, type ProjectRequest } from '../../../http/shared/project-request';

const invalid = () => commandError('INVALID_DEVICE_COMMAND', 'invalid-input', 'The command envelope is invalid.');

function envelope(input: unknown): Envelope {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();
  const { messageId, type, version, correlationId, payload, attempt, sequence } = input as Record<string, unknown>;
  if (typeof messageId !== 'string' || typeof type !== 'string' || typeof version !== 'string' ||
      typeof correlationId !== 'string' || !payload || typeof payload !== 'object' || Array.isArray(payload) ||
      attempt !== undefined || sequence !== undefined) throw invalid();
  const artifact = payload as Record<string, unknown>;
  if (typeof artifact.projectId !== 'string' || typeof artifact.id !== 'string' || typeof artifact.revision !== 'string' ||
      typeof artifact.digest !== 'string' || typeof artifact.sizeBytes !== 'number') throw invalid();
  return { messageId, type, version, correlationId, payload: {
    projectId: artifact.projectId, id: artifact.id, revision: artifact.revision, digest: artifact.digest, sizeBytes: artifact.sizeBytes,
  } };
}

export function createDeviceCommandController(service: DeviceCommandService, authorize: ProjectRequest, maxBytes: number) {
  const pattern = /^\/v1\/projects\/([A-Za-z0-9_-]+)\/clients\/([A-Za-z0-9_-]+)\/(commands|messages\/([A-Za-z0-9_-]+))$/;
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = pattern.exec(url.pathname);
    if (!match) return false;
    const [, projectId, clientId, resource, messageId] = match;
    if (resource === 'commands' ? req.method !== 'POST' : req.method !== 'GET') return false;
    const context = await authorize(req, projectId, requestId);
    if (req.method === 'POST') {
      const key = req.headers['idempotency-key'];
      if (typeof key !== 'string') throw invalid();
      const body = envelope(await readJsonBody(req, maxBytes, 'DEVICE_COMMAND'));
      json(res, 202, await service.enqueue(context, clientId, body, key));
    } else json(res, 200, await service.getReceipt(context, clientId, messageId));
    return true;
  };
}
