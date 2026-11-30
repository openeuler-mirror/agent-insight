import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DeviceLifecycleService, DevicePlatformReport } from '../../../../packages/core/foundation/device-management/device-lifecycle-service';
import type { DeviceManagementService } from '../../../../packages/core/foundation/device-management/device-management-service';
import { deviceManagementError, rasPlatform } from '../../../../packages/core/foundation/device-management/device-management-input';
import { parseDeviceQuery } from '../http/device-query';
import { json, readJsonBody, type ProjectRequest } from '../http/project-request';

function invalid(): never {
  throw deviceManagementError('DEVICE_LIFECYCLE_INVALID', 'invalid-input', 'Invalid device lifecycle request.');
}

function object(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

function text(value: unknown, max = 256): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/.test(value)) invalid();
  return value.trim();
}

const maybe = (value: unknown) => value === undefined ? undefined : text(value);
const bearer = (authorization: unknown) =>
  (typeof authorization === 'string' && /^Bearer ([^\s]+)$/i.exec(authorization)?.[1]) || '';
const digest = (credential: string) => createHash('sha256').update(credential).digest();

function parsePlatforms(value: unknown): DevicePlatformReport {
  if (!Array.isArray(value) || value.length > 100) invalid();
  return value.flatMap(item => {
    const { id, version, models } = object(item);
    if (typeof id !== 'string') invalid();
    if (id !== 'opencode' && id !== 'openjiuwen' && id !== 'xiaoo') return [];
    if (models !== undefined && !Array.isArray(models)) invalid();
    return [{ id, version: maybe(version), models: models?.map(model => text(model)) }];
  });
}

export function createDeviceLifecycleController(
  service: DeviceLifecycleService, authorize: ProjectRequest, defaultProject: string, maxBytes: number, controlToken?: string, config?: DeviceManagementService,
) {
  const controlDigest = controlToken ? digest(controlToken) : undefined;
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    if (req.method === 'POST' && url.pathname === '/v1/platform/reliability/install-tokens') {
      const context = await authorize(req, defaultProject, requestId);
      const { platform } = object(await readJsonBody(req, maxBytes, 'DEVICE_LIFECYCLE'));
      if (platform !== 'linux' && platform !== 'macos') invalid();
      json(res, 201, await service.issueInstallToken(context, platform));
      return true;
    }
    if (!config && req.method === 'GET' && url.pathname === '/v1/platform/reliability/clients') {
      const context = await authorize(req, defaultProject, requestId);
      const query = parseDeviceQuery(url.searchParams);
      const keyword = query.keyword?.toLowerCase();
      const devices = (await service.listRegistered(context)).filter(item => (!query.status || item.status === query.status) &&
        (!keyword || [item.id, item.name, item.hostname].some(value => value?.toLowerCase().includes(keyword))));
      const offset = (query.page - 1) * query.pageSize;
      json(res, 200, { ...query, items: devices.slice(offset, offset + query.pageSize), total: devices.length });
      return true;
    }
    const snapshot = /^\/v1\/projects\/([A-Za-z0-9_-]+)\/platform\/reliability\/clients\/config-snapshots\/([a-zA-Z0-9_-]+)$/.exec(url.pathname);
    if (config && snapshot && req.method === 'GET') {
      const projectId = snapshot[1];
      const device = await service.resolveDevice(projectId, bearer(req.headers.authorization));
      const body = await config.readSnapshot({ projectId, principalId: device.principalId, requestId }, device.clientId, snapshot[2]);
      const etag = '"' + body.checksum + '"';
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-store' }).end();
      } else {
        res.setHeader('ETag', etag);
        json(res, 200, body);
      }
      return true;
    }
    const match = /^\/v1\/projects\/([A-Za-z0-9_-]+)\/platform\/reliability\/clients\/(register|heartbeat|capabilities|config-loads|control-auth|control-presence)$/.exec(url.pathname);
    if (!match) return false;
    const [, projectId, operation] = match;
    if (operation === 'config-loads' && !config) return false;
    if (operation === 'capabilities' ? req.method !== 'PUT' : req.method !== 'POST') return false;
    const credential = bearer(req.headers.authorization);
    if (operation.startsWith('control-') && (!controlDigest || !timingSafeEqual(controlDigest, digest(credential)))) {
      throw deviceManagementError('DEVICE_CONTROL_FORBIDDEN', 'forbidden', 'The control service is not authorized.');
    }
    const input = object(await readJsonBody(req, maxBytes, 'DEVICE_LIFECYCLE'));
    if (operation === 'register') {
      const client = object(input.client);
      const platforms = input.capabilities === undefined ? [] : parsePlatforms(object(input.capabilities).platforms);
      json(res, 201, await service.registerDevice(projectId, text(input.installToken), {
        name: maybe(client.name), hostname: maybe(client.hostname), agentVersion: maybe(client.agentVersion),
      }, platforms));
    } else if (operation === 'heartbeat') {
      const pulse = await service.reportHeartbeat(projectId, credential, { agentVersion: maybe(input.agentVersion) });
      if (config?.pendingConfigs) {
        const device = await service.resolveDevice(projectId, credential);
        const pendingConfigs = await config.pendingConfigs({ projectId, principalId: device.principalId, requestId }, device.clientId);
        json(res, 200, { ...pulse, pendingConfigs });
      } else json(res, 200, pulse);
    } else if (operation === 'capabilities') {
      json(res, 200, await service.reportCapabilities(projectId, credential, text(input.revision), parsePlatforms(input.platforms)));
    } else if (operation === 'config-loads' && config) {
      const device = await service.resolveDevice(projectId, credential);
      const status = input.status;
      if (status !== 'written' && status !== 'loaded' && status !== 'failed' && status !== 'version_mismatch') invalid();
      json(res, 200, await config.recordConfigLoad({ projectId, principalId: device.principalId, requestId },
        device.clientId, rasPlatform(input.platform), { status, configVersion: text(input.configVersion), checksum: maybe(input.checksum) }));
    } else if (operation === 'control-auth') {
      json(res, 200, await service.authorizeControl(projectId, text(input.clientId), bearer(input.authorization)));
    } else {
      if (typeof input.connected !== 'boolean') invalid();
      await service.updatePresence(projectId, text(input.clientId), input.connected);
      json(res, 200, { ok: true });
    }
    return true;
  };
}
