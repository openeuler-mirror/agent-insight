import type { IncomingMessage, ServerResponse } from 'node:http';
import { stringify as stringifyYaml } from 'yaml';
import { deviceManagementError, rasPlatform } from '../../../../../../packages/core/foundation/device-management/device-management-input';
import type { RasCapabilityService, RasGlobalEnvelope } from '../../../../../../packages/core/foundation/device-management/ras-capability-service';
import { json, readJsonBody, type ProjectRequest } from '../../../http/shared/project-request';

function invalid(): never {
  throw deviceManagementError('RAS_CAPABILITY_INPUT_INVALID', 'invalid-input', 'Invalid reliability capability configuration.');
}
function object(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid();
  return input as Record<string, unknown>;
}
function change(input: unknown): Partial<Pick<RasGlobalEnvelope, 'syncEnabled' | 'config' | 'platformExtras'>> {
  const data = object(input);
  const fields = Object.keys(data);
  if (!fields.length || fields.some(name => !['syncEnabled', 'config', 'platformExtras'].includes(name))) invalid();
  const result: ReturnType<typeof change> = {};
  if ('syncEnabled' in data) {
    if (typeof data.syncEnabled !== 'boolean') invalid();
    result.syncEnabled = data.syncEnabled;
  }
  if ('platformExtras' in data) result.platformExtras = object(data.platformExtras);
  if ('config' in data) {
    const config = object(data.config);
    const recovery = object(config.recovery);
    const detect = object(config.detectors);
    if (typeof config.enabled !== 'boolean' || typeof recovery.notify_user_on_warning !== 'boolean') invalid();
    result.config = { enabled: config.enabled,
      detectors: Object.fromEntries(Object.entries(detect).map(([name, cfg]) => [name, object(cfg)])),
      recovery: { notify_user_on_warning: recovery.notify_user_on_warning } };
  }
  return result;
}

export function createRasCapabilityController(
  service: RasCapabilityService, authorize: ProjectRequest, projectId: string, maxBytes: number,
  canWrite: (principalId: string) => boolean,
) {
  const configPath = '/v1/platform/agent-ras/config';
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const collector = /^\/v1\/projects\/([A-Za-z0-9_-]+)\/platform\/ras-config$/.exec(url.pathname);
    const catalog = url.pathname === '/v1/platform/agent-ras/catalog';
    const config = url.pathname === configPath;
    if (req.method === 'GET' ? !catalog && !config && !collector : req.method !== 'PUT' || !config) return false;
    const context = await authorize(req, collector?.[1] ?? projectId, requestId);
    if (catalog) { json(res, 200, { status: 'ok', catalog: service.catalog(context) }); return true; }
    const platform = rasPlatform(url.searchParams.get('platform') ?? (collector ? 'opencode' : undefined));
    if (req.method === 'PUT') {
      if (!canWrite(context.principalId)) throw deviceManagementError('RAS_CAPABILITY_FORBIDDEN', 'forbidden', 'Administrator access is required.');
      const body = await readJsonBody(req, maxBytes, 'RAS_CAPABILITY');
      json(res, 200, { status: 'ok', envelope: await service.saveConfig(context, platform, change(body)) });
      return true;
    }
    const envelope = await service.readConfig(context, platform);
    if (collector) json(res, 200, { status: 'ok', ...envelope, config: envelope.syncEnabled ? envelope.config : null });
    else if (url.searchParams.get('format') === 'yaml') {
      res.writeHead(200, { 'Content-Type': 'text/yaml; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(stringifyYaml(envelope));
    } else json(res, 200, { status: 'ok', envelope });
    return true;
  };
}
