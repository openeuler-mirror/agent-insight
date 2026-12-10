import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { deviceCollectorInstallPrefix, type DeviceLifecycleService, type DevicePlatformReport } from '../../../../packages/core/foundation/device-management/device-lifecycle-service';
import type { DeviceManagementService } from '../../../../packages/core/foundation/device-management/device-management-service';
import type { AccountCaptureKeys, AccountScopedKeys } from '../../../../packages/core/project-auth/interfaces/account-session-service';
import { isNativeEvaluationAgent } from '../../../../packages/core/foundation/device-protocol/evaluation-execution';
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

export function parseDevicePlatforms(value: unknown): DevicePlatformReport {
  if (!Array.isArray(value) || value.length > 100) invalid();
  return value.flatMap(item => {
    const { id, version, models, benchmarkAgents, evaluationAgents } = object(item);
    if (typeof id !== 'string') invalid();
    if (id !== 'opencode' && id !== 'openjiuwen' && id !== 'xiaoo') return [];
    if (models !== undefined && !Array.isArray(models)) invalid();
    if (benchmarkAgents !== undefined && (!Array.isArray(benchmarkAgents) || benchmarkAgents.length > 64)) invalid();
    const itemPlatform = id;
    const agents = benchmarkAgents?.map(item => {
      const { id, models } = object(item);
      const runtime = { platform: itemPlatform, agent: id };
      if (!isNativeEvaluationAgent(runtime) || !Array.isArray(models) || models.length > 256) invalid();
      return { id: runtime.agent, models: models.map(model => text(model)) };
    });
    if (agents && new Set(agents.map(agent => agent.id)).size !== agents.length) invalid();
    if (evaluationAgents !== undefined && (!Array.isArray(evaluationAgents) || evaluationAgents.length > 64)) invalid();
    const traceAgents = evaluationAgents?.map(item => {
      const { id: agent, label, models, traceAgentName } = object(item);
      const runtime = { platform: id, agent };
      if (!isNativeEvaluationAgent(runtime) || !Array.isArray(models) || models.length > 256) invalid();
      return { id: runtime.agent, label: text(label), models: models.map(model => text(model)),
        ...(traceAgentName !== undefined && { traceAgentName: text(traceAgentName, 128) }) };
    });
    if (traceAgents && new Set(traceAgents.map(agent => agent.id)).size !== traceAgents.length) invalid();
    return [{ id, version: maybe(version), models: models?.map(model => text(model)), benchmarkAgents: agents, evaluationAgents: traceAgents }];
  });
}

export function createDeviceLifecycleController(
  service: DeviceLifecycleService, authorize: ProjectRequest, defaultProject: string, maxBytes: number, controlToken?: string, config?: DeviceManagementService,
  captureKeys?: Pick<AccountCaptureKeys, 'issue'>, deviceInstallKeys?: Pick<AccountScopedKeys, 'verify'>,
) {
  const controlDigest = controlToken ? digest(controlToken) : undefined;
  async function installerCaptureKey(owner: string) {
    const key = await captureKeys?.issue(owner);
    if (!key) throw deviceManagementError('DEVICE_INSTALL_CAPTURE_FORBIDDEN', 'forbidden', 'Sign in to an account that can install collectors.');
    return key;
  }
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    if (req.method === 'POST' && url.pathname === '/v1/platform/reliability/install-tokens') {
      const installation = await deviceInstallKeys?.verify(bearer(req.headers.authorization));
      const context = installation ? { ...installation, requestId } : await authorize(req, defaultProject, requestId);
      const { platform, installCollectors } = object(await readJsonBody(req, maxBytes, 'DEVICE_LIFECYCLE'));
      if (platform !== 'linux' && platform !== 'macos') invalid();
      if (installCollectors !== undefined && typeof installCollectors !== 'boolean') invalid();
      if (installCollectors) await installerCaptureKey(context.principalId);
      json(res, 201, await service.issueInstallToken(context, platform, { installCollectors }));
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
      const platforms = input.capabilities === undefined ? [] : parseDevicePlatforms(object(input.capabilities).platforms);
      const token = text(input.installToken);
      const existingClientId = maybe(input.existingClientId);
      const existing = existingClientId === undefined ? undefined : { clientId: existingClientId, credential };
      let captureKey: string | undefined;
      if (input.installCollectors !== undefined && typeof input.installCollectors !== 'boolean') invalid();
      if (input.installCollectors) {
        if (!token.startsWith(deviceCollectorInstallPrefix)) {
          throw deviceManagementError('DEVICE_INSTALL_CAPTURE_FORBIDDEN', 'forbidden', 'Use an install token that authorizes device and collector installation.');
        }
        const owner = await service.resolveInstallTokenOwner(projectId, token);
        if (!owner) throw deviceManagementError('DEVICE_INSTALL_TOKEN_INVALID', 'unauthenticated', 'The device install token is invalid or expired.');
        captureKey = await installerCaptureKey(owner);
      }
      const registered = await service.registerDevice(projectId, token, {
        name: maybe(client.name), hostname: maybe(client.hostname), agentVersion: maybe(client.agentVersion),
      }, platforms, existing);
      json(res, 201, { ...registered, ...(captureKey && { captureKey }) });
    } else if (operation === 'heartbeat') {
      const pulse = await service.reportHeartbeat(projectId, credential, { agentVersion: maybe(input.agentVersion) });
      if (config?.pendingConfigs) {
        const device = await service.resolveDevice(projectId, credential);
        const pendingConfigs = await config.pendingConfigs({ projectId, principalId: device.principalId, requestId }, device.clientId);
        json(res, 200, { ...pulse, pendingConfigs });
      } else json(res, 200, pulse);
    } else if (operation === 'capabilities') {
      json(res, 200, await service.reportCapabilities(projectId, credential, text(input.revision), parseDevicePlatforms(input.platforms)));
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
